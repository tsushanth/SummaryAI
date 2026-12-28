/**
 * Owner accounts: ids in BOT_CAP_EXEMPT_USER_IDS, or an account whose CONFIRMED email is in BOT_CAP_EXEMPT_EMAILS (so a person
 * can be exempt before they first sign up). Server-only: the lists live in Fly secrets, never in the app. They have no monthly bot allowance and no session ceiling
 * (services/botUsageCap.ts). Kept in lib/ so recallService can read it without an import cycle.
 */
import { config } from '../config/index.js';
import { parseSecretList } from './liveStt.js';
import { supabaseAdmin } from './supabase.js';

export function isBotCapExempt(userId: string | undefined | null): boolean {
  const id = (userId ?? '').trim().toLowerCase();
  return !!id && parseSecretList(config.BOT_CAP_EXEMPT_USER_IDS).some((a) => a.toLowerCase() === id);
}

const EMAIL_CACHE_MS = 10 * 60_000;
const emailCache = new Map<string, { email: string | null; at: number }>();

/** The account's email when Supabase says it is confirmed, else null. Never throws (a failed lookup is "not exempt"). */
async function confirmedEmail(userId: string, now: number): Promise<string | null> {
  const hit = emailCache.get(userId);
  if (hit && now - hit.at < EMAIL_CACHE_MS) return hit.email;
  try {
    const { data, error } = await supabaseAdmin.auth.admin.getUserById(userId);
    if (error) throw new Error(error.message);
    const u = data?.user;
    const email = u?.email && u.email_confirmed_at ? u.email.trim().toLowerCase() : null;
    emailCache.set(userId, { email, at: now });
    return email;
  } catch (e) {
    console.error('[BotCap] exempt-email lookup failed, treating the account as not exempt:', e instanceof Error ? e.message : 'unknown');
    return null;
  }
}

/** Id list first (no I/O); the email list only when BOT_CAP_EXEMPT_EMAILS is set. Never throws. */
export async function isBotCapExemptAccount(userId: string | undefined | null, now: number = Date.now()): Promise<boolean> {
  if (isBotCapExempt(userId)) return true;
  const emails = parseSecretList(config.BOT_CAP_EXEMPT_EMAILS).map((e) => e.toLowerCase());
  const id = (userId ?? '').trim();
  if (!id || emails.length === 0) return false;
  const email = await confirmedEmail(id, now);
  return !!email && emails.includes(email);
}

/** Tests only. */
export function clearExemptEmailCache(): void { emailCache.clear(); }

/**
 * Recall automatic_leave additions for EVERY bot (owner, 2026-12-28: the bot sits the whole meeting). Recall's default
 * participant-events detection leaves 10 minutes after minute 20 when nobody has spoken or shared a screen, which fires in a quiet
 * meeting with other notetakers present; it now starts only at 4 h (the session ceiling). Name matching stays at Recall's
 * default, so a call with only notetakers left (e.g. "Fireflies.ai Notetaker") is still left after 10 minutes. Silence detection
 * is sent explicitly at Recall's default (60 min of silence, checked after 20 min). everyone_left_timeout is set by the caller.
 */
export const BOT_DETECTION = {
  using_participant_events: { activate_after: 14400, timeout: 600 },
  using_participant_names: { matches: ['notetaker', 'recorder', 'assistant'], activate_after: 120, timeout: 600 },
} as const;
export const SILENCE_DETECTION = { timeout: 3600, activate_after: 1200 } as const;

/**
 * With chat notices on (lib/botNotices.ts) our own guard (services/botSessionGuard.ts) posts a notice and then leaves for
 * silence (60 min) and notetakers-only (10 min). Recall's own rules stay only as a backstop, later than ours, for a guard that
 * missed (a restart loses the participant list): silence at 65 min, notetakers-only after 20 min.
 */
export const BOT_DETECTION_WITH_NOTICES = {
  using_participant_events: { activate_after: 14400, timeout: 600 },
  using_participant_names: { matches: ['notetaker', 'recorder', 'assistant'], activate_after: 120, timeout: 1200 },
} as const;
export const SILENCE_DETECTION_WITH_NOTICES = { timeout: 3900, activate_after: 1200 } as const;
