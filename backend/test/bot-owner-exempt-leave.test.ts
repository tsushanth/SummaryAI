import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';
process.env.RECALL_API_KEY = 'recall-test-key';

vi.mock('../src/lib/supabase.js', () => {
  const q: any = {};
  for (const m of ['select', 'eq', 'in', 'gte', 'limit']) q[m] = () => q;
  q.then = (res: any) => Promise.resolve({ data: [], error: null }).then(res);
  return { supabaseAdmin: { from: () => q } };
});

const OWNER = '11111111-1111-1111-1111-111111111111';
const OTHER = '22222222-2222-2222-2222-222222222222';
let sent: any[] = [];

async function load() {
  vi.resetModules();
  process.env.BOT_CAP_EXEMPT_USER_IDS = ` ${OWNER.toUpperCase()} , 33333333-3333-3333-3333-333333333333`;
  return import('../src/services/recallService.js');
}

beforeEach(() => {
  sent = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (_u: string, init: any) => {
    sent.push(JSON.parse(init.body));
    return new Response(JSON.stringify({ id: 'bot_1', status: 'ready', meeting_url: 'x' }), { status: 200 });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); delete process.env.BOT_CAP_EXEMPT_USER_IDS; });

describe('every bot: relaxed bot detection; the session ceiling only when the caller passes one', () => {
  it('no ceiling passed (exempt account): no in_call_recording_timeout, everyone_left kept, detection relaxed', async () => {
    const { RecallService } = await load();
    await RecallService.createBot({ meeting_url: 'https://meet.google.com/abc', user_id: OWNER } as any);
    const leave = sent[0].automatic_leave;
    expect(leave.in_call_recording_timeout).toBeUndefined();
    expect(leave.everyone_left_timeout).toBe(30);
    expect(leave.bot_detection.using_participant_events).toEqual({ activate_after: 14400, timeout: 600 });
    expect(leave.bot_detection.using_participant_names.timeout).toBe(600);
    expect(leave.silence_detection).toEqual({ timeout: 3600, activate_after: 1200 });
  });

  it('other users: the same detection, and the 4 h ceiling the caller passes', async () => {
    const { RecallService } = await load();
    await RecallService.createBot({ meeting_url: 'https://meet.google.com/abc', user_id: OTHER } as any, { maxDurationSeconds: 14400 });
    const leave = sent[0].automatic_leave;
    expect(leave.bot_detection.using_participant_events.activate_after).toBe(14400);
    expect(leave.in_call_recording_timeout).toBe(14400);
  });
});

describe('BOT_CHAT_NOTICES=on: join message, chat events, later Recall backstops', () => {
  afterEach(() => { delete process.env.BOT_CHAT_NOTICES; delete process.env.SERVICE_URL; });
  it('adds the join notice, subscribes to chat and participant events, and moves Recall\'s own rules later', async () => {
    const { RecallService } = await load();
    vi.resetModules();
    process.env.BOT_CHAT_NOTICES = 'on';
    process.env.SERVICE_URL = 'https://svc.example';
    const { RecallService: R } = await import('../src/services/recallService.js');
    const { NOTICE } = await import('../src/lib/botNotices.js');
    void RecallService;
    await R.createBot({ meeting_url: 'https://meet.google.com/abc', user_id: OTHER } as any, { maxDurationSeconds: 14400 });
    const b = sent[0];
    expect(b.chat.on_bot_join).toEqual({ send_to: 'everyone', message: NOTICE.join });
    expect(b.recording_config.realtime_endpoints[0].events).toEqual(expect.arrayContaining(['participant_events.chat_message', 'participant_events.join', 'participant_events.leave']));
    expect(b.automatic_leave.silence_detection).toEqual({ timeout: 3900, activate_after: 1200 });
    expect(b.automatic_leave.bot_detection.using_participant_names.timeout).toBe(1200);
  });
});

describe('checkBotMonthlyCap for an exempt account', () => {
  it('is unlimited with no session limit, without reading the database', async () => {
    vi.resetModules();
    process.env.BOT_CAP_EXEMPT_USER_IDS = OWNER;
    const { checkBotMonthlyCap, enforceBotMonthlyCap } = await import('../src/services/botUsageCap.js');
    const d = await checkBotMonthlyCap(OWNER);
    expect(d).toMatchObject({ allowed: true, tier: 'unlimited', reason: 'exempt_allowlist' });
    expect(d.maxSessionSeconds).toBeUndefined();
    expect(await enforceBotMonthlyCap(OWNER)).toEqual({});
  });
});

describe('BOT_CAP_EXEMPT_EMAILS (confirmed email only)', () => {
  async function loadWith(user: any, error: any = null) {
    vi.resetModules();
    delete process.env.BOT_CAP_EXEMPT_USER_IDS;
    process.env.BOT_CAP_EXEMPT_EMAILS = 'Someone.Exempt@Example.test, other@example.test';
    const getUserById = vi.fn(async () => ({ data: { user }, error }));
    vi.doMock('../src/lib/supabase.js', () => ({ supabaseAdmin: { auth: { admin: { getUserById } } } }));
    const mod = await import('../src/lib/botCapExempt.js');
    return { ...mod, getUserById };
  }
  afterEach(() => { delete process.env.BOT_CAP_EXEMPT_EMAILS; vi.doUnmock('../src/lib/supabase.js'); });

  it('a confirmed listed email is exempt (case-insensitive) and the lookup is cached', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { isBotCapExemptAccount, getUserById } = await loadWith({ email: 'someone.exempt@example.TEST', email_confirmed_at: '2026-12-01T00:00:00Z' });
    expect(await isBotCapExemptAccount(OTHER, 1000)).toBe(true);
    expect(await isBotCapExemptAccount(OTHER, 2000)).toBe(true);
    expect(getUserById).toHaveBeenCalledTimes(1);
  });
  it('an unconfirmed listed email is not exempt', async () => {
    const { isBotCapExemptAccount } = await loadWith({ email: 'someone.exempt@example.test', email_confirmed_at: null });
    expect(await isBotCapExemptAccount(OTHER)).toBe(false);
  });
  it('an unlisted email is not exempt', async () => {
    const { isBotCapExemptAccount } = await loadWith({ email: 'nobody@example.test', email_confirmed_at: '2026-12-01T00:00:00Z' });
    expect(await isBotCapExemptAccount(OTHER)).toBe(false);
  });
  it('a failed lookup is not exempt and does not throw', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { isBotCapExemptAccount } = await loadWith(null, { message: 'boom' });
    expect(await isBotCapExemptAccount(OTHER)).toBe(false);
  });
});
