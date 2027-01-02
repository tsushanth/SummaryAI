// Lost Recall status webhooks must not lose a recording, and other apps' bots in the shared Recall workspace must not
// make Svix retry (and eventually disable) our endpoint. Bot histories below are the real ones of the May-June 2026 bots
// (9555fa5b...) and of ScribeAI's bot c0f9d9d8, shortened.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { FakeDb } from './helpers-fakeDb.js';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock('../src/lib/supabase.js', () => ({ get supabaseAdmin() { return h.db; } }));
vi.mock('../src/lib/failureReporter.js', () => ({ reportFailure: vi.fn(), reportBackendError: vi.fn() }));
const recall = vi.hoisted(() => ({ getBot: vi.fn(), finalize: vi.fn() }));
vi.mock('../src/services/recallService.js', () => ({ RecallService: { getBot: recall.getBot }, finalizeBotRecording: recall.finalize }));

const { finishedRecordingOutcome, BOT_METADATA_KEY, BOT_METADATA_APP } = await import('../src/lib/recallStatus.js');
const { reconcileSilentBotRuns, reconcileStuckBotRecordings, SILENT_BOT_RUN_MS, SILENT_BOT_RUN_MAX_AGE_MS } = await import('../src/services/stuckMeetingRecovery.js');
const { default: webhooks, isOwnBot } = await import('../src/routes/webhooks.js');

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/v1/webhooks', webhooks);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  h.db = db;
  recall.getBot.mockReset(); recall.finalize.mockReset();
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const recordedThenDone = {
  status_changes: [
    { code: 'joining_call', created_at: '2026-05-19T14:07:58Z' },
    { code: 'in_waiting_room', created_at: '2026-05-19T14:08:00Z' },
    { code: 'in_call_not_recording', created_at: '2026-05-19T14:08:06Z' },
    { code: 'in_call_recording', created_at: '2026-05-19T14:08:06.5Z' },
    { code: 'call_ended', sub_code: 'timeout_exceeded_everyone_left', created_at: '2026-05-19T14:08:55Z' },
    { code: 'recording_done', created_at: '2026-05-19T14:08:57Z' },
    { code: 'done', created_at: '2026-05-19T14:08:57.5Z' },
  ],
  recordings: [{ id: 'rec' }],
};
const stillRecording = { status_changes: recordedThenDone.status_changes.slice(0, 4), recordings: [{ id: 'rec' }] };
const neverAdmitted = {
  status_changes: [{ code: 'joining_call' }, { code: 'in_waiting_room' }, { code: 'call_ended', sub_code: 'timeout_exceeded_waiting_room' }, { code: 'done' }],
  recordings: [],
};

function seed(run: Record<string, unknown> = {}) {
  const rec = db.seed('recordings', { status: 'pending', source: 'meeting_bot', file_path: null });
  const meeting = db.seed('meetings', { status: 'bot_joining', recording_id: rec.id, user_id: 'u1' });
  const botRun = db.seed('bot_runs', {
    meeting_id: meeting.id, recall_bot_id: 'bot-1', status: 'joining', joined_at: null, left_at: null,
    created_at: ago(60 * 60_000), updated_at: ago(SILENT_BOT_RUN_MS + 60_000), ...run,
  });
  return { rec, meeting, botRun };
}

describe('finishedRecordingOutcome', () => {
  it('is set only for a finished bot that recorded, with Recall times', () => {
    expect(finishedRecordingOutcome(recordedThenDone)).toEqual({ joinedAt: '2026-05-19T14:08:06.5Z', leftAt: '2026-05-19T14:08:55Z' });
    expect(finishedRecordingOutcome(stillRecording)).toBeNull();
    expect(finishedRecordingOutcome(neverAdmitted)).toBeNull();
    expect(finishedRecordingOutcome({ status_changes: [{ code: 'in_call_recording', created_at: 'a' }, { code: 'fatal', created_at: 'b' }] }))
      .toEqual({ joinedAt: 'a', leftAt: 'b' });
    expect(finishedRecordingOutcome({})).toBeNull();
  });
});

describe('reconcileSilentBotRuns', () => {
  it('a run left `joining` whose bot recorded and finished is queued for storing instead of failed', async () => {
    const { rec, meeting, botRun } = seed();
    recall.getBot.mockResolvedValue(recordedThenDone);
    expect(await reconcileSilentBotRuns()).toBe(1);
    expect(recall.getBot).toHaveBeenCalledWith('bot-1');
    expect(botRun).toMatchObject({ status: 'processing', recall_status: 'done', joined_at: '2026-05-19T14:08:06.5Z', left_at: '2026-05-19T14:08:55Z' });
    expect(rec.status).toBe('uploading');
    expect(meeting.status).toBe('bot_left');
  });

  it('the stuck-recording pass then stores it', async () => {
    const { rec, botRun } = seed();
    recall.getBot.mockResolvedValue(recordedThenDone);
    await reconcileSilentBotRuns();
    botRun.updated_at = ago(10 * 60_000); // the next scans, minutes later
    recall.finalize.mockResolvedValue({ outcome: 'stored', recordingId: rec.id });
    await reconcileStuckBotRecordings();
    expect(recall.finalize).toHaveBeenCalledTimes(1);
    expect(recall.finalize.mock.calls[0][0]).toMatchObject({ id: botRun.id });
  });

  it('a bot never let in is failed with its reason', async () => {
    const { rec, meeting, botRun } = seed();
    recall.getBot.mockResolvedValue(neverAdmitted);
    expect(await reconcileSilentBotRuns()).toBe(1);
    expect(botRun).toMatchObject({ status: 'failed', error_code: 'timeout_exceeded_waiting_room' });
    expect(rec.status).toBe('failed');
    expect(meeting.status).toBe('failed');
  });

  it('a bot still in the call, a recent run, an old run and a run Recall does not know are left alone', async () => {
    const live = seed({ status: 'recording' });
    recall.getBot.mockResolvedValueOnce(stillRecording);
    const fresh = seed({ recall_bot_id: 'bot-2', updated_at: ago(60_000) });
    const old = seed({ recall_bot_id: 'bot-3', created_at: ago(SILENT_BOT_RUN_MAX_AGE_MS + 60_000) });
    const gone = seed({ recall_bot_id: 'bot-4' });
    recall.getBot.mockRejectedValueOnce(new Error('Recall API error: 404 - not found'));
    expect(await reconcileSilentBotRuns()).toBe(0);
    expect(recall.getBot.mock.calls.map((c) => c[0])).toEqual(['bot-1', 'bot-4']);
    expect(live.botRun.status).toBe('recording');
    expect(fresh.botRun.status).toBe('joining');
    expect(old.botRun.status).toBe('joining');
    expect(gone.botRun.status).toBe('joining');
  });

  it('never touches a closed run', async () => {
    seed({ status: 'completed' });
    seed({ status: 'failed', recall_bot_id: 'bot-2' });
    seed({ status: 'processing', recall_bot_id: 'bot-3' });
    expect(await reconcileSilentBotRuns()).toBe(0);
    expect(recall.getBot).not.toHaveBeenCalled();
  });
});

describe('Recall webhook for a bot with no run', () => {
  const post = async (metadata: unknown) =>
    fetch(`${base}/v1/webhooks/recall`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'bot.fatal', data: { data: { code: 'fatal', sub_code: 'meeting_not_found' }, bot: { id: 'other', metadata } } }),
    });

  it("another app's bot (ScribeAI, no metadata) is answered 200 so Svix does not retry or disable the endpoint", async () => {
    const res = await post(null);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, ignored: true });
    expect((await post({})).status).toBe(200);
  });

  it('our own bot whose run is not written yet gets 404, so the retry delivers it', async () => {
    expect((await post({ [BOT_METADATA_KEY]: BOT_METADATA_APP })).status).toBe(404);
  });

  it('isOwnBot reads data.bot.metadata', () => {
    expect(isOwnBot({ bot: { metadata: { app: 'meetingmind' } } })).toBe(true);
    expect(isOwnBot({ bot: { metadata: { app: 'scribeai' } } })).toBe(false);
    expect(isOwnBot({ bot_id: 'x' })).toBe(false);
    expect(isOwnBot(null)).toBe(false);
  });
});
