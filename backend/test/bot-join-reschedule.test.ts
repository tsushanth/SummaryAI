// Editing a meeting's start time moves its bot (owner 12-26: only switching auto-record off and on used to move it).
// Real botSchedulerService on a fake clock and fake DB; the worker call is a stubbed fetch, so no Recall bot is created.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeDb } from './helpers-fakeDb.js';

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock('../src/lib/supabase.js', () => ({ get supabaseAdmin() { return h.db; } }));
vi.mock('../src/lib/alerts.js', () => ({ reportAlert: vi.fn() }));
vi.mock('../src/config/index.js', () => ({ config: { SERVICE_URL: 'http://worker.test', PORT: 0, INTERNAL_SECRET: 's' } }));

const { scheduleBotJoin, rescheduleBotJoin, hasBotBeenSent } = await import('../src/services/botSchedulerService.js');

const MIN = 60_000;
const NOW = new Date('2026-12-27T09:00:00Z').getTime();
const at = (min: number) => new Date(NOW + min * MIN).toISOString();

let db: FakeDb;
let joins: Array<{ meetingId: string }>;
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'Date'] });
  vi.setSystemTime(NOW);
  h.db = db = new FakeDb();
  joins = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: any) => {
    expect(url).toBe('http://worker.test/internal/worker/bot-join');
    joins.push(JSON.parse(init.body));
    return new Response('{}', { status: 200 });
  }));
  for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const jobs = (status?: string) => db.rows('bot_scheduler_jobs').filter((j) => !status || j.status === status);

describe('rescheduleBotJoin', () => {
  it('a start moved earlier cancels the old timer and joins at the new start minus 1 minute, once', async () => {
    await scheduleBotJoin('m1', 'u1', at(60), 1);
    expect(jobs('scheduled')).toMatchObject([{ scheduled_for: at(59) }]);

    await rescheduleBotJoin('m1', 'u1', at(30), 1);
    expect(jobs('cancelled')).toHaveLength(1);
    expect(jobs('scheduled')).toMatchObject([{ scheduled_for: at(29) }]);

    await vi.advanceTimersByTimeAsync(29 * MIN - 1000);
    expect(joins).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(joins).toEqual([{ meetingId: 'm1', userId: 'u1' }]);
    await vi.advanceTimersByTimeAsync(60 * MIN); // the old 59-minute timer is gone
    expect(joins).toHaveLength(1);
  });

  it('a start moved later waits for the new time instead of the old one', async () => {
    await scheduleBotJoin('m1', 'u1', at(20), 1);
    await rescheduleBotJoin('m1', 'u1', at(90), 1);
    await vi.advanceTimersByTimeAsync(60 * MIN);
    expect(joins).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(30 * MIN);
    expect(joins).toHaveLength(1);
  });

  it('a start moved into the past or within 5 minutes sends the bot now, and the old timer never fires', async () => {
    await scheduleBotJoin('m1', 'u1', at(60), 1);
    expect(await rescheduleBotJoin('m1', 'u1', at(3), 1)).toBe('immediate');
    expect(jobs('scheduled')).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(joins).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(120 * MIN);
    expect(joins).toHaveLength(1);

    const fromNow = (min: number) => new Date(Date.now() + min * MIN).toISOString(); // the clock moved 120 min above
    await scheduleBotJoin('m2', 'u1', fromNow(45), 1);
    expect(await rescheduleBotJoin('m2', 'u1', fromNow(-10), 1)).toBe('immediate');
    await vi.advanceTimersByTimeAsync(120 * MIN);
    expect(joins.filter((j) => j.meetingId === 'm2')).toHaveLength(1);
  });

  it('a bot already sent to Recall is not sent again and nothing is cancelled', async () => {
    db.seed('bot_runs', { meeting_id: 'm1', status: 'joining', recall_bot_id: 'bot-1' });
    await scheduleBotJoin('m2', 'u1', at(60), 1); // another meeting's timer is untouched
    expect(await rescheduleBotJoin('m1', 'u1', at(2), 1)).toBe('bot_already_sent');
    await vi.advanceTimersByTimeAsync(10 * MIN);
    expect(joins).toHaveLength(0);
    expect(jobs('scheduled')).toHaveLength(1);
  });

  it('a finished earlier bot does not count as sent', async () => {
    db.seed('bot_runs', { meeting_id: 'm1', status: 'done', recall_bot_id: 'bot-0' });
    expect(await hasBotBeenSent('m1')).toBe(false);
    for (const status of ['pending', 'joining', 'in_call', 'recording']) {
      db.seed('bot_runs', { meeting_id: `s-${status}`, status, recall_bot_id: 'b' });
      expect(await hasBotBeenSent(`s-${status}`)).toBe(true);
    }
  });

  it('scheduleBotJoin sending now also clears a timer left from an earlier schedule', async () => {
    await scheduleBotJoin('m1', 'u1', at(60), 1);
    await scheduleBotJoin('m1', 'u1', at(1), 1);
    await vi.advanceTimersByTimeAsync(120 * MIN);
    expect(joins).toHaveLength(1);
  });
});
