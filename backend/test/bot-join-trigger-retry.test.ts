// The scheduler's call to our own /internal/worker/bot-join is retried on a network error, a timeout or 502/503/504 (the
// job is already claimed, so before this one failed call meant the bot never joined). 4xx and other 5xx are final.
import { describe, it, expect, vi, beforeEach } from 'vitest';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

const alerts = vi.hoisted(() => vi.fn());
vi.mock('../src/lib/alerts.js', () => ({ reportAlert: alerts }));
vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: {} }));

const { postBotJoin, triggerBotJoin, BOT_JOIN_ATTEMPTS } = await import('../src/services/botSchedulerService.js');

const answer = (status: number) => new Response(status === 200 ? '{"ok":true}' : 'err', { status });
function deps(...steps: Array<number | Error>) {
  const sleeps: number[] = [];
  const fetch = vi.fn(async () => {
    const s = steps.shift();
    if (s instanceof Error) throw s;
    return answer(s ?? 200);
  });
  return { fetch: fetch as unknown as typeof globalThis.fetch, sleep: async (ms: number) => { sleeps.push(ms); }, sleeps, calls: fetch };
}
const init = { headers: {}, body: '{}' };

beforeEach(() => { alerts.mockReset(); vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {}); });

describe('postBotJoin', () => {
  it('retries a 503 and a connection error, then succeeds, backing off 1 s then 3 s', async () => {
    const d = deps(503, Object.assign(new TypeError('fetch failed'), {}), 200);
    const r = await postBotJoin('http://x/internal/worker/bot-join', init, d);
    expect('response' in r && r.response.status).toBe(200);
    expect(d.calls).toHaveBeenCalledTimes(3);
    expect(d.sleeps).toEqual([1000, 3000]);
  });
  it('stops after BOT_JOIN_ATTEMPTS tries and returns the last answer', async () => {
    const d = deps(502, 504, 503, 200);
    const r = await postBotJoin('http://x', init, d);
    expect(d.calls).toHaveBeenCalledTimes(BOT_JOIN_ATTEMPTS);
    expect('response' in r && r.response.status).toBe(503);
  });
  it('does not retry a 4xx or a 500', async () => {
    for (const status of [400, 401, 404, 500]) {
      const d = deps(status, 200);
      const r = await postBotJoin('http://x', init, d);
      expect(d.calls).toHaveBeenCalledTimes(1);
      expect('response' in r && r.response.status).toBe(status);
    }
  });
  it('gives each attempt a timeout signal', async () => {
    const d = deps(200);
    await postBotJoin('http://x', init, d);
    const opts = (d.calls.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect(opts.signal).toBeInstanceOf(AbortSignal);
    expect(opts.method).toBe('POST');
  });
  it('returns the error when no attempt got an answer', async () => {
    const d = deps(new Error('a'), new Error('b'), new Error('c'));
    const r = await postBotJoin('http://x', init, d);
    expect('error' in r && (r.error as Error).message).toBe('c');
  });
});

describe('triggerBotJoin', () => {
  it('a brief 503 no longer loses the join: no alert', async () => {
    const d = deps(503, 200);
    await triggerBotJoin('m1', 'u1', d);
    expect(d.calls).toHaveBeenCalledTimes(2);
    expect(alerts).not.toHaveBeenCalled();
  });
  it('alerts once when every attempt failed', async () => {
    const d = deps(new Error('down'), new Error('down'), new Error('down'));
    await triggerBotJoin('m1', 'u1', d);
    expect(alerts).toHaveBeenCalledWith('bot_join_failed', 'TRIGGER_UNREACHABLE', { attempts: 3 });
  });
  it('alerts with the status for a final error answer', async () => {
    const d = deps(404);
    await triggerBotJoin('m1', 'u1', d);
    expect(alerts).toHaveBeenCalledWith('bot_join_failed', 'WORKER_HTTP_ERROR', { status: 404, attempts: 1 });
  });
});
