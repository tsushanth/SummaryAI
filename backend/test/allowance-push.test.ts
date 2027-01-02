import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

let warned: any[] = [];
vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: { from: () => { const q: any = {}; for (const m of ['select', 'eq', 'limit']) q[m] = () => q; q.then = (r: any) => Promise.resolve({ data: warned, error: null }).then(r); return q; } },
}));
const m = vi.hoisted(() => ({
  sendToUser: vi.fn(async () => 1),
  trackBotStep: vi.fn(async () => {}),
  checkBotMonthlyCap: vi.fn(),
}));
vi.mock('../src/services/pushNotifications.js', () => ({
  sendToUser: m.sendToUser,
  meetingLabel: (x: { title?: string | null; platform?: string | null }) => x.title || (x.platform === 'zoom' ? 'Zoom' : ''),
}));
vi.mock('../src/services/botEvents.js', () => ({ trackBotStep: m.trackBotStep }));
vi.mock('../src/services/botUsageCap.js', () => ({ checkBotMonthlyCap: m.checkBotMonthlyCap }));

const push = await import('../src/services/allowancePush.js');
const NOW = new Date('2026-12-28T18:00:00Z');
const decision = (used: number, cap = 120, tier = 'free') => ({ tier, reason: used >= cap ? 'cap_reached' : 'under_cap', usedMinutes: used, capMinutes: cap });

beforeEach(() => { warned = []; m.sendToUser.mockClear(); m.trackBotStep.mockClear(); m.checkBotMonthlyCap.mockReset(); process.env.BOT_ALLOWANCE_PUSH = 'on'; });
afterEach(() => { delete process.env.BOT_ALLOWANCE_PUSH; });

describe('refused', () => {
  it('sends type, kind, label and month', async () => {
    expect(await push.notifyRefused('u1', { title: 'Weekly sync' }, NOW)).toBe(true);
    expect(m.sendToUser).toHaveBeenCalledWith('u1', { type: 'bot_allowance', kind: 'refused', meeting_label: 'Weekly sync', month: '2026-12' });
  });
  it('no name for the meeting: nothing sent (the approved text needs one)', async () => {
    expect(await push.notifyRefused('u1', { title: null, platform: null }, NOW)).toBe(false);
    expect(m.sendToUser).not.toHaveBeenCalled();
  });
  it('off by default', async () => {
    delete process.env.BOT_ALLOWANCE_PUSH;
    expect(await push.notifyRefused('u1', { title: 'x' }, NOW)).toBe(false);
  });
});

describe('warn80', () => {
  it('96 of 120: sends once, stores the marker first', async () => {
    m.checkBotMonthlyCap.mockResolvedValue(decision(96));
    expect(await push.maybeWarn80('u1', NOW)).toBe(true);
    expect(m.trackBotStep).toHaveBeenCalledWith('bot_plan_step', 'push_warn80_sent', 'u1', { month: '2026-12' });
    expect(m.sendToUser).toHaveBeenCalledWith('u1', { type: 'bot_allowance', kind: 'warn80', used_minutes: '96', limit_minutes: '120', month: '2026-12' });
  });
  it('already warned this month: nothing', async () => {
    m.checkBotMonthlyCap.mockResolvedValue(decision(100));
    warned = [{ id: 'x' }];
    expect(await push.maybeWarn80('u1', NOW)).toBe(false);
    expect(m.sendToUser).not.toHaveBeenCalled();
  });
  it.each([[95], [120], [130]])('%i of 120: no warning (under 80%, or at the limit where refusal speaks)', async (used) => {
    m.checkBotMonthlyCap.mockResolvedValue(decision(used));
    expect(await push.maybeWarn80('u1', NOW)).toBe(false);
  });
  it('unlimited and lookup failures: nothing', async () => {
    m.checkBotMonthlyCap.mockResolvedValue({ tier: 'unlimited', reason: 'exempt_allowlist', usedMinutes: null, capMinutes: 120 });
    expect(await push.maybeWarn80('u1', NOW)).toBe(false);
    m.checkBotMonthlyCap.mockResolvedValue({ tier: 'free', reason: 'lookup_failed', usedMinutes: null, capMinutes: 120 });
    expect(await push.maybeWarn80('u1', NOW)).toBe(false);
  });
  it('plan tier: 80% of 480', async () => {
    m.checkBotMonthlyCap.mockResolvedValue(decision(384, 480, 'plan'));
    expect(await push.maybeWarn80('u1', NOW)).toBe(true);
  });
});
