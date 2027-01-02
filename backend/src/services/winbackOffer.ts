/**
 * Win-back offer: Google Play's developer-determined offer "winback14" (14 days free on the bot plan, then the normal
 * monthly price, card required, renews unless cancelled). Google Play shows that offer to nobody by itself; the app asks
 * GET /api/offers/winback and offers it only when this answers eligible: true. Scored here, on request: no job.
 *
 * Tag rule (owner decisions D1-D8, 2026-12-18, MeetingMind):
 *   frequency   recordings on 3 or more distinct UTC days in the last 28 days
 *   depth       96 or more meeting-bot minutes this UTC month (80% of the 120 free minutes)
 *   experience  at most 1 failed recording in the last 28 days
 * Never offered to: anyone who pays or ever paid (profile subscription, Stripe, a bot plan purchase), our own and automated
 * accounts, accounts younger than 7 days, anyone who already took the offer, or anyone first shown it more than 30 days ago
 * (once per account). At most 10 accounts are shown it for the first time per UTC day.
 * Holdout (D7): 25% of tagged accounts, chosen by a hash of the account id, get a grant row with arm 'holdout' and an
 * offer_events 'holdout' row, but eligible: false, so the natural purchase rate can be compared later.
 * Usage and errors only (D8): no rating or check-in answer is read.
 *
 * Switch: WINBACK_OFFER=off turns it off for everyone (default on). Without the tables (migration 051) nobody is eligible.
 */
import { createHash } from 'node:crypto';
import { supabaseAdmin } from '../lib/supabase.js';
import { checkBotMonthlyCap, type BotTier } from './botUsageCap.js';
import { isTestAccount } from './testTraffic.js';

export const WINBACK_TAG = 'winback14';
/** The Play offer id on each base plan (same as the tag). */
export const WINBACK_OFFER_ID = 'winback14';
export const HOLDOUT_PERCENT = 25;
export const MIN_RECORDING_DAYS = 3;
export const MIN_BOT_MINUTES = 96;
export const MAX_FAILED_RECORDINGS = 1;
export const MIN_ACCOUNT_AGE_DAYS = 7;
export const SHOW_WINDOW_DAYS = 30;
export const DAILY_NEW_OFFER_CAP = 10;
const DAY_MS = 86_400_000;
const WINDOW_DAYS = 28;

export type Arm = 'offer' | 'holdout';
export const CLIENT_EVENTS = ['offer_shown', 'offer_clicked', 'offer_accepted', 'offer_dismissed', 'purchase_failed'] as const;
export type ClientEvent = (typeof CLIENT_EVENTS)[number];

export function winbackEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return !['off', 'false', '0', 'no'].includes(String(env.WINBACK_OFFER ?? '').trim().toLowerCase());
}

/** Deterministic: the same account is always in the same arm. */
export function holdoutArm(userId: string): Arm {
  const n = parseInt(createHash('sha256').update(`${userId}:${WINBACK_TAG}`).digest('hex').slice(0, 8), 16);
  return n % 100 < HOLDOUT_PERCENT ? 'holdout' : 'offer';
}

export interface WinbackSignals {
  tier: BotTier | null;
  botMinutes: number | null;
  recordingDays: number;
  failedRecordings: number;
  everPaid: boolean;
  accountAgeDays: number | null;
  testAccount: boolean;
}

export interface Grant {
  arm: Arm;
  first_shown_at: string | null;
  accepted_at: string | null;
  purchase_offer_id: string | null;
  force_eligible: boolean;
}

export type Reason =
  | 'eligible' | 'off' | 'paid' | 'internal' | 'offer_used' | 'already_offered' | 'unknown_usage'
  | 'account_too_new' | 'not_frequent' | 'not_deep' | 'errors' | 'holdout' | 'daily_cap';

export interface Decision {
  eligible: boolean;
  /** Passed the tag rule (or forced): a grant row is kept for it. */
  tagged: boolean;
  arm: Arm;
  reason: Reason;
}

/** Pure decision. `newShowsToday` = accounts in the offer arm first shown the offer today. */
export function decide(userId: string, s: WinbackSignals, grant: Grant | null, newShowsToday: number, now: Date, enabled = true): Decision {
  const arm: Arm = grant?.arm ?? holdoutArm(userId);
  const no = (reason: Reason, tagged = false): Decision => ({ eligible: false, tagged, arm, reason });
  if (!enabled) return no('off');
  if (s.everPaid || (s.tier !== null && s.tier !== 'free')) return no('paid');
  if (grant?.accepted_at || grant?.purchase_offer_id) return no('offer_used', true);
  if (grant?.first_shown_at && now.getTime() - Date.parse(grant.first_shown_at) > SHOW_WINDOW_DAYS * DAY_MS) return no('already_offered', true);
  // A test account forced by hand skips the score (and the holdout), never the paid rule above.
  if (grant?.force_eligible) return { eligible: true, tagged: true, arm: 'offer', reason: 'eligible' };
  if (s.testAccount) return no('internal');
  if (s.botMinutes === null || s.tier === null) return no('unknown_usage');
  if (s.accountAgeDays === null || s.accountAgeDays < MIN_ACCOUNT_AGE_DAYS) return no('account_too_new');
  if (s.recordingDays < MIN_RECORDING_DAYS) return no('not_frequent');
  if (s.botMinutes < MIN_BOT_MINUTES) return no('not_deep');
  if (s.failedRecordings > MAX_FAILED_RECORDINGS) return no('errors');
  if (arm === 'holdout') return no('holdout', true);
  if (!grant?.first_shown_at && newShowsToday >= DAILY_NEW_OFFER_CAP) return no('daily_cap', true);
  return { eligible: true, tagged: true, arm, reason: 'eligible' };
}

function tableMissing(e: { code?: string } | null | undefined): boolean {
  return !!e && (e.code === '42P01' || e.code === 'PGRST205');
}

const utcDay = (iso: string): string => iso.slice(0, 10);

export async function loadSignals(userId: string, now: Date = new Date()): Promise<WinbackSignals> {
  const since = new Date(now.getTime() - WINDOW_DAYS * DAY_MS).toISOString();
  const [cap, recs, profile, plan, test] = await Promise.all([
    checkBotMonthlyCap(userId, now),
    supabaseAdmin.from('recordings').select('created_at, status, error_code').eq('user_id', userId).gte('created_at', since).limit(2000),
    supabaseAdmin.from('profiles').select('subscription_status, subscribed_at, stripe_subscription_id, created_at').eq('id', userId).maybeSingle(),
    supabaseAdmin.from('bot_plan_purchases').select('user_id').eq('user_id', userId).maybeSingle(),
    isTestAccount(userId),
  ]);
  if (recs.error) throw new Error(`recordings lookup failed: ${recs.error.code ?? 'unknown'}`);
  if (profile.error) throw new Error(`profiles lookup failed: ${profile.error.code ?? 'unknown'}`);
  if (plan.error && !tableMissing(plan.error)) throw new Error(`bot_plan_purchases lookup failed: ${plan.error.code ?? 'unknown'}`);
  const rows = (recs.data ?? []) as Array<{ created_at: string; status?: string | null; error_code?: string | null }>;
  const p = profile.data as { subscription_status?: string | null; subscribed_at?: string | null; stripe_subscription_id?: string | null; created_at?: string | null } | null;
  const status = (p?.subscription_status ?? 'free').toLowerCase();
  const everPaid = (status !== 'free' && status !== '') || !!p?.subscribed_at || !!p?.stripe_subscription_id || !!plan.data;
  const created = p?.created_at ? Date.parse(p.created_at) : NaN;
  return {
    tier: cap.reason === 'lookup_failed' ? null : cap.tier,
    botMinutes: cap.reason === 'lookup_failed' ? null : cap.usedMinutes,
    recordingDays: new Set(rows.map((r) => utcDay(r.created_at))).size,
    failedRecordings: rows.filter((r) => r.status === 'failed' || !!r.error_code).length,
    everPaid,
    accountAgeDays: Number.isFinite(created) ? (now.getTime() - created) / DAY_MS : null,
    testAccount: test,
  };
}

async function readGrant(userId: string): Promise<Grant | null | 'missing'> {
  const { data, error } = await supabaseAdmin
    .from('offer_grants')
    .select('arm, first_shown_at, accepted_at, purchase_offer_id, force_eligible')
    .eq('user_id', userId)
    .eq('offer_tag', WINBACK_TAG)
    .maybeSingle();
  if (tableMissing(error)) return 'missing';
  if (error) throw new Error(`offer_grants lookup failed: ${error.code ?? 'unknown'}`);
  return data as Grant | null;
}

async function newShowsToday(now: Date): Promise<number> {
  const start = `${utcDay(now.toISOString())}T00:00:00.000Z`;
  const { data, error } = await supabaseAdmin
    .from('offer_grants')
    .select('user_id')
    .eq('offer_tag', WINBACK_TAG)
    .eq('arm', 'offer')
    .gte('first_shown_at', start)
    .limit(1000);
  if (error) throw new Error(`offer_grants count failed: ${error.code ?? 'unknown'}`);
  return (data ?? []).length;
}

async function logEvent(userId: string, arm: Arm, event: string, metadata: Record<string, unknown> = {}): Promise<void> {
  const { error } = await supabaseAdmin.from('offer_events').insert({ user_id: userId, offer_tag: WINBACK_TAG, arm, event, metadata });
  if (error) console.error('[Winback] could not store an event:', error.code);
}

export interface WinbackAnswer { eligible: boolean; offerTag: string; arm: Arm; reason: Reason }

/** Scores the account now, keeps the grant row of a tagged account, and logs the holdout once. Never throws. */
export async function winbackEligibility(userId: string, now: Date = new Date()): Promise<WinbackAnswer> {
  const fallback = (reason: Reason): WinbackAnswer => ({ eligible: false, offerTag: WINBACK_TAG, arm: holdoutArm(userId), reason });
  if (!winbackEnabled()) return fallback('off');
  try {
    const grant = await readGrant(userId);
    if (grant === 'missing') return fallback('off');
    const signals = await loadSignals(userId, now);
    const d = decide(userId, signals, grant, grant?.first_shown_at ? 0 : await newShowsToday(now), now);
    if (d.tagged && !grant) {
      const { error } = await supabaseAdmin.from('offer_grants').insert({
        user_id: userId, offer_tag: WINBACK_TAG, arm: d.arm, first_scored_at: now.toISOString(),
      });
      // 23505: a second request stored it first; it logged the holdout too.
      if (!error && d.arm === 'holdout') {
        await logEvent(userId, 'holdout', 'holdout', { recording_days: signals.recordingDays, bot_minutes: Math.round(signals.botMinutes ?? 0) });
      } else if (error && error.code !== '23505') {
        console.error('[Winback] could not store a grant:', error.code);
        return fallback('unknown_usage');
      }
    }
    return { eligible: d.eligible, offerTag: WINBACK_TAG, arm: d.arm, reason: d.reason };
  } catch (e) {
    console.error('[Winback] eligibility check failed:', (e as Error).message);
    return fallback('unknown_usage');
  }
}

/**
 * A step the app reports. Only for an account with a grant row (scored as tagged): anything else is ignored.
 * Returns false when ignored.
 */
export async function recordClientEvent(userId: string, event: ClientEvent, metadata: Record<string, unknown> = {}, now: Date = new Date()): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('offer_grants')
    .select('arm, first_shown_at, shown_count')
    .eq('user_id', userId)
    .eq('offer_tag', WINBACK_TAG)
    .maybeSingle();
  if (error || !data) return false;
  const g = data as { arm: Arm; first_shown_at: string | null; shown_count: number | null };
  const at = now.toISOString();
  const patch: Record<string, unknown> = { updated_at: at };
  if (event === 'offer_shown') {
    patch.last_shown_at = at;
    patch.shown_count = (g.shown_count ?? 0) + 1;
    if (!g.first_shown_at) patch.first_shown_at = at;
  }
  if (event === 'offer_accepted') patch.accepted_at = at;
  await supabaseAdmin.from('offer_grants').update(patch).eq('user_id', userId).eq('offer_tag', WINBACK_TAG);
  await logEvent(userId, g.arm, event, metadata);
  return true;
}

/** Google Play's answer showed a purchase made with the win-back offer: the offer is used, whatever the app said. */
export async function recordOfferStarted(userId: string, productId: string, offerId: string, now: Date = new Date()): Promise<void> {
  if (offerId !== WINBACK_OFFER_ID) return;
  try {
    const arm = ((await readGrant(userId)) as Grant | null)?.arm ?? holdoutArm(userId);
    const at = now.toISOString();
    const { data } = await supabaseAdmin.from('offer_grants').select('user_id').eq('user_id', userId).eq('offer_tag', WINBACK_TAG).maybeSingle();
    if (data) {
      await supabaseAdmin.from('offer_grants').update({ accepted_at: at, purchase_offer_id: offerId, updated_at: at }).eq('user_id', userId).eq('offer_tag', WINBACK_TAG);
    } else {
      // Bought with the offer without being scored (an old app version picked it): recorded so it is counted, never re-offered.
      await supabaseAdmin.from('offer_grants').insert({ user_id: userId, offer_tag: WINBACK_TAG, arm, accepted_at: at, purchase_offer_id: offerId });
    }
    await logEvent(userId, arm, 'offer_started', { product: productId, scored: !!data });
  } catch (e) {
    console.error('[Winback] could not record a started offer:', (e as Error).message);
  }
}
