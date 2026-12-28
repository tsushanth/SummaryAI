import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

let rows: any[] = [];
let filters: any[] = [];
vi.mock('../src/lib/supabase.js', () => {
  const q: any = {};
  for (const m of ['select', 'in', 'gt', 'lte', 'gte', 'limit']) q[m] = (...a: any[]) => { filters.push([m, ...a]); return q; };
  q.then = (res: any) => Promise.resolve({ data: rows, error: null }).then(res);
  return { supabaseAdmin: { from: () => q } };
});
const alerts = vi.hoisted(() => ({ reportAlert: vi.fn(() => true) }));
vi.mock('../src/lib/alerts.js', async (orig) => ({ ...(await orig<any>()), reportAlert: alerts.reportAlert }));

const guard = await import('../src/services/botSessionGuard.js');
const NOW = new Date('2026-12-28T18:00:00Z');
const at = (msAgo: number) => new Date(NOW.getTime() - msAgo).toISOString();
const MIN = 60_000;

beforeEach(() => { rows = []; filters = []; guard.resetBotGuard(); alerts.reportAlert.mockClear(); vi.spyOn(console, 'warn').mockImplementation(() => {}); });
afterEach(() => { delete process.env.BOT_CEILING_CHAT; delete process.env.BOT_DAILY_ALERT_USD; vi.restoreAllMocks(); });

describe('ceiling chat notice', () => {
  const deps = () => ({ sendChat: vi.fn(async () => {}), isExempt: vi.fn(async (u: string) => u === 'owner') });

  it('off by default: nothing is read or sent', async () => {
    const d = deps();
    expect(await guard.sendCeilingNotices(NOW, d)).toBe(0);
    expect(filters).toHaveLength(0);
    expect(d.sendChat).not.toHaveBeenCalled();
  });

  it('on: asks for in-call runs 3h55m..4h old, sends once per run, skips exempt accounts', async () => {
    process.env.BOT_CEILING_CHAT = 'on';
    rows = [
      { id: 'r1', user_id: 'u1', recall_bot_id: 'b1', status: 'in_call', joined_at: at(237 * MIN) },
      { id: 'r2', user_id: 'owner', recall_bot_id: 'b2', status: 'in_call', joined_at: at(237 * MIN) },
    ];
    const d = deps();
    expect(await guard.sendCeilingNotices(NOW, d)).toBe(1);
    expect(d.sendChat).toHaveBeenCalledWith('b1', guard.CEILING_CHAT_MESSAGE);
    expect(filters).toContainEqual(['gt', 'joined_at', at(240 * MIN)]);
    expect(filters).toContainEqual(['lte', 'joined_at', at(235 * MIN)]);
    expect(await guard.sendCeilingNotices(NOW, d)).toBe(0); // not twice
  });

  it('a failed send is logged, not retried, and does not throw', async () => {
    process.env.BOT_CEILING_CHAT = 'on';
    rows = [{ id: 'r1', user_id: 'u1', recall_bot_id: 'b1', status: 'in_call', joined_at: at(237 * MIN) }];
    const d = { sendChat: vi.fn(async () => { throw new Error('Recall 400'); }), isExempt: async () => false };
    expect(await guard.sendCeilingNotices(NOW, d)).toBe(0);
    expect(await guard.sendCeilingNotices(NOW, d)).toBe(0);
    expect(d.sendChat).toHaveBeenCalledTimes(1);
  });

  it('the message is plain ASCII and under 500 characters', () => {
    expect(guard.CEILING_CHAT_MESSAGE).toMatch(/^[\x20-\x7e]+$/);
    expect(guard.CEILING_CHAT_MESSAGE.length).toBeLessThan(500);
  });
});

describe('daily bot-hours spend alert', () => {
  const run = (hours: number) => ({ status: 'completed', joined_at: at(hours * 60 * MIN + MIN), left_at: at(MIN), duration_seconds: null, error_code: null });

  it('under $5 (9 h at $0.50): no alert', async () => {
    rows = [run(9)];
    const r = await guard.checkDailySpend(NOW);
    expect(r!.usd).toBeCloseTo(4.5, 1);
    expect(alerts.reportAlert).not.toHaveBeenCalled();
  });
  it('over $5 (11 h): one alert a day, counts only', async () => {
    rows = [run(6), run(5)];
    const r = await guard.checkDailySpend(NOW);
    expect(r!.alerted).toBe(true);
    expect(alerts.reportAlert).toHaveBeenCalledWith('bot_spend', 'BOT_DAILY_SPEND_HIGH', { usd: '5.50', hours: '11.0', threshold: 5 }, expect.any(Number));
    await guard.checkDailySpend(NOW);
    expect(alerts.reportAlert).toHaveBeenCalledTimes(1);
  });
  it('BOT_DAILY_ALERT_USD sets the threshold; off turns it off', async () => {
    rows = [run(3)];
    process.env.BOT_DAILY_ALERT_USD = '1';
    expect((await guard.checkDailySpend(NOW))!.alerted).toBe(true);
    process.env.BOT_DAILY_ALERT_USD = 'off';
    expect(await guard.checkDailySpend(NOW)).toBeNull();
  });
});
