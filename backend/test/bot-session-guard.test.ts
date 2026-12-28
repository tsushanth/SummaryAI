import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

// table -> rows returned for any query on it
let tables: Record<string, any[]> = {};
let filters: any[] = [];
vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: {
    from: (t: string) => {
      const q: any = {};
      for (const m of ['select', 'in', 'gt', 'lte', 'gte', 'eq', 'order', 'limit']) q[m] = (...a: any[]) => { filters.push([t, m, ...a]); return q; };
      q.then = (res: any) => Promise.resolve({ data: tables[t] ?? [], error: null }).then(res);
      return q;
    },
  },
}));
const alerts = vi.hoisted(() => ({ reportAlert: vi.fn(() => true) }));
vi.mock('../src/lib/alerts.js', async (orig) => ({ ...(await orig<any>()), reportAlert: alerts.reportAlert }));

const guard = await import('../src/services/botSessionGuard.js');
const { NOTICE, isStopCommand } = await import('../src/lib/botNotices.js');
const MIN = 60_000;
const NOW = new Date('2026-12-28T18:00:00Z');
const at = (msAgo: number, base = NOW) => new Date(base.getTime() - msAgo).toISOString();
const deps = () => ({ sendChat: vi.fn(async () => {}), leaveCall: vi.fn(async () => {}), isExempt: vi.fn(async (u: string) => u === 'owner') });
const run = (joinedMinAgo: number, user = 'u1', id = 'r1', bot = 'b1') => ({ id, user_id: user, recall_bot_id: bot, joined_at: at(joinedMinAgo * MIN) });

beforeEach(() => { tables = {}; filters = []; guard.resetBotGuard(); alerts.reportAlert.mockClear(); vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {}); });
afterEach(() => { delete process.env.BOT_CHAT_NOTICES; delete process.env.BOT_DAILY_ALERT_USD; vi.restoreAllMocks(); });

describe('notices off (default)', () => {
  it('nothing is read, posted or left', async () => {
    const d = deps();
    expect(await guard.guardBots(NOW, d)).toEqual([]);
    expect(filters).toHaveLength(0);
    expect(await guard.handleParticipantEvent('participant_events.chat_message', 'b1', { id: 1, name: 'A' }, '/mm stop', NOW.getTime(), d)).toBe('ignored');
    expect(d.leaveCall).not.toHaveBeenCalled();
  });
});

describe('notices on', () => {
  beforeEach(() => { process.env.BOT_CHAT_NOTICES = 'on'; });

  it('ceiling: notice 5 min before 4 h, once; not for exempt accounts', async () => {
    tables.bot_runs = [run(237), run(237, 'owner', 'r2', 'b2')];
    tables.live_transcripts = [{ created_at: at(MIN) }];
    const d = deps();
    expect(await guard.guardBots(NOW, d)).toEqual(['ceiling']);
    expect(d.sendChat).toHaveBeenCalledWith('b1', NOTICE.ceiling);
    expect(d.sendChat).toHaveBeenCalledTimes(1);
    expect(await guard.guardBots(NOW, d)).toEqual([]);
  });

  it('silence: notice at 55 min, leave at 60 min, speech in between resets', async () => {
    tables.bot_runs = [run(120)];
    const d = deps();
    tables.live_transcripts = [{ created_at: at(50 * MIN) }];
    expect(await guard.guardBots(NOW, d)).toEqual([]);
    tables.live_transcripts = [{ created_at: at(55 * MIN) }];
    expect(await guard.guardBots(NOW, d)).toEqual(['silence']);
    expect(d.sendChat).toHaveBeenCalledWith('b1', NOTICE.silence);
    const later = new Date(NOW.getTime() + 5 * MIN);
    await guard.guardBots(later, d);
    expect(d.leaveCall).toHaveBeenCalledWith('b1');
  });

  it('silence: someone speaks after the notice -> no leave, and a later silence is announced again', async () => {
    tables.bot_runs = [run(120)];
    const d = deps();
    tables.live_transcripts = [{ created_at: at(55 * MIN) }];
    await guard.guardBots(NOW, d);
    const later = new Date(NOW.getTime() + 5 * MIN);
    tables.live_transcripts = [{ created_at: at(MIN, later) }];
    await guard.guardBots(later, d);
    expect(d.leaveCall).not.toHaveBeenCalled();
    const muchLater = new Date(later.getTime() + 56 * MIN);
    expect(await guard.guardBots(muchLater, d)).toEqual(['silence']);
  });

  it('a meeting with no transcript yet counts silence from the join (no leave in the first 55 min)', async () => {
    tables.bot_runs = [run(30)];
    tables.live_transcripts = [];
    expect(await guard.guardBots(NOW, deps())).toEqual([]);
  });

  it('notetakers only: notice after 5 min, leave 5 min later; a person joining resets it', async () => {
    tables.bot_runs = [run(60)];
    tables.live_transcripts = [{ created_at: at(MIN) }];
    const d = deps();
    const t0 = NOW.getTime() - 6 * MIN;
    await guard.handleParticipantEvent('participant_events.join', 'b1', { id: 1, name: 'Ana' }, undefined, t0 - MIN, d);
    await guard.handleParticipantEvent('participant_events.join', 'b1', { id: 2, name: 'Fireflies.ai Notetaker Ana' }, undefined, t0 - MIN, d);
    await guard.handleParticipantEvent('participant_events.leave', 'b1', { id: 1 }, undefined, t0, d);
    expect(await guard.guardBots(NOW, d)).toEqual(['notetakersOnly']);
    expect(d.sendChat).toHaveBeenCalledWith('b1', NOTICE.notetakersOnly);
    await guard.guardBots(new Date(NOW.getTime() + 5 * MIN), d);
    expect(d.leaveCall).toHaveBeenCalledWith('b1');
  });

  it('notetakers only: a person rejoining before the leave cancels it', async () => {
    tables.bot_runs = [run(60)];
    tables.live_transcripts = [{ created_at: at(MIN) }];
    const d = deps();
    await guard.handleParticipantEvent('participant_events.join', 'b1', { id: 2, name: 'Otter Notetaker' }, undefined, NOW.getTime() - 6 * MIN, d);
    await guard.guardBots(NOW, d);
    await guard.handleParticipantEvent('participant_events.join', 'b1', { id: 3, name: 'Ben' }, undefined, NOW.getTime() + MIN, d);
    await guard.guardBots(new Date(NOW.getTime() + 5 * MIN), d);
    expect(d.leaveCall).not.toHaveBeenCalled();
  });

  it('/mm stop in the chat: acknowledges and leaves; other chat is ignored', async () => {
    const d = deps();
    expect(await guard.handleParticipantEvent('participant_events.chat_message', 'b1', { id: 1, name: 'A' }, 'hello', NOW.getTime(), d)).toBe('ignored');
    expect(await guard.handleParticipantEvent('participant_events.chat_message', 'b1', { id: 1, name: 'A' }, '  /MM   Stop ', NOW.getTime(), d)).toBe('stopped');
    expect(d.sendChat).toHaveBeenCalledWith('b1', NOTICE.stopAck);
    expect(d.leaveCall).toHaveBeenCalledWith('b1');
  });

  it('stop command matching ignores Teams HTML and case', () => {
    expect(isStopCommand('<p>/mm leave</p>')).toBe(true);
    expect(isStopCommand('/mm stopper')).toBe(false);
    expect(isStopCommand(42)).toBe(false);
  });

  it('every notice is plain ASCII and short', () => {
    for (const m of Object.values(NOTICE)) { expect(m).toMatch(/^[\x20-\x7e]+$/); expect(m.length).toBeLessThan(300); }
  });
});

describe('daily bot-hours spend alert', () => {
  const r = (hours: number) => ({ status: 'completed', joined_at: at(hours * 60 * MIN + MIN), left_at: at(MIN), duration_seconds: null, error_code: null });
  it('under $5 (9 h at $0.50): no alert', async () => {
    tables.bot_runs = [r(9)];
    expect((await guard.checkDailySpend(NOW))!.usd).toBeCloseTo(4.5, 1);
    expect(alerts.reportAlert).not.toHaveBeenCalled();
  });
  it('over $5 (11 h): one alert a day, counts only', async () => {
    tables.bot_runs = [r(6), r(5)];
    expect((await guard.checkDailySpend(NOW))!.alerted).toBe(true);
    expect(alerts.reportAlert).toHaveBeenCalledWith('bot_spend', 'BOT_DAILY_SPEND_HIGH', { usd: '5.50', hours: '11.0', threshold: 5 }, expect.any(Number));
    await guard.checkDailySpend(NOW);
    expect(alerts.reportAlert).toHaveBeenCalledTimes(1);
  });
  it('BOT_DAILY_ALERT_USD sets the threshold; off turns it off', async () => {
    tables.bot_runs = [r(3)];
    process.env.BOT_DAILY_ALERT_USD = '1';
    expect((await guard.checkDailySpend(NOW))!.alerted).toBe(true);
    process.env.BOT_DAILY_ALERT_USD = 'off';
    expect(await guard.checkDailySpend(NOW)).toBeNull();
  });
});
