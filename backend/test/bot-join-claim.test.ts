// Two bot-join worker calls for one meeting send one bot: the worker claims the meeting with a conditional UPDATE first
// (an old timer firing as the meeting is moved, or the reconciler racing a timer, used to be able to send two).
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
vi.mock('../src/lib/failureReporter.js', () => ({ reportBackendError: vi.fn() }));
vi.mock('../src/middleware/auth.js', () => {
  const use = (_req: any, _res: any, next: any) => next();
  return { authenticate: use, optionalAuth: use, internalAuth: use, requireRole: () => use };
});
const scheduler = vi.hoisted(() => ({
  scheduleBotJoin: vi.fn(async () => 'job'), rescheduleBotJoin: vi.fn(async () => 'job'), cancelScheduledBot: vi.fn(async () => {}),
  markJobExecuted: vi.fn(async () => {}), markJobFailed: vi.fn(async () => {}),
}));
vi.mock('../src/services/botSchedulerService.js', () => scheduler);
const createBot = vi.hoisted(() => vi.fn());
vi.mock('../src/services/recallService.js', async (orig) => ({ ...((await orig()) as any), RecallService: { createBot } }));

const { meetingsWorkerRouter } = await import('../src/routes/meetings.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

let server: Server; let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/internal/worker', meetingsWorkerRouter);
  app.use(errorHandler);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/internal/worker/bot-join`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const U = '11111111-1111-4111-8111-111111111111';
let db: FakeDb;
beforeEach(() => {
  h.db = db = new FakeDb();
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  createBot.mockReset();
  // Recall takes a moment to answer, so a second call has time to get past the status and bot_runs checks.
  let n = 0;
  createBot.mockImplementation(async () => { await new Promise((r) => setTimeout(r, 50)); return { id: `bot-${++n}`, status: 'ready', meeting_url: 'x' }; });
  scheduler.markJobExecuted.mockClear();
  db.seed('profiles', { id: U, preferences: {} });
});

const join = async (meetingId: string) => {
  const res = await fetch(base, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ meetingId, userId: U }) });
  return { status: res.status, json: (await res.json()) as any };
};

describe('bot-join worker claims the meeting before sending a bot', () => {
  it('two calls at the same moment send one bot; the other is skipped as already claimed', async () => {
    const m = db.seed('meetings', { user_id: U, join_url: 'https://zoom.us/j/1', status: 'bot_queued', title: 't' });
    // Hold each call at its bot_runs check until both have read the meeting as queued, so both reach the claim.
    let arrived = 0; let release!: () => void;
    const bothThere = new Promise<void>((r) => (release = r));
    const from = db.from;
    db.from = (table: string) => {
      const q = from(table);
      if (table !== 'bot_runs') return q;
      const then = q.then;
      q.then = (res: any, rej: any) => { if (++arrived === 2) release(); return bothThere.then(() => then(res, rej)); };
      return q;
    };
    const results = await Promise.all([join(m.id), join(m.id)]);
    db.from = from;
    expect(createBot).toHaveBeenCalledTimes(1);
    expect(db.rows('bot_runs')).toHaveLength(1);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    expect(results.filter((r) => r.json.reason === 'already_claimed')).toHaveLength(1);
    expect(m.status).toBe('bot_joining');
  });

  it('a single call still sends the bot and links the pending recording', async () => {
    const m = db.seed('meetings', { user_id: U, join_url: 'https://zoom.us/j/2', status: 'scheduled', title: 't' });
    const r = await join(m.id);
    expect(r.json).toMatchObject({ ok: true, bot_id: 'bot-1' });
    expect(m).toMatchObject({ status: 'bot_joining', recording_id: db.rows('recordings')[0]!.id });
  });

  it('a Recall failure after the claim leaves the meeting failed, not stuck joining', async () => {
    const m = db.seed('meetings', { user_id: U, join_url: 'https://zoom.us/j/3', status: 'bot_queued', title: 't' });
    createBot.mockRejectedValueOnce(new Error('recall down'));
    const r = await join(m.id);
    expect(r.status).toBe(500);
    expect(m).toMatchObject({ status: 'failed', error_message: 'recall down' });
  });
});
