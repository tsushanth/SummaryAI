// PATCH /api/meetings/:id with a new start moves the queued bot (it used to drop scheduled_start without a word).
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
  const use = (req: any, _res: any, next: any) => { req.user = { id: 'u1' }; next(); };
  return { authenticate: use, optionalAuth: use, internalAuth: use, requireRole: () => use };
});
const scheduler = vi.hoisted(() => ({
  scheduleBotJoin: vi.fn(async () => 'job'), rescheduleBotJoin: vi.fn(async () => 'job'), cancelScheduledBot: vi.fn(async () => {}),
  markJobExecuted: vi.fn(async () => {}), markJobFailed: vi.fn(async () => {}),
}));
vi.mock('../src/services/botSchedulerService.js', () => scheduler);
vi.mock('../src/services/recallService.js', async (orig) => ({ ...((await orig()) as any), RecallService: { createBot: vi.fn() } }));

const { default: meetingsRouter } = await import('../src/routes/meetings.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

let server: Server; let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/meetings', meetingsRouter);
  app.use(errorHandler);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/meetings`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const MIN = 60_000;
const at = (min: number) => new Date(Date.now() + min * MIN).toISOString();
let db: FakeDb;
beforeEach(() => {
  h.db = db = new FakeDb();
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  scheduler.scheduleBotJoin.mockClear();
  scheduler.rescheduleBotJoin.mockReset().mockResolvedValue('job');
  scheduler.cancelScheduledBot.mockClear();
});

const meeting = (over: Record<string, any> = {}) => db.seed('meetings', {
  user_id: 'u1', title: 'Standup', join_url: 'https://meet.google.com/abc', source: 'manual',
  scheduled_start: at(60), scheduled_end: at(90), auto_join: true, join_offset_minutes: 1, status: 'bot_queued', ...over,
});
const patch = async (id: string, body: unknown) => {
  const res = await fetch(`${base}/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as any };
};

describe('editing the start time of a meeting', () => {
  it('a queued meeting moves its bot to the new start and keeps its duration', async () => {
    const m = meeting();
    const start = at(30);
    const r = await patch(m.id, { scheduled_start: start });
    expect(r.status).toBe(200);
    expect(scheduler.rescheduleBotJoin).toHaveBeenCalledWith(m.id, 'u1', start, 1);
    expect(r.json.meeting).toMatchObject({ scheduled_start: start, status: 'bot_queued', auto_join: true });
    expect(Date.parse(r.json.meeting.scheduled_end) - Date.parse(start)).toBe(30 * MIN);
  });

  it('a start moved into the past is passed on too (the scheduler sends the bot now)', async () => {
    const m = meeting();
    const start = at(-5);
    await patch(m.id, { scheduled_start: start, scheduled_end: at(40) });
    expect(scheduler.rescheduleBotJoin).toHaveBeenCalledWith(m.id, 'u1', start, 1);
  });

  it('a changed join offset alone also moves the bot', async () => {
    const m = meeting();
    await patch(m.id, { join_offset_minutes: 5 });
    expect(scheduler.rescheduleBotJoin).toHaveBeenCalledWith(m.id, 'u1', m.scheduled_start, 5);
  });

  it('the same start, a title edit, or a meeting not queued for the bot moves nothing', async () => {
    const m = meeting();
    await patch(m.id, { scheduled_start: new Date(m.scheduled_start).toISOString() });
    await patch(m.id, { title: 'Renamed' });
    const off = meeting({ auto_join: false, status: 'scheduled' });
    const offStart = at(10);
    const r = await patch(off.id, { scheduled_start: offStart });
    expect(r.json.meeting).toMatchObject({ scheduled_start: offStart, status: 'scheduled' }); // saved, no bot
    for (const status of ['bot_joining', 'bot_in_meeting', 'completed']) {
      const busy = meeting({ status });
      await patch(busy.id, { scheduled_start: at(5) });
    }
    expect(scheduler.rescheduleBotJoin).not.toHaveBeenCalled();
    expect(scheduler.scheduleBotJoin).not.toHaveBeenCalled();
  });

  it('turning auto-record on in the same edit schedules at the new start, not the old one', async () => {
    const m = meeting({ auto_join: false, status: 'scheduled' });
    const start = at(20);
    const r = await patch(m.id, { scheduled_start: start, auto_join: true });
    expect(scheduler.scheduleBotJoin).toHaveBeenCalledWith(m.id, 'u1', start, 1);
    expect(scheduler.rescheduleBotJoin).not.toHaveBeenCalled();
    expect(r.json.meeting).toMatchObject({ status: 'bot_queued', auto_join: true });
  });

  it('an end at or before the start is refused and nothing changes', async () => {
    const m = meeting();
    const r = await patch(m.id, { scheduled_start: at(30), scheduled_end: at(30) });
    expect(r.status).toBe(400);
    expect(scheduler.rescheduleBotJoin).not.toHaveBeenCalled();
    expect(db.rows('meetings')[0]!.scheduled_start).toBe(m.scheduled_start);
  });

  it('a failed reschedule turns auto-record off and says so instead of promising a recording', async () => {
    const m = meeting();
    scheduler.rescheduleBotJoin.mockRejectedValueOnce(new Error('db down'));
    const r = await patch(m.id, { scheduled_start: at(30) });
    expect(r.status).toBe(200);
    expect(r.json.meeting).toMatchObject({ status: 'scheduled', auto_join: false });
    expect(r.json.warning).toMatch(/Auto-record has been turned off/);
  });
});
