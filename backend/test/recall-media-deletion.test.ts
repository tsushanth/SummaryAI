// Deleting a recording or a meeting also deletes Recall.ai's copy: queued first, retried until confirmed, own bots only.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { FakeDb } from './helpers-fakeDb.js';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

const h = vi.hoisted(() => ({ db: null as any, removed: [] as string[][], order: [] as string[] }));
vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: {
    from: (t: string) => h.db.from(t),
    storage: { from: () => ({ remove: async (paths: string[]) => { h.removed.push(paths); h.order.push('storage'); return { error: null }; } }) },
  },
}));
vi.mock('../src/middleware/auth.js', () => {
  const asMe = (req: any, _res: any, next: any) => { req.user = { id: ME }; next(); };
  return { authenticate: asMe, optionalAuth: asMe, internalAuth: asMe };
});
const alerts = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/alerts.js', () => ({ reportAlert: (...a: any[]) => { alerts(...a); return true; }, reportProviderHttpFailure: vi.fn(), reportProviderFailure: vi.fn() }));
vi.mock('../src/lib/failureReporter.js', () => ({ reportFailure: vi.fn(), reportBackendError: vi.fn() }));
const recall = vi.hoisted(() => ({ deleteBotMedia: vi.fn(), stopBot: vi.fn() }));
const { RecallService } = await import('../src/services/recallService.js');
vi.spyOn(RecallService, 'deleteBotMedia').mockImplementation((id) => { h.order.push('recall'); return recall.deleteBotMedia(id); });
vi.spyOn(RecallService, 'stopBot').mockImplementation((id) => recall.stopBot(id));

const svc = await import('../src/services/recallMediaDeletion.js');
const { default: recordings } = await import('../src/routes/recordings.js');
const { default: meetings } = await import('../src/routes/meetings.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/recordings', recordings);
  app.use('/meetings', meetings);
  app.use(errorHandler);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  h.db = db; h.removed = []; h.order = [];
  alerts.mockClear();
  recall.deleteBotMedia.mockReset().mockResolvedValue('deleted');
  recall.stopBot.mockReset().mockResolvedValue(undefined);
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

function seed(o: { user?: string; bot?: string; run?: Record<string, unknown>; meeting?: Record<string, unknown>; recording?: Record<string, unknown> } = {}) {
  const user = o.user ?? ME;
  const meeting = db.seed('meetings', { user_id: user, status: 'completed', ...o.meeting });
  const rec = db.seed('recordings', { user_id: user, meeting_id: meeting.id, status: 'completed', source: 'meeting_bot', file_path: `${user}/${meeting.id}.mp4`, ...o.recording });
  meeting.recording_id = rec.id;
  const run = db.seed('bot_runs', { user_id: user, meeting_id: meeting.id, recall_bot_id: o.bot ?? 'bot-1', status: 'completed', joined_at: '2026-12-01T10:00:00Z', left_at: '2026-12-01T11:00:00Z', error_code: null, ...o.run });
  return { meeting, rec, run };
}
const del = async (path: string) => { const r = await fetch(`${base}${path}`, { method: 'DELETE' }); return { status: r.status, body: await r.text() }; };
const queue = () => db.rows('recall_media_deletions');
// The table's defaults, which the fake does not apply.
const due = () => queue().forEach((r) => { r.status ??= 'pending'; r.attempts ??= 0; r.next_attempt_at ??= '2026-01-01T00:00:00Z'; });

describe('DELETE /recordings/:id', () => {
  it('queues the bot before anything of ours is deleted, then removes the file and the row', async () => {
    const { rec } = seed();
    expect((await del(`/recordings/${rec.id}`)).status).toBe(204);
    expect(queue()).toMatchObject([{ recall_bot_id: 'bot-1', reason: 'recording_deleted', stop_bot: false }]);
    expect(db.rows('recordings')).toHaveLength(0);
    expect(h.removed).toEqual([[rec.file_path]]);
    const ops = db.log.filter((l) => ['upsert', 'delete'].includes(l.op)).map((l) => `${l.op} ${l.table}`);
    expect(ops).toEqual(['upsert recall_media_deletions', 'delete live_transcripts', 'delete live_insights', 'delete recordings']);
  });

  it('deletes the text captured live and the notes made from it, of this meeting and this person only', async () => {
    const mine = seed();
    const kept = seed({ bot: 'bot-2' });
    const theirs = seed({ user: OTHER, bot: 'bot-3' });
    for (const [s, user] of [[mine, ME], [kept, ME], [theirs, OTHER]] as const) {
      db.seed('live_transcripts', { meeting_id: s.meeting.id, bot_run_id: s.run.id, user_id: user });
      db.seed('live_insights', { meeting_id: s.meeting.id, user_id: user });
    }
    expect((await del(`/recordings/${mine.rec.id}`)).status).toBe(204);
    const left = [kept.meeting.id, theirs.meeting.id];
    expect(db.rows('live_transcripts').map((r) => r.meeting_id)).toEqual(left);
    expect(db.rows('live_insights').map((r) => r.meeting_id)).toEqual(left);
    expect(db.rows('bot_runs')).toHaveLength(3); // the time in the call still counts
  });

  it('live text that cannot be deleted: an error, and the recording is still there to try again', async () => {
    const { rec } = seed();
    db.missingTables.add('live_transcripts');
    expect((await del(`/recordings/${rec.id}`)).status).toBe(500);
    expect(db.rows('recordings')).toHaveLength(1);
    expect(h.removed).toEqual([]);
  });

  it('an uploaded recording has no bot: nothing is queued and Recall is not called', async () => {
    const rec = db.seed('recordings', { user_id: ME, meeting_id: null, file_path: `${ME}/a.m4a`, status: 'completed' });
    expect((await del(`/recordings/${rec.id}`)).status).toBe(204);
    expect(queue()).toHaveLength(0);
    expect(recall.deleteBotMedia).not.toHaveBeenCalled();
  });

  it("somebody else's recording: 404, nothing queued, nothing deleted", async () => {
    const { rec } = seed({ user: OTHER });
    expect((await del(`/recordings/${rec.id}`)).status).toBe(404);
    expect(queue()).toHaveLength(0);
    expect(db.rows('recordings')).toHaveLength(1);
  });

  it("never queues a bot of another person, even when rows point at each other's meeting or share a bot id", async () => {
    const theirs = seed({ user: OTHER, bot: 'bot-theirs' });
    const rec = db.seed('recordings', { user_id: ME, meeting_id: theirs.meeting.id, file_path: `${ME}/x.mp4`, status: 'completed' });
    const mine = seed({ bot: 'bot-shared' });
    seed({ user: OTHER, bot: 'bot-shared' });
    expect((await del(`/recordings/${rec.id}`)).status).toBe(204);
    expect((await del(`/recordings/${mine.rec.id}`)).status).toBe(204);
    expect(queue()).toHaveLength(0);
    expect(recall.deleteBotMedia).not.toHaveBeenCalled();
    expect(alerts).toHaveBeenCalledWith('recall_media_delete', 'BOT_SHARED_BETWEEN_USERS', { bots: 1 });
  });

  it('a meeting with two recordings: only the bot of the deleted one', async () => {
    const { meeting, rec } = seed({ recording: { created_at: '2026-12-01T10:00:00Z' }, run: { created_at: '2026-12-01T10:00:01Z' } });
    const second = db.seed('recordings', { user_id: ME, meeting_id: meeting.id, status: 'completed', file_path: `${ME}/second.mp4`, created_at: '2026-12-01T12:00:00Z' });
    db.seed('bot_runs', { user_id: ME, meeting_id: meeting.id, recall_bot_id: 'bot-2', status: 'completed', joined_at: null, left_at: null, created_at: '2026-12-01T12:00:01Z' });
    meeting.recording_id = second.id;
    const [one, two] = db.rows('bot_runs');
    for (const [run, at] of [[one, '2026-12-01T10:30:00Z'], [two, '2026-12-01T12:30:00Z']] as const) {
      db.seed('live_transcripts', { meeting_id: meeting.id, bot_run_id: run.id, user_id: ME });
      db.seed('live_insights', { meeting_id: meeting.id, user_id: ME, created_at: at });
    }
    await del(`/recordings/${rec.id}`);
    expect(queue().map((r) => r.recall_bot_id)).toEqual(['bot-1']);
    expect(db.rows('live_transcripts').map((r) => r.bot_run_id)).toEqual([two.id]);
    expect(db.rows('live_insights').map((r) => r.created_at)).toEqual(['2026-12-01T12:30:00Z']);
  });

  it('deleted during the meeting: the bot is asked to leave, the run and meeting are closed, the leave time is kept', async () => {
    const { rec, run, meeting } = seed({ run: { status: 'recording', left_at: null }, meeting: { status: 'bot_in_meeting' }, recording: { status: 'uploading', file_path: null } });
    expect((await del(`/recordings/${rec.id}`)).status).toBe(204);
    expect(queue()[0]).toMatchObject({ stop_bot: true });
    expect(run).toMatchObject({ status: 'cancelled', error_code: 'recording_deleted' });
    expect(run.left_at).toBeTruthy();
    expect(meeting.status).toBe('cancelled');
    expect(h.removed).toEqual([]); // no file yet: nothing to remove
    due();
    await svc.processMediaDeletions();
    expect(recall.stopBot).toHaveBeenCalledWith('bot-1');
  });

  it('queue table missing: Recall is asked first and the delete goes on once it confirms', async () => {
    db.missingTables.add('recall_media_deletions');
    const { rec } = seed();
    expect((await del(`/recordings/${rec.id}`)).status).toBe(204);
    expect(h.order).toEqual(['recall', 'storage']);
    expect(db.rows('recordings')).toHaveLength(0);
  });

  it('queue table missing and Recall failing: 503, and the recording is still there to try again', async () => {
    db.missingTables.add('recall_media_deletions');
    recall.deleteBotMedia.mockRejectedValue(new Error('Recall delete_media failed: 500'));
    const { rec, run } = seed();
    const r = await del(`/recordings/${rec.id}`);
    expect(r.status).toBe(503);
    expect(JSON.parse(r.body).error.code).toBe('RECORDING_DELETE_RETRY');
    expect(db.rows('recordings')).toHaveLength(1);
    expect(h.removed).toEqual([]);
    expect(run.status).toBe('completed');
  });
});

describe('DELETE /meetings/:id', () => {
  it('queues its bots before the rows that name them are gone', async () => {
    const { meeting } = seed({ run: { status: 'joining' }, meeting: { status: 'bot_joining' } });
    expect((await del(`/meetings/${meeting.id}`)).status).toBe(200);
    expect(queue()).toMatchObject([{ recall_bot_id: 'bot-1', reason: 'meeting_deleted', stop_bot: true }]);
    expect(db.rows('meetings')).toHaveLength(0);
    const ops = db.log.filter((l) => ['upsert', 'delete'].includes(l.op)).map((l) => `${l.op} ${l.table}`);
    expect(ops).toEqual(['upsert recall_media_deletions', 'upsert bot_usage_kept', 'delete meetings']);
  });

  it('keeps the account and the start and end of the call, and nothing else', async () => {
    const { meeting, run } = seed({ meeting: { title: 'Secret' } });
    expect((await del(`/meetings/${meeting.id}`)).status).toBe(200);
    const [kept] = db.rows('bot_usage_kept');
    const { id: _id, created_at: _c, ...stored } = kept; // added by the fake database
    expect(stored).toEqual({ run_id: run.id, user_id: ME, joined_at: '2026-12-01T10:00:00Z', left_at: '2026-12-01T11:00:00.000Z' });
  });

  it('the time cannot be kept: the meeting is deleted all the same, and we are told', async () => {
    db.missingTables.add('bot_usage_kept');
    const { meeting } = seed();
    expect((await del(`/meetings/${meeting.id}`)).status).toBe(200);
    expect(db.rows('meetings')).toHaveLength(0);
    expect(alerts).toHaveBeenCalledWith('bot_cap', 'BOT_USAGE_NOT_KEPT');
  });

  it("somebody else's meeting: 404 and nothing queued", async () => {
    const { meeting } = seed({ user: OTHER });
    expect((await del(`/meetings/${meeting.id}`)).status).toBe(404);
    expect(queue()).toHaveLength(0);
  });
});

describe('the retry loop', () => {
  const NOW = Date.parse('2026-12-15T12:00:00Z');
  const item = (o: Record<string, unknown> = {}) => db.seed('recall_media_deletions', { recall_bot_id: 'b', stop_bot: false, status: 'pending', attempts: 0, next_attempt_at: new Date(NOW).toISOString(), ...o });

  it('done on 200 and on 404', async () => {
    const a = item({ recall_bot_id: 'a' });
    const b = item({ recall_bot_id: 'b' });
    recall.deleteBotMedia.mockImplementation(async (id: string) => (id === 'a' ? 'deleted' : 'not_found'));
    expect(await svc.processMediaDeletions({ now: NOW })).toBe(2);
    expect(a).toMatchObject({ status: 'done', attempts: 1 });
    expect(b.status).toBe('done');
    expect(await svc.processMediaDeletions({ now: NOW })).toBe(0);
    expect(recall.deleteBotMedia).toHaveBeenCalledTimes(2);
  });

  it('a failure stays queued with growing waits, is retried when due, and one bad item does not stop the rest', async () => {
    const bad = item({ recall_bot_id: 'bad' });
    const good = item({ recall_bot_id: 'good' });
    recall.deleteBotMedia.mockImplementation(async (id: string) => { if (id === 'bad') throw new Error('Recall delete_media failed: 500'); return 'deleted'; });
    expect(await svc.processMediaDeletions({ now: NOW })).toBe(1);
    expect(good.status).toBe('done');
    expect(bad).toMatchObject({ status: 'pending', attempts: 1, last_error: 'HTTP_500', next_attempt_at: new Date(NOW + 5 * 60_000).toISOString() });
    await svc.processMediaDeletions({ now: NOW + 60_000 }); // not due yet
    expect(bad.attempts).toBe(1);
    await svc.processMediaDeletions({ now: NOW + 5 * 60_000 });
    expect(bad).toMatchObject({ attempts: 2, next_attempt_at: new Date(NOW + 15 * 60_000).toISOString() });
    expect(alerts).not.toHaveBeenCalled();
    recall.deleteBotMedia.mockResolvedValue('deleted');
    await svc.processMediaDeletions({ now: NOW + 15 * 60_000 });
    expect(bad).toMatchObject({ status: 'done', last_error: null });
  });

  it('keeps failing: raises an alert, never gives up, waits at most a day', async () => {
    const row = item({ attempts: svc.STUCK_AFTER_ATTEMPTS - 1 });
    recall.deleteBotMedia.mockResolvedValue('in_progress');
    await svc.processMediaDeletions({ now: NOW });
    expect(alerts).toHaveBeenCalledWith('recall_media_delete', 'RECALL_MEDIA_DELETE_STUCK', { attempts: svc.STUCK_AFTER_ATTEMPTS, error: 'IN_PROGRESS' });
    row.attempts = 40; row.next_attempt_at = new Date(NOW).toISOString();
    await svc.processMediaDeletions({ now: NOW });
    expect(row).toMatchObject({ status: 'pending', next_attempt_at: new Date(NOW + 24 * 3600_000).toISOString() });
  });
});
