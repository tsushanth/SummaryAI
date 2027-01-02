import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { createHash } from 'node:crypto';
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
vi.mock('../src/lib/alerts.js', () => ({ reportAlert: vi.fn(), reportProviderHttpFailure: vi.fn() }));
vi.mock('../src/middleware/auth.js', () => ({
  authenticate: (req: any, res: any, next: any) => {
    const id = req.headers['x-user'];
    if (!id) return res.status(401).json({ error: { code: 'UNAUTHORIZED' } });
    req.user = { id }; next();
  },
}));
const play = vi.hoisted(() => ({ getSubscriptionPurchase: vi.fn(), acknowledgeSubscription: vi.fn(async () => {}) }));
vi.mock('../src/services/googlePlayBilling.js', () => play);

const { default: router } = await import('../src/routes/botAllowance.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { config } = await import('../src/config/index.js');
const cap = await import('../src/services/botUsageCap.js');
const plan = await import('../src/services/botPlan.js');

const U = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const TOKEN = 'play-token-aaaaaaaaaaaaaaaa';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const at = (ms: number) => new Date(ms).toISOString();
const SWITCHES = ['BOT_PLAN_ENABLED', 'BOT_PLAN_TESTER_IDS', 'NEXT_MEETING_PROMPT_ENABLED', 'NEXT_MEETING_PROMPT_TESTER_IDS'];

const purchase = (over: Record<string, unknown> = {}) => ({
  subscriptionState: 'SUBSCRIPTION_STATE_ACTIVE',
  acknowledgementState: 'ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED',
  lineItems: [{ productId: 'monthly', expiryTime: at(Date.now() + 30 * DAY) }],
  externalAccountIdentifiers: { obfuscatedExternalAccountId: sha(U) },
  ...over,
});
const planRow = (over: Record<string, unknown> = {}) => ({
  user_id: U, product_id: 'monthly', token_hash: sha(TOKEN), purchase_token: TOKEN, state: 'SUBSCRIPTION_STATE_ACTIVE',
  expires_at: at(Date.now() + 20 * DAY), checked_at: at(Date.now() - HOUR), ...over,
});

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  h.db = db;
  for (const k of SWITCHES) delete process.env[k];
  for (const k of ['BOT_PLAN_MONTHLY_CAP_MINUTES', 'BOT_CAP_EXEMPT_USER_IDS', 'BOT_FREE_MONTHLY_CAP_MINUTES']) delete (config as any)[k];
  play.getSubscriptionPurchase.mockReset();
  play.acknowledgeSubscription.mockClear();
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); for (const k of SWITCHES) delete process.env[k]; });

/** Bot minutes used this month (on the 1st, so it is always in the past and in the month). */
function used(mins: number) {
  const start = new Date(); start.setUTCDate(1); start.setUTCHours(0, 0, 0, 0);
  db.seed('bot_runs', { user_id: U, status: 'completed', joined_at: start.toISOString(), left_at: at(start.getTime() + mins * 60_000) });
}
const events = (name = 'bot_plan_step') => db.rows('activation_events').filter((e) => e.name === name).map((e) => e.props.step);

describe('the plan limit', () => {
  it('a verified purchase gives 480 minutes, the free ones included', async () => {
    db.seed('bot_plan_purchases', planRow());
    used(130);
    expect(await cap.checkBotMonthlyCap(U)).toMatchObject({ allowed: true, tier: 'plan', capMinutes: 480, remainingMinutes: 350, maxSessionSeconds: 240 * 60 });
  });
  it('at 480 the bot is refused, with the reset date and a message that does not say free', async () => {
    db.seed('bot_plan_purchases', planRow());
    used(480);
    const d = await cap.checkBotMonthlyCap(U);
    expect(d).toMatchObject({ allowed: false, tier: 'plan', reason: 'cap_reached' });
    const e = cap.botCapError(d);
    expect(e.code).toBe('BOT_MONTHLY_CAP_REACHED');
    expect(e.details).toMatchObject({ tier: 'plan', cap_minutes: '480', resets_at: d.resetsAt });
    expect(e.message).toContain('480');
    expect(e.message).not.toContain('free');
  });
  it('near the limit the session still gets the full ceiling (the bot stays to the end)', async () => {
    db.seed('bot_plan_purchases', planRow());
    used(450);
    expect((await cap.checkBotMonthlyCap(U)).maxSessionSeconds).toBe(240 * 60);
  });
  it('a bad BOT_PLAN_MONTHLY_CAP_MINUTES falls back to 480, never to no limit', () => {
    for (const bad of ['', '0', '-1', 'x']) { (config as any).BOT_PLAN_MONTHLY_CAP_MINUTES = bad; expect(cap.botPlanCapMinutes()).toBe(480); }
  });
  it('a bought plan keeps working when the switch is turned off again', async () => {
    db.seed('bot_plan_purchases', planRow());
    used(200);
    expect(process.env.BOT_PLAN_ENABLED).toBeUndefined();
    expect((await cap.checkBotMonthlyCap(U)).allowed).toBe(true);
  });
});

describe('paid profiles from before', () => {
  const profile = (subscribed_at: string | null) => db.seed('profiles', { id: U, subscription_status: 'active', subscription_expires_at: at(Date.now() + 90 * DAY), subscribed_at });
  it.each([['2026-05-16T00:00:00Z'], [null]])('subscribed %s: still no limit with the plan on', async (when) => {
    process.env.BOT_PLAN_ENABLED = 'true';
    profile(when);
    used(900);
    const d = await cap.checkBotMonthlyCap(U);
    expect(d).toMatchObject({ allowed: true, tier: 'unlimited' });
    expect(d.maxSessionSeconds).toBe(240 * 60);
  });
  it('a subscription since the plan has a limit gets 480 once the plan is on, and no limit while it is off', async () => {
    profile('2026-12-20T00:00:00Z');
    used(500);
    expect((await cap.checkBotMonthlyCap(U)).allowed).toBe(true);
    process.env.BOT_PLAN_ENABLED = 'true';
    expect(await cap.checkBotMonthlyCap(U)).toMatchObject({ allowed: false, tier: 'plan' });
  });
});

describe('re-checking with Google', () => {
  it('a renewal: the stored end has passed, Google says the next one', async () => {
    db.seed('bot_plan_purchases', planRow({ expires_at: at(Date.now() - HOUR) }));
    play.getSubscriptionPurchase.mockResolvedValue(purchase());
    expect(await plan.hasVerifiedPlan(U)).toBe(true);
    expect(Date.parse(db.rows('bot_plan_purchases')[0]!.expires_at)).toBeGreaterThan(Date.now());
    play.getSubscriptionPurchase.mockClear();
    expect(await plan.hasVerifiedPlan(U)).toBe(true);
    expect(play.getSubscriptionPurchase).not.toHaveBeenCalled();
  });
  it.each(['SUBSCRIPTION_STATE_EXPIRED', 'SUBSCRIPTION_STATE_ON_HOLD', 'SUBSCRIPTION_STATE_PAUSED'])('%s ends the plan, and Google is not asked again the same day', async (state) => {
    db.seed('bot_plan_purchases', planRow({ checked_at: at(Date.now() - 2 * DAY) }));
    play.getSubscriptionPurchase.mockResolvedValue(purchase({ subscriptionState: state }));
    expect(await plan.hasVerifiedPlan(U)).toBe(false);
    expect(await plan.hasVerifiedPlan(U)).toBe(false);
    expect(play.getSubscriptionPurchase).toHaveBeenCalledTimes(1);
  });
  it('cancelled but paid until later still counts', async () => {
    db.seed('bot_plan_purchases', planRow({ state: 'SUBSCRIPTION_STATE_CANCELED' }));
    expect(await plan.hasVerifiedPlan(U)).toBe(true);
  });
  it('Google unreachable: three days of grace, then free', async () => {
    play.getSubscriptionPurchase.mockRejectedValue(new Error('503'));
    const row = db.seed('bot_plan_purchases', planRow({ expires_at: at(Date.now() - 2 * DAY) }));
    expect(await plan.hasVerifiedPlan(U)).toBe(true);
    row.expires_at = at(Date.now() - 4 * DAY);
    expect(await plan.hasVerifiedPlan(U)).toBe(false);
  });
  it('a purchase Google no longer knows is over', async () => {
    play.getSubscriptionPurchase.mockRejectedValue({ response: { status: 410 } });
    db.seed('bot_plan_purchases', planRow({ expires_at: at(Date.now() - HOUR) }));
    expect(await plan.hasVerifiedPlan(U)).toBe(false);
  });
  it('without the table nobody has the plan and the free limit still holds', async () => {
    db.missing.add('bot_plan_purchases.user_id');
    const from = db.from;
    (db as any).from = (t: string) => {
      const q = from(t);
      if (t === 'bot_plan_purchases') q.maybeSingle = async () => ({ data: null, error: { code: 'PGRST205', message: 'not in the schema cache' } });
      return q;
    };
    used(120);
    expect(await cap.checkBotMonthlyCap(U)).toMatchObject({ allowed: false, tier: 'free' });
  });
});

describe('routes', () => {
  let server: Server; let base: string;
  beforeAll(async () => {
    const app = express();
    app.use(express.json());
    app.use('/api/bot-allowance', router);
    app.use(errorHandler);
    await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/bot-allowance`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  const call = async (method: string, path = '', body?: unknown, headers: Record<string, string> = { 'x-user': U }) => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: res.status, json: (await res.json().catch(() => ({}))) as any };
  };
  const buy = (token = TOKEN, user = U, product = 'monthly') => call('POST', '/purchase', { purchase_token: token, product_id: product }, { 'x-user': user });

  it('needs a signed-in account', async () => {
    expect((await call('GET', '', undefined, {})).status).toBe(401);
    expect((await call('POST', '/purchase', {}, {})).status).toBe(401);
  });
  it('switches off (the default): says so and reads nothing', async () => {
    expect((await call('GET')).json).toEqual({ enabled: false, next_meeting_prompt: false });
    expect(db.log).toHaveLength(0);
  });
  it('switched on for a tester only', async () => {
    process.env.BOT_PLAN_TESTER_IDS = U;
    used(45);
    expect((await call('GET')).json).toMatchObject({ enabled: true, next_meeting_prompt: false, tier: 'free', used_minutes: 45, remaining_minutes: 75, limit_minutes: 120, free_minutes: 120, plan_minutes: 480, product_id: 'monthly' });
    expect((await call('GET', '', undefined, { 'x-user': OTHER })).json.enabled).toBe(false);
  });
  it('saying "I am subscribed" in a header changes nothing', async () => {
    process.env.BOT_PLAN_ENABLED = 'true';
    used(120);
    const r = await call('GET', '', undefined, { 'x-user': U, 'x-subscription-active': 'true' });
    expect(r.json).toMatchObject({ tier: 'free', remaining_minutes: 0 });
    await expect(cap.enforceBotMonthlyCap(U)).rejects.toMatchObject({ code: 'BOT_MONTHLY_CAP_REACHED' });
  });
  it('a real purchase: checked with Google, stored, acknowledged, counted once', async () => {
    process.env.BOT_PLAN_ENABLED = 'true';
    used(120);
    play.getSubscriptionPurchase.mockResolvedValue(purchase({ acknowledgementState: 'ACKNOWLEDGEMENT_STATE_PENDING' }));
    const r = await buy();
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ tier: 'plan', limit_minutes: 480, remaining_minutes: 360 });
    expect(play.acknowledgeSubscription).toHaveBeenCalledWith('monthly', TOKEN);
    expect((await buy()).status).toBe(200);
    expect(db.rows('bot_plan_purchases')).toHaveLength(1);
    expect(events()).toEqual(['bought']);
    await expect(cap.enforceBotMonthlyCap(U)).resolves.toEqual({ maxDurationSeconds: 240 * 60 });
  });
  it('a licence tester purchase is marked as a test', async () => {
    play.getSubscriptionPurchase.mockResolvedValue(purchase({ testPurchase: {} }));
    await buy();
    expect(db.rows('activation_events')[0]!.props).toMatchObject({ step: 'bought', test: true });
  });
  it('a purchase made for another account is refused', async () => {
    play.getSubscriptionPurchase.mockResolvedValue(purchase());
    const r = await buy(TOKEN, OTHER);
    expect([r.status, r.json.error.code]).toEqual([409, 'BOT_PLAN_OTHER_ACCOUNT']);
    expect(db.rows('bot_plan_purchases')).toHaveLength(0);
  });
  it('an unmarked purchase works for the first account only', async () => {
    play.getSubscriptionPurchase.mockResolvedValue(purchase({ externalAccountIdentifiers: undefined }));
    expect((await buy(TOKEN, U)).status).toBe(200);
    expect((await buy(TOKEN, OTHER)).status).toBe(409);
  });
  it.each([
    ['another product', { lineItems: [{ productId: 'mm_coach_unlimited_monthly', expiryTime: at(Date.now() + DAY) }] }],
    ['pending payment', { subscriptionState: 'SUBSCRIPTION_STATE_PENDING' }],
    ['expired', { lineItems: [{ productId: 'monthly', expiryTime: at(Date.now() - DAY) }] }],
  ])('%s: refused', async (_n, over) => {
    play.getSubscriptionPurchase.mockResolvedValue(purchase(over));
    const r = await buy();
    expect([r.status, r.json.error.code]).toEqual([400, 'BOT_PLAN_PURCHASE_INVALID']);
  });
  it('the AI Coach subscription does not give the plan', async () => {
    expect((await buy(TOKEN, U, 'mm_coach_unlimited_monthly')).status).toBe(400);
    expect(play.getSubscriptionPurchase).not.toHaveBeenCalled();
  });
  it('a made-up token is refused; Google being down is a retryable 503', async () => {
    play.getSubscriptionPurchase.mockRejectedValueOnce({ response: { status: 400 } });
    expect((await buy()).status).toBe(400);
    play.getSubscriptionPurchase.mockRejectedValueOnce(new Error('timeout'));
    const r = await buy();
    expect([r.status, r.json.error.code]).toEqual([503, 'BOT_PLAN_NOT_CONFIRMED']);
  });

  it('events: only known steps, only while switched on, never the server-only ones', async () => {
    const send = (name: string, step: string, props?: unknown) => call('POST', '/events', { name, step, props });
    expect((await send('bot_plan_step', 'offer_shown')).status).toBe(204);
    expect(db.rows('activation_events')).toHaveLength(0);
    process.env.BOT_PLAN_ENABLED = 'true';
    process.env.NEXT_MEETING_PROMPT_ENABLED = 'true';
    expect((await send('bot_plan_step', 'bought')).status).toBe(400);
    expect((await send('bot_plan_step', 'limit_refused')).status).toBe(400);
    expect((await send('constructor', 'name')).status).toBe(400);
    await send('bot_plan_step', 'offer_shown', { source: 'refused', title: 'free text is dropped', step: 'bought' });
    await send('next_meeting_step', 'accepted', { variant: 'record' });
    expect(events()).toEqual(['offer_shown']);
    expect(events('next_meeting_step')).toEqual(['accepted']);
    const row = db.rows('activation_events')[0]!;
    expect(row.props).toEqual({ step: 'offer_shown', source: 'refused' });
    expect(row.user_id).toBe(U);
  });
  it('a refused bot join is counted by the server while the plan is on', async () => {
    used(120);
    await expect(cap.enforceBotMonthlyCap(U)).rejects.toBeTruthy();
    expect(events()).toEqual([]);
    process.env.BOT_PLAN_ENABLED = 'true';
    await expect(cap.enforceBotMonthlyCap(U)).rejects.toBeTruthy();
    await vi.waitFor(() => expect(events()).toEqual(['limit_refused']));
  });
});
