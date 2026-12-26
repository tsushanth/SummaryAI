// Recall says the bot is in the waiting room -> one push to the user's devices (fake FCM client), and the device-token routes.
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
vi.mock('../src/services/recallService.js', () => ({ RecallService: { getBot: vi.fn() }, finalizeBotRecording: vi.fn() }));
vi.mock('../src/middleware/auth.js', () => {
  const auth = (req: any, res: any, next: any) => {
    if (!req.headers['x-user']) { res.status(401).end(); return; }
    req.user = { id: req.headers['x-user'] }; next();
  };
  return { authenticate: auth, optionalAuth: auth };
});

const push = await import('../src/services/pushNotifications.js');
const { default: webhooks } = await import('../src/routes/webhooks.js');
const { default: pushTokens } = await import('../src/routes/pushTokens.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/v1/webhooks', webhooks);
  app.use('/v1/api/push-tokens', pushTokens);
  app.use(errorHandler as any);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const TOKEN_A = 'tokenA'.padEnd(40, 'a');
const TOKEN_B = 'tokenB'.padEnd(40, 'b');
let db: FakeDb;
let sent: Array<{ token: string; data: Record<string, string> }>;
let answers: Record<string, push.PushResult | Error>;
const fake: push.PushClient = {
  async send(token, data) {
    sent.push({ token, data });
    const a = answers[token] ?? 'sent';
    if (a instanceof Error) throw a;
    return a;
  },
};

beforeEach(() => {
  db = new FakeDb();
  h.db = db;
  sent = []; answers = {};
  push.setPushClient(fake);
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

function seed(run: Record<string, unknown> = {}, meeting: Record<string, unknown> = {}) {
  const rec = db.seed('recordings', { status: 'pending' });
  const m = db.seed('meetings', { status: 'bot_joining', recording_id: rec.id, title: 'Weekly sync', platform: 'google_meet', user_id: 'u1', ...meeting });
  const botRun = db.seed('bot_runs', { meeting_id: m.id, user_id: 'u1', recall_bot_id: 'bot-1', status: 'joining', recall_status: 'joining_call', waiting_room_push_at: null, ...run });
  db.seed('push_tokens', { token: TOKEN_A, user_id: 'u1', platform: 'android' });
  db.seed('push_tokens', { token: TOKEN_B, user_id: 'u1', platform: 'android' });
  db.seed('push_tokens', { token: 'other'.padEnd(40, 'x'), user_id: 'u2', platform: 'android' });
  return { rec, meeting: m, botRun };
}

describe('waiting-room push', () => {
  it('sends one data message to each of the user\'s devices, with what the app needs to open the recording', async () => {
    const { rec, meeting, botRun } = seed({ recall_status: 'in_waiting_room' });
    expect(await push.notifyIfStillWaiting(botRun.id, meeting as any)).toBe('sent');
    expect(sent.map((s) => s.token)).toEqual([TOKEN_A, TOKEN_B]);
    expect(sent[0].data).toEqual({
      type: 'bot_waiting_room', meeting_id: meeting.id, bot_run_id: botRun.id, recording_id: rec.id, meeting_label: 'Weekly sync',
    });
    expect(botRun.waiting_room_push_at).toBeTruthy();
  });

  it('at most one per bot run: a repeated or replayed waiting-room event sends nothing', async () => {
    const { meeting, botRun } = seed({ recall_status: 'in_waiting_room' });
    await push.notifyIfStillWaiting(botRun.id, meeting as any);
    expect(await push.notifyIfStillWaiting(botRun.id, meeting as any)).toBe('already_sent');
    expect(sent).toHaveLength(2);
  });

  it('nothing when the bot was let in (or failed) before the delay ran out', async () => {
    const admitted = seed({ recall_status: 'in_call_recording', status: 'recording' });
    expect(await push.notifyIfStillWaiting(admitted.botRun.id, admitted.meeting as any)).toBe('not_waiting');
    const failed = seed({ recall_status: 'in_waiting_room', status: 'failed' });
    expect(await push.notifyIfStillWaiting(failed.botRun.id, failed.meeting as any)).toBe('not_waiting');
    expect(sent).toEqual([]);
  });

  it('a dead token is deleted and a failing device never throws; the others still get it', async () => {
    const { meeting, botRun } = seed({ recall_status: 'in_waiting_room' });
    answers[TOKEN_A] = 'invalid_token';
    answers[TOKEN_B] = new Error('socket hang up');
    expect(await push.notifyIfStillWaiting(botRun.id, meeting as any)).toBe('no_devices');
    expect(db.rows('push_tokens').map((r) => r.token)).not.toContain(TOKEN_A);
    expect(db.rows('push_tokens').map((r) => r.token)).toContain(TOKEN_B);
  });

  it('without an FCM credential nothing is claimed or sent', async () => {
    push.setPushClient(null);
    const { meeting, botRun } = seed({ recall_status: 'in_waiting_room' });
    expect(await push.notifyIfStillWaiting(botRun.id, meeting as any)).toBe('disabled');
    expect(botRun.waiting_room_push_at).toBeNull();
  });

  it('the meeting is named by title, else platform, else nothing', () => {
    expect(push.meetingLabel({ title: '  Standup ', platform: 'zoom' })).toBe('Standup');
    expect(push.meetingLabel({ title: null, platform: 'zoom' })).toBe('Zoom');
    expect(push.meetingLabel({ title: '', platform: 'microsoft_teams' })).toBe('Microsoft Teams');
    expect(push.meetingLabel({})).toBe('');
  });

  it('FCM answers that mean the token is dead', () => {
    expect(push.isDeadToken(404, '{"error":{"status":"NOT_FOUND","details":[{"errorCode":"UNREGISTERED"}]}}')).toBe(true);
    expect(push.isDeadToken(400, '{"error":{"message":"The registration token is not a valid FCM registration token","status":"INVALID_ARGUMENT"}}')).toBe(true);
    expect(push.isDeadToken(500, 'x')).toBe(false);
    expect(push.isDeadToken(401, 'x')).toBe(false);
  });
});

describe('webhook -> push', () => {
  it('bot.in_waiting_room answers at once and pushes once the bot is still waiting after the delay', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      const { botRun } = seed();
      const res = await fetch(`${base}/v1/webhooks/recall`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'bot.in_waiting_room', data: { data: { code: 'in_waiting_room' }, bot: { id: 'bot-1', metadata: { app: 'meetingmind' } } } }),
      });
      expect(res.status).toBe(200);
      expect(botRun.recall_status).toBe('in_waiting_room');
      expect(sent).toEqual([]);
      await vi.advanceTimersByTimeAsync(push.WAITING_ROOM_PUSH_DELAY_MS);
      await vi.waitFor(() => expect(sent).toHaveLength(2));
      expect(sent[0].data.type).toBe('bot_waiting_room');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('/api/push-tokens', () => {
  const call = (method: string, user: string | null, body: unknown) =>
    fetch(`${base}/v1/api/push-tokens`, {
      method,
      headers: { 'content-type': 'application/json', ...(user ? { 'x-user': user } : {}) },
      body: JSON.stringify(body),
    });

  it('stores a token, moves it to the account that registers it next, and deletes only the own row', async () => {
    expect((await call('POST', 'u1', { token: TOKEN_A })).status).toBe(204);
    expect(db.rows('push_tokens')).toMatchObject([{ token: TOKEN_A, user_id: 'u1', platform: 'android' }]);
    expect((await call('POST', 'u2', { token: TOKEN_A })).status).toBe(204);
    expect(db.rows('push_tokens')).toHaveLength(1);
    expect(db.rows('push_tokens')[0].user_id).toBe('u2');
    expect((await call('DELETE', 'u1', { token: TOKEN_A })).status).toBe(204);
    expect(db.rows('push_tokens')).toHaveLength(1);
    expect((await call('DELETE', 'u2', { token: TOKEN_A })).status).toBe(204);
    expect(db.rows('push_tokens')).toHaveLength(0);
  });

  it('rejects a missing or silly token and an unknown platform; needs sign-in', async () => {
    expect((await call('POST', 'u1', {})).status).toBe(400);
    expect((await call('POST', 'u1', { token: 'short' })).status).toBe(400);
    expect((await call('POST', 'u1', { token: TOKEN_A, platform: 'ios' })).status).toBe(400);
    expect((await call('POST', null, { token: TOKEN_A })).status).toBe(401);
  });

  it('503 when the table is missing (migration not applied)', async () => {
    db.missingTables.add('push_tokens');
    expect((await call('POST', 'u1', { token: TOKEN_A })).status).toBe(503);
  });
});

describe('summary-ready push', () => {
  it('sends summary_ready with the meeting title and the recording to open', async () => {
    const { rec, meeting } = seed();
    expect(await push.notifySummaryReady(rec.id, 'u1')).toBe('sent');
    expect(sent.map((s) => s.token)).toEqual([TOKEN_A, TOKEN_B]);
    expect(sent[0].data).toEqual({ type: 'summary_ready', recording_id: rec.id, meeting_id: meeting.id, meeting_label: 'Weekly sync' });
  });

  it('an upload (no meeting) uses the recording title; with no name at all nothing is sent', async () => {
    db.seed('push_tokens', { token: TOKEN_A, user_id: 'u1', platform: 'android' });
    const named = db.seed('recordings', { status: 'completed', title: 'Lecture 4' });
    expect(await push.notifySummaryReady(named.id, 'u1')).toBe('sent');
    expect(sent[0].data.meeting_label).toBe('Lecture 4');
    const unnamed = db.seed('recordings', { status: 'completed', title: null });
    expect(await push.notifySummaryReady(unnamed.id, 'u1')).toBe('no_label');
    expect(sent).toHaveLength(1);
  });

  it('label order: meeting title, recording title, platform', () => {
    expect(push.summaryLabel({ title: ' Standup ', platform: 'zoom' }, 'Rec')).toBe('Standup');
    expect(push.summaryLabel({ title: '', platform: 'zoom' }, 'Rec')).toBe('Rec');
    expect(push.summaryLabel({ title: null, platform: 'zoom' }, null)).toBe('Zoom');
    expect(push.summaryLabel(null, null)).toBe('');
  });

  it('without an FCM credential it is off and never throws', async () => {
    const { rec } = seed();
    push.setPushClient(null);
    expect(await push.notifySummaryReady(rec.id, 'u1')).toBe('disabled');
    expect(sent).toEqual([]);
  });
});

describe('notif_sent / notif_failed rows', () => {
  const notifRows = () => db.rows('activation_events').filter((r: { name: string }) => r.name.startsWith('notif_'));

  it('one notif_sent per device reached, with the type and no token or text', async () => {
    const { rec } = seed();
    expect(await push.notifySummaryReady(rec.id, 'u1')).toBe('sent');
    const rows = notifRows();
    expect(rows.map((r: { name: string }) => r.name)).toEqual(['notif_sent', 'notif_sent']);
    expect(rows[0]).toMatchObject({ user_id: 'u1', platform: 'server', props: { kind: 'summary_ready' } });
    expect(JSON.stringify(rows)).not.toContain(TOKEN_A);
    expect(JSON.stringify(rows)).not.toContain('Weekly sync');
  });

  it('notif_failed with the reason: no token, no name, a dead token', async () => {
    const lone = db.seed('recordings', { status: 'completed', title: 'Solo' });
    expect(await push.notifySummaryReady(lone.id, 'nobody')).toBe('no_devices');
    expect(notifRows().at(-1)).toMatchObject({ name: 'notif_failed', props: { kind: 'summary_ready', reason: 'no_token' } });
    const unnamed = db.seed('recordings', { status: 'completed', title: null });
    expect(await push.notifySummaryReady(unnamed.id, 'u1')).toBe('no_label');
    expect(notifRows().at(-1)).toMatchObject({ name: 'notif_failed', props: { reason: 'no_label' } });
    db.seed('push_tokens', { token: TOKEN_A, user_id: 'u3', platform: 'android' });
    push.setPushClient({ send: async () => 'invalid_token' });
    expect(await push.sendToUser('u3', { type: 'summary_ready' })).toBe(0);
    expect(notifRows().at(-1)).toMatchObject({ name: 'notif_failed', props: { reason: 'invalid_token' } });
    expect(db.rows('push_tokens').filter((r: { user_id: string }) => r.user_id === 'u3')).toHaveLength(0);
  });
});
