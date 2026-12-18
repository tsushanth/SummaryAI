import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { FakeDb } from './helpers-fakeDb.js';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

const h = vi.hoisted(() => ({
  db: null as any,
  cap: { tier: 'free', usedMinutes: 110, reason: 'under_cap' } as any,
  test: false,
}));
vi.mock('../src/lib/supabase.js', () => ({ get supabaseAdmin() { return h.db; } }));
vi.mock('../src/lib/failureReporter.js', () => ({ reportBackendError: vi.fn() }));
vi.mock('../src/lib/alerts.js', () => ({ reportAlert: vi.fn(), reportProviderHttpFailure: vi.fn() }));
vi.mock('../src/services/botUsageCap.js', () => ({ checkBotMonthlyCap: vi.fn(async () => h.cap) }));
vi.mock('../src/services/testTraffic.js', () => ({ isTestAccount: vi.fn(async () => h.test) }));
vi.mock('../src/middleware/auth.js', () => ({
  authenticate: (req: any, res: any, next: any) => {
    const id = req.headers['x-user'];
    if (!id) return res.status(401).json({ error: { code: 'UNAUTHORIZED' } });
    req.user = { id }; next();
  },
}));

const w = await import('../src/services/winbackOffer.js');
const { default: router } = await import('../src/routes/offers.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const DAY = 86_400_000;
const NOW = new Date();
const at = (ms: number) => new Date(ms).toISOString();

/** Ids whose arm is known, found by the same hash the service uses. */
function idIn(arm: 'offer' | 'holdout', from = 0): string {
  for (let i = from; i < 10_000; i++) {
    const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    if (w.holdoutArm(id) === arm) return id;
  }
  throw new Error('none');
}
const OFFER_USER = idIn('offer');
const HOLDOUT_USER = idIn('holdout');

const good = (over: Partial<import('../src/services/winbackOffer.js').WinbackSignals> = {}) => ({
  tier: 'free' as const, botMinutes: 110, recordingDays: 3, failedRecordings: 1, everPaid: false, accountAgeDays: 30, testAccount: false, ...over,
});

let db: FakeDb;
function seedUsage(userId: string, { days = 3, fails = 0, created = NOW.getTime() - 40 * DAY, status = 'free' } = {}) {
  db.seed('profiles', { id: userId, subscription_status: status, subscribed_at: null, stripe_subscription_id: null, created_at: at(created) });
  for (let d = 0; d < days; d++) db.seed('recordings', { user_id: userId, created_at: at(NOW.getTime() - (d + 1) * DAY), status: 'completed', error_code: null });
  for (let f = 0; f < fails; f++) db.seed('recordings', { user_id: userId, created_at: at(NOW.getTime() - 2 * DAY), status: 'failed', error_code: 'x' });
}

beforeEach(() => {
  db = new FakeDb();
  db.unique.push(['offer_grants', 'user_id', 'offer_tag']);
  h.db = db;
  h.cap = { tier: 'free', usedMinutes: 110, reason: 'under_cap' };
  h.test = false;
  delete process.env.WINBACK_OFFER;
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); delete process.env.WINBACK_OFFER; });

describe('the offer and its tag', () => {
  it('tag and offer id fit Play limits (tag at most 20 characters)', () => {
    expect(w.WINBACK_TAG).toBe('winback14');
    expect(w.WINBACK_TAG.length).toBeLessThanOrEqual(20);
    expect(w.WINBACK_OFFER_ID).toMatch(/^[a-z0-9][a-z0-9-]{0,62}$/);
  });
});

describe('holdout', () => {
  it('is deterministic and close to 25%', () => {
    let held = 0;
    for (let i = 0; i < 4000; i++) {
      const id = `user-${i}`;
      expect(w.holdoutArm(id)).toBe(w.holdoutArm(id));
      if (w.holdoutArm(id) === 'holdout') held++;
    }
    expect(held / 4000).toBeGreaterThan(0.22);
    expect(held / 4000).toBeLessThan(0.28);
  });
});

describe('decide (tag rule)', () => {
  const d = (s: any, grant: any = null, shows = 0, enabled = true) => w.decide(OFFER_USER, s, grant, shows, NOW, enabled);
  it('3 recording days, 96+ bot minutes, at most 1 failure: eligible', () => {
    expect(d(good({ botMinutes: 96 }))).toMatchObject({ eligible: true, tagged: true, reason: 'eligible', arm: 'offer' });
  });
  it.each([
    ['not_frequent', { recordingDays: 2 }],
    ['not_deep', { botMinutes: 95 }],
    ['errors', { failedRecordings: 2 }],
    ['paid', { everPaid: true }],
    ['paid', { tier: 'plan' }],
    ['internal', { testAccount: true }],
    ['account_too_new', { accountAgeDays: 6 }],
    ['unknown_usage', { botMinutes: null }],
  ])('%s', (reason, over) => {
    expect(d(good(over as any))).toMatchObject({ eligible: false, reason });
  });
  it('switched off', () => expect(d(good(), null, 0, false)).toMatchObject({ eligible: false, reason: 'off' }));
  it('holdout is tagged but never eligible', () => {
    expect(w.decide(HOLDOUT_USER, good(), null, 0, NOW)).toMatchObject({ eligible: false, tagged: true, reason: 'holdout', arm: 'holdout' });
  });
  it('once per account: taken, or first shown over 30 days ago', () => {
    expect(d(good(), { arm: 'offer', accepted_at: at(NOW.getTime()), first_shown_at: null, purchase_offer_id: null, force_eligible: false })).toMatchObject({ reason: 'offer_used' });
    expect(d(good(), { arm: 'offer', accepted_at: null, first_shown_at: at(NOW.getTime() - 31 * DAY), purchase_offer_id: null, force_eligible: false })).toMatchObject({ reason: 'already_offered' });
    expect(d(good(), { arm: 'offer', accepted_at: null, first_shown_at: at(NOW.getTime() - 5 * DAY), purchase_offer_id: null, force_eligible: false })).toMatchObject({ eligible: true });
  });
  it('daily cap of 10 new accounts; one already shown still sees it', () => {
    expect(d(good(), null, 10)).toMatchObject({ eligible: false, reason: 'daily_cap' });
    expect(d(good(), { arm: 'offer', accepted_at: null, first_shown_at: at(NOW.getTime() - DAY), purchase_offer_id: null, force_eligible: false }, 10)).toMatchObject({ eligible: true });
  });
  it('force_eligible skips the score and the holdout, never the paid rule', () => {
    const forced = { arm: 'holdout', accepted_at: null, first_shown_at: null, purchase_offer_id: null, force_eligible: true };
    expect(d(good({ recordingDays: 0, botMinutes: 0, testAccount: true }), forced)).toMatchObject({ eligible: true, arm: 'offer' });
    expect(d(good({ everPaid: true }), forced)).toMatchObject({ eligible: false, reason: 'paid' });
  });
});

describe('GET /api/offers/winback and events', () => {
  let server: Server; let base: string;
  beforeAll(async () => {
    const app = express(); app.use(express.json()); app.use('/api/offers', router); app.use(errorHandler);
    await new Promise<void>((r) => { server = app.listen(0, () => r()); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/offers`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  const get = (user: string) => fetch(`${base}/winback`, { headers: { 'x-user': user } }).then((r) => r.json());
  const post = (user: string, body: unknown) => fetch(`${base}/winback/events`, { method: 'POST', headers: { 'x-user': user, 'content-type': 'application/json' }, body: JSON.stringify(body) });

  it('needs a signed-in account', async () => {
    expect((await fetch(`${base}/winback`)).status).toBe(401);
  });

  it('a tagged account in the offer arm: eligible, one grant row, events update it', async () => {
    seedUsage(OFFER_USER);
    expect(await get(OFFER_USER)).toEqual({ success: true, eligible: true, offerTag: 'winback14', arm: 'offer', reason: 'eligible' });
    expect(db.rows('offer_grants')).toHaveLength(1);
    expect(await get(OFFER_USER)).toMatchObject({ eligible: true });
    expect(db.rows('offer_grants')).toHaveLength(1);
    expect((await post(OFFER_USER, { event: 'offer_shown' })).status).toBe(204);
    expect((await post(OFFER_USER, { event: 'offer_accepted' })).status).toBe(204);
    const g = db.rows('offer_grants')[0];
    expect(g.first_shown_at).toBeTruthy();
    expect(g.shown_count).toBe(1);
    expect(g.accepted_at).toBeTruthy();
    expect(db.rows('offer_events').map((e) => e.event)).toEqual(['offer_shown', 'offer_accepted']);
    // Taken: not offered again.
    expect(await get(OFFER_USER)).toMatchObject({ eligible: false, reason: 'offer_used' });
  });

  it('holdout: scored, recorded once, never eligible', async () => {
    seedUsage(HOLDOUT_USER);
    expect(await get(HOLDOUT_USER)).toMatchObject({ eligible: false, arm: 'holdout', reason: 'holdout' });
    await get(HOLDOUT_USER);
    expect(db.rows('offer_grants')).toMatchObject([{ user_id: HOLDOUT_USER, arm: 'holdout' }]);
    expect(db.rows('offer_events').filter((e) => e.event === 'holdout')).toHaveLength(1);
  });

  it('an untagged account leaves no row; its events are ignored', async () => {
    seedUsage(OFFER_USER, { days: 2 });
    expect(await get(OFFER_USER)).toMatchObject({ eligible: false, reason: 'not_frequent' });
    expect((await post(OFFER_USER, { event: 'offer_shown' })).status).toBe(204);
    expect(db.rows('offer_grants')).toHaveLength(0);
    expect(db.rows('offer_events')).toHaveLength(0);
  });

  it('two failed recordings, a paid profile, a bot plan purchase: not eligible', async () => {
    seedUsage(OFFER_USER, { fails: 2 });
    expect(await get(OFFER_USER)).toMatchObject({ eligible: false, reason: 'errors' });
    db = new FakeDb(); h.db = db;
    seedUsage(OFFER_USER, { status: 'active' });
    expect(await get(OFFER_USER)).toMatchObject({ eligible: false, reason: 'paid' });
    db = new FakeDb(); h.db = db;
    seedUsage(OFFER_USER);
    db.seed('bot_plan_purchases', { user_id: OFFER_USER });
    expect(await get(OFFER_USER)).toMatchObject({ eligible: false, reason: 'paid' });
  });

  it('WINBACK_OFFER=off, or the tables missing: nobody is eligible', async () => {
    seedUsage(OFFER_USER);
    process.env.WINBACK_OFFER = 'off';
    expect(await get(OFFER_USER)).toMatchObject({ eligible: false, reason: 'off' });
    delete process.env.WINBACK_OFFER;
    db.missingTables.add('offer_grants');
    expect(await get(OFFER_USER)).toMatchObject({ eligible: false, reason: 'off' });
  });

  it('a forced test account is eligible', async () => {
    h.test = true;
    seedUsage(HOLDOUT_USER, { days: 0 });
    db.seed('offer_grants', { user_id: HOLDOUT_USER, offer_tag: 'winback14', arm: 'holdout', first_shown_at: null, accepted_at: null, purchase_offer_id: null, force_eligible: true });
    expect(await get(HOLDOUT_USER)).toMatchObject({ eligible: true, arm: 'offer' });
  });

  it('unknown events are refused', async () => {
    expect((await post(OFFER_USER, { event: 'grant_me_pro' })).status).toBe(400);
  });
});

describe('Google Play says the offer was used', () => {
  it('marks the grant, or records an unscored use so it is never offered again', async () => {
    seedUsage(OFFER_USER);
    db.seed('offer_grants', { user_id: OFFER_USER, offer_tag: 'winback14', arm: 'offer', first_shown_at: at(NOW.getTime()), accepted_at: null, purchase_offer_id: null, force_eligible: false });
    await w.recordOfferStarted(OFFER_USER, 'monthly', 'winback14');
    expect(db.rows('offer_grants')[0]).toMatchObject({ purchase_offer_id: 'winback14' });
    await w.recordOfferStarted(HOLDOUT_USER, 'monthly', 'winback14');
    expect(db.rows('offer_grants').find((g) => g.user_id === HOLDOUT_USER)).toMatchObject({ purchase_offer_id: 'winback14' });
    expect(db.rows('offer_events').filter((e) => e.event === 'offer_started')).toHaveLength(2);
    await w.recordOfferStarted(OFFER_USER, 'monthly', 'free-trial-3d');
    expect(db.rows('offer_events').filter((e) => e.event === 'offer_started')).toHaveLength(2);
  });
});

describe('D6: the MM2024PROMO email path is gone', () => {
  const root = join(__dirname, '..');
  it('no sender script, cron installer or redeem link is left', () => {
    expect(existsSync(join(root, 'scripts/send-promo.ts'))).toBe(false);
    expect(existsSync(join(root, 'scripts/setup-cron.sh'))).toBe(false);
    const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.name === 'node_modules' || e.name === 'dist' ? [] : e.isDirectory() ? walk(join(dir, e.name)) : [join(dir, e.name)]);
    const hits = [...walk(join(root, 'src')), ...walk(join(root, 'scripts'))]
      .filter((f) => /redeem\?code=|MM2024PROMO/i.test(readFileSync(f, 'utf8')));
    expect(hits).toEqual([]);
  });
});
