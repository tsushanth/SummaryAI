/**
 * Monthly meeting-bot allowance.
 *
 * Bot time is a metered resource, so a user may only have the bot in meetings for BOT_FREE_MONTHLY_CAP_MINUTES per calendar month
 * (UTC). The check runs ONLY when a bot is about to join (see the RecallService.createBot call sites in routes/meetings.ts). A
 * meeting the bot joins runs to its end (owner, 2026-12-28: no dropping off mid-meeting): the session limit is the same fixed
 * ceiling for everyone (BOT_MAX_SESSION_MINUTES, default 240 = 4 h), never what is left of the allowance. Time past the
 * allowance still counts, so the next meeting is refused. Exempt accounts (lib/botCapExempt.ts) have no ceiling.
 *
 * What counts as used: bot_runs rows of the user whose bot actually JOINED the call (joined_at set) during the current UTC month.
 * Minutes are joined_at -> left_at (the time in the call). bot_runs.duration_seconds is NOT used when both timestamps exist: for
 * bot recordings it is estimated from the downloaded file size and can be far off. Fallbacks, in order:
 *   - joined, still in the call (no left_at, status in_call/recording): elapsed time so far, but only while younger than the session
 *     ceiling; an older row with no left_at is a stale row (lost webhook) and is not charged to the user.
 *   - joined, no left_at, not in the call any more: duration_seconds if present, else 0.
 * A run closed because its recording is gone (status cancelled, error_code recording_deleted or recording_gone) counts the same: the
 * bot was in the call. Exception: deleting the recording stamps left_at on a run that never reported its end, which can be days
 * after the call; such a run is a lost webhook like the one above, not time in a call.
 * Deleting a meeting deletes its runs; the start and end of their time in the call stay in bot_usage_kept (keepBotUsage) and count too.
 * A run is attributed to the month it joined in (a call that spans midnight on the 1st is not split). Runs that never joined
 * (waiting room timeout, failed to start) count as zero. Everything else comes from existing columns.
 *
 * Who gets what (see accountTier):
 *   unlimited  ids in BOT_CAP_EXEMPT_USER_IDS or confirmed emails in BOT_CAP_EXEMPT_EMAILS (lib/botCapExempt.ts), and paid profiles (subscription_status active/trialing, not expired) from before the
 *              plan had a limit. While the plan is not offered, every paid profile, as before.
 *   plan       a Google Play purchase this server verified (services/botPlan.ts), or a paid profile since PLAN_LIMIT_FROM:
 *              BOT_PLAN_MONTHLY_CAP_MINUTES (480) per month, the free minutes included.
 *   free       everybody else: BOT_FREE_MONTHLY_CAP_MINUTES (120).
 * The client-supplied "I am subscribed" header is deliberately NOT trusted here: it is trivially spoofable and would defeat the cap.
 *
 * Failure policy: FAIL OPEN. If the usage lookup throws or returns an error, the bot is allowed and the failure is logged loudly
 * (and raised as an alert); a database problem on our side must not stop users from recording a meeting that is already in progress.
 * Bad configuration fails SAFE: a missing, zero, negative or non-numeric cap falls back to the default, never to "unlimited".
 */

import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { reportAlert } from '../lib/alerts.js';
import { isBotCapExemptAccount } from '../lib/botCapExempt.js';
import { AppError } from '../middleware/errorHandler.js';
import { hasBotPlanOffer } from '../config/featureFlags.js';
import { hasVerifiedPlan } from './botPlan.js';
import { trackBotStep } from './botEvents.js';
import { RECORDING_DELETED_CODE } from './recallMediaDeletion.js';

export const BOT_CAP_ERROR_CODE = 'BOT_MONTHLY_CAP_REACHED';
export const DEFAULT_BOT_MONTHLY_CAP_MINUTES = 120;
/** Bot minutes a month on the paid plan (8 hours). */
export const DEFAULT_BOT_PLAN_CAP_MINUTES = 480;
/** Paid profiles that subscribed before this were sold a plan without a limit and keep it. */
export const PLAN_LIMIT_FROM = '2026-12-15T00:00:00Z';
/** Longest single bot session, in minutes, unless BOT_MAX_SESSION_MINUTES says otherwise. */
export const DEFAULT_BOT_MAX_SESSION_MINUTES = 240;
/** PostgREST returns at most this many rows per request. Hitting it is treated as "cap reached". */
export const USAGE_ROW_LIMIT = 1000;

/** Accepts a positive whole number only. Anything else (unset, '', 0, -5, 'abc', '12.5', '1e3') returns the default. */
export function parsePositiveMinutes(raw: string | undefined, fallback: number): number {
  const v = (raw ?? '').trim();
  if (!/^\d{1,7}$/.test(v)) return fallback;
  const n = Number(v);
  return n >= 1 ? n : fallback;
}

export function botMonthlyCapMinutes(): number {
  return parsePositiveMinutes(config.BOT_FREE_MONTHLY_CAP_MINUTES, DEFAULT_BOT_MONTHLY_CAP_MINUTES);
}

export function botPlanCapMinutes(): number {
  return parsePositiveMinutes(config.BOT_PLAN_MONTHLY_CAP_MINUTES, DEFAULT_BOT_PLAN_CAP_MINUTES);
}

export function botMaxSessionMinutes(): number {
  return parsePositiveMinutes(config.BOT_MAX_SESSION_MINUTES, DEFAULT_BOT_MAX_SESSION_MINUTES);
}

export { isBotCapExempt, isBotCapExemptAccount } from '../lib/botCapExempt.js';

/** [start of this UTC month, start of next UTC month). The second value is also the date the allowance resets. */
export function utcMonthWindow(now: Date): { start: Date; next: Date } {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    next: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)),
  };
}

export interface BotRunUsageRow {
  status?: string | null;
  joined_at?: string | null;
  left_at?: string | null;
  duration_seconds?: number | null;
  error_code?: string | null;
}

const IN_CALL_STATUSES = ['in_call', 'recording'];
/** A bot told to leave at the ceiling takes a moment to report it. */
const LEAVE_SLACK_SECONDS = 10 * 60;

/**
 * Seconds of bot time one run is charged for. See the file header for the rules. This is the single usage computation: the
 * live-stt spend/hours guardrails (lib/liveSttAdmission.ts) call it too.
 * `staleCharge` decides what an in-call run older than the ceiling (a lost webhook) costs: 'none' (default, used for the user's
 * allowance: never bill a user for our missing webhook) or 'ceiling' (spend estimates: assume the worst, charge the ceiling).
 */
export function runSeconds(
  row: BotRunUsageRow,
  now: Date,
  ceilingMinutes: number,
  staleCharge: 'none' | 'ceiling' = 'none'
): number {
  if (!row.joined_at) return 0;
  const joined = Date.parse(row.joined_at);
  if (!Number.isFinite(joined)) return 0;
  const fallback = row.duration_seconds && row.duration_seconds > 0 ? row.duration_seconds : 0;
  if (row.left_at) {
    const left = Date.parse(row.left_at);
    if (Number.isFinite(left) && left >= joined) {
      const seconds = (left - joined) / 1000;
      if (row.error_code === RECORDING_DELETED_CODE && seconds > ceilingMinutes * 60 + LEAVE_SLACK_SECONDS) {
        return staleCharge === 'ceiling' ? ceilingMinutes * 60 : 0;
      }
      return seconds;
    }
    return fallback;
  }
  if (row.status && IN_CALL_STATUSES.includes(row.status)) {
    const elapsed = (now.getTime() - joined) / 1000;
    if (elapsed >= 0 && elapsed <= ceilingMinutes * 60) return elapsed;
    if (elapsed > ceilingMinutes * 60 && staleCharge === 'ceiling') return ceilingMinutes * 60;
  }
  return fallback;
}

export type BotTier = 'free' | 'plan' | 'unlimited';

export interface BotCapDecision {
  allowed: boolean;
  /** 'free' also when the lookup failed. */
  tier: BotTier;
  reason: 'under_cap' | 'cap_reached' | 'exempt_allowlist' | 'paid' | 'lookup_failed';
  capMinutes: number;
  usedMinutes: number | null;
  remainingMinutes: number | null;
  /** ISO timestamp (start of next UTC month) when the allowance resets. */
  resetsAt: string;
  /** Longest this session may run, in seconds: the fixed ceiling. Undefined = no limit to send (exempt, refused, or BOT_SESSION_LIMIT=off). */
  maxSessionSeconds?: number;
}

/** What the profile says about a subscription (written by the Stripe webhook and the old store webhook), or null when not paid. */
async function paidProfile(userId: string, now: Date): Promise<{ subscribedAt: string | null } | null> {
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('subscription_status, subscription_expires_at, subscribed_at')
    .eq('id', userId)
    .maybeSingle();
  if (error) throw new Error(`profiles lookup failed: ${error.message ?? error.code ?? 'unknown'}`);
  const p = data as { subscription_status?: string | null; subscription_expires_at?: string | null; subscribed_at?: string | null } | null;
  if (p?.subscription_status !== 'active' && p?.subscription_status !== 'trialing') return null;
  if (p.subscription_expires_at && Date.parse(p.subscription_expires_at) < now.getTime()) return null;
  return { subscribedAt: p.subscribed_at ?? null };
}

async function accountTier(userId: string, now: Date): Promise<BotTier> {
  const paid = await paidProfile(userId, now);
  if (paid) {
    const limited = hasBotPlanOffer(userId) && !!paid.subscribedAt && Date.parse(paid.subscribedAt) >= Date.parse(PLAN_LIMIT_FROM);
    return limited ? 'plan' : 'unlimited';
  }
  return (await hasVerifiedPlan(userId, now)) ? 'plan' : 'free';
}

async function usedSecondsThisMonth(userId: string, now: Date, ceilingMinutes: number): Promise<{ seconds: number; truncated: boolean }> {
  const { start, next } = utcMonthWindow(now);
  const { data, error } = await supabaseAdmin
    .from('bot_runs')
    .select('id, status, joined_at, left_at, duration_seconds, error_code')
    .eq('user_id', userId)
    .gte('joined_at', start.toISOString())
    .lt('joined_at', next.toISOString())
    .limit(USAGE_ROW_LIMIT);
  if (error) throw new Error(`bot_runs lookup failed: ${error.message ?? error.code ?? 'unknown'}`);
  const rows = (data ?? []) as Array<BotRunUsageRow & { id: string }>;
  const { data: keptData, error: keptError } = await supabaseAdmin
    .from('bot_usage_kept')
    .select('run_id, joined_at, left_at')
    .eq('user_id', userId)
    .gte('joined_at', start.toISOString())
    .lt('joined_at', next.toISOString())
    .limit(USAGE_ROW_LIMIT);
  if (keptError) {
    // Counting what is known beats the fail-open answer (no limit at all).
    console.error(`[BotCap] kept usage lookup failed, counting existing runs only: ${keptError.code ?? 'unknown'}`);
    reportAlert('bot_cap', 'BOT_USAGE_KEPT_LOOKUP_FAILED', {}, 60 * 60_000);
  }
  // A run that is still there (its meeting could not be deleted) is counted once.
  const present = new Set(rows.map((r) => r.id));
  const kept = ((keptData ?? []) as Array<{ run_id: string; joined_at: string; left_at: string }>).filter((k) => !present.has(k.run_id));
  let seconds = 0;
  for (const r of [...rows, ...kept]) seconds += runSeconds(r, now, ceilingMinutes);
  return { seconds, truncated: rows.length >= USAGE_ROW_LIMIT };
}

/**
 * Call before deleting a meeting: its bot_runs go with it, and with them the minutes already used. Keeps the account and the
 * start and end of the time in the call, nothing about the meeting. Never throws: our count must not stop a person from deleting.
 */
export async function keepBotUsage(userId: string, meetingId: string, now: Date = new Date()): Promise<void> {
  try {
    const { data, error } = await supabaseAdmin
      .from('bot_runs')
      .select('id, status, joined_at, left_at, duration_seconds, error_code')
      .eq('meeting_id', meetingId)
      .eq('user_id', userId);
    if (error) throw new Error(error.code ?? 'lookup');
    const rows = ((data ?? []) as Array<BotRunUsageRow & { id: string }>)
      .map((r) => ({ r, seconds: runSeconds(r, now, botMaxSessionMinutes()) }))
      .filter(({ seconds }) => seconds > 0)
      .map(({ r, seconds }) => ({
        run_id: r.id, user_id: userId, joined_at: r.joined_at!, left_at: new Date(Date.parse(r.joined_at!) + seconds * 1000).toISOString(),
      }));
    if (rows.length === 0) return;
    const { error: saveError } = await supabaseAdmin.from('bot_usage_kept').upsert(rows, { onConflict: 'run_id', ignoreDuplicates: true });
    if (saveError) throw new Error(saveError.code ?? 'insert');
  } catch (e) {
    console.error('[BotCap] could not keep the bot time of a deleted meeting:', e instanceof Error ? e.message : 'unknown');
    reportAlert('bot_cap', 'BOT_USAGE_NOT_KEPT');
  }
}

/** Decide whether `userId` may start a bot now. Never throws: a lookup failure fails open (see the file header). */
export async function checkBotMonthlyCap(userId: string, now: Date = new Date()): Promise<BotCapDecision> {
  const ceilingMinutes = botMaxSessionMinutes();
  const resetsAt = utcMonthWindow(now).next.toISOString();
  const free = { tier: 'free' as BotTier, capMinutes: botMonthlyCapMinutes(), resetsAt };

  if (await isBotCapExemptAccount(userId)) {
    return { ...free, tier: 'unlimited', allowed: true, reason: 'exempt_allowlist', usedMinutes: null, remainingMinutes: null };
  }

  try {
    const tier = await accountTier(userId, now);
    const capMinutes = tier === 'plan' ? botPlanCapMinutes() : free.capMinutes;
    const base = { tier, capMinutes, resetsAt };
    const { seconds, truncated } = await usedSecondsThisMonth(userId, now, ceilingMinutes);
    const usedMinutes = truncated ? Math.max(capMinutes, Math.floor(seconds / 60)) : Math.floor(seconds / 60);
    const ceiling = sessionCeiling(ceilingMinutes);
    if (tier === 'unlimited') return { ...base, allowed: true, reason: 'paid', usedMinutes, remainingMinutes: null, ...ceiling };

    const remainingMinutes = Math.max(0, capMinutes - usedMinutes);
    if (usedMinutes >= capMinutes) return { ...base, allowed: false, reason: 'cap_reached', usedMinutes, remainingMinutes: 0 };
    // Under the allowance: the bot stays to the end of the meeting (up to the fixed ceiling), whatever is left.
    return { ...base, allowed: true, reason: 'under_cap', usedMinutes, remainingMinutes, ...ceiling };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`[BotCap] FAIL OPEN: usage lookup failed for user ${userId}, allowing the bot: ${message}`);
    reportAlert('bot_cap', 'BOT_CAP_LOOKUP_FAILED', { message }, 60 * 60_000);
    return { ...free, allowed: true, reason: 'lookup_failed', usedMinutes: null, remainingMinutes: null, ...sessionCeiling(ceilingMinutes) };
  }
}

/** The fixed per-session ceiling (a runaway-bot backstop, not the allowance). BOT_SESSION_LIMIT=off sends none. */
function sessionCeiling(ceilingMinutes: number): { maxSessionSeconds?: number } {
  if ((config.BOT_SESSION_LIMIT ?? '').trim().toLowerCase() === 'off') return {};
  return { maxSessionSeconds: ceilingMinutes * 60 };
}

export function botCapError(d: BotCapDecision): AppError {
  const resetDate = d.resetsAt.slice(0, 10);
  return new AppError(
    403,
    BOT_CAP_ERROR_CODE,
    `You have used ${d.tier === 'plan' ? `the ${d.capMinutes} meeting-bot minutes of your plan` : `your ${d.capMinutes} free meeting-bot minutes`} for this month. The bot is available again on ${resetDate} (UTC). Recording a meeting yourself still works.`,
    {
      cap_minutes: String(d.capMinutes),
      used_minutes: String(d.usedMinutes ?? d.capMinutes),
      remaining_minutes: '0',
      resets_at: d.resetsAt,
      ...(d.tier === 'plan' ? { tier: 'plan' } : {}),
    }
  );
}

/**
 * Call right before RecallService.createBot. Throws the BOT_MONTHLY_CAP_REACHED AppError when the user is over the cap; otherwise
 * returns the options to pass to createBot (a session time limit when one applies).
 */
export async function enforceBotMonthlyCap(userId: string, now: Date = new Date()): Promise<{ maxDurationSeconds?: number }> {
  const d = await checkBotMonthlyCap(userId, now);
  if (!d.allowed) {
    console.warn(`[BotCap] user ${userId} blocked: used ${d.usedMinutes}/${d.capMinutes} minutes, resets ${d.resetsAt}`);
    if (hasBotPlanOffer(userId)) void trackBotStep('bot_plan_step', 'limit_refused', userId, { tier: d.tier });
    throw botCapError(d);
  }
  return d.maxSessionSeconds ? { maxDurationSeconds: d.maxSessionSeconds } : {};
}
