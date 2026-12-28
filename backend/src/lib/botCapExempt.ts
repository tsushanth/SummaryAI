/**
 * Owner accounts: ids in BOT_CAP_EXEMPT_USER_IDS, or an account whose CONFIRMED email is in BOT_CAP_EXEMPT_EMAILS (so a person
 * can be exempt before they first sign up). Server-only: the lists live in Fly secrets, never in the app. They have no monthly bot allowance (services/botUsageCap.ts), no
 * per-session limit, and their bots get relaxed bot detection (services/recallService.ts) so a long or quiet meeting with
 * other notetakers in it is not left early. Kept in lib/ so recallService can read it without an import cycle.
 */
import { config } from '../config/index.js';
import { parseSecretList } from './liveStt.js';
import { supabaseAdmin } from './supabase.js';

export function isBotCapExempt(userId: string | undefined | null): boolean {
  const id = (userId ?? '').trim().toLowerCase();
  return !!id && parseSecretList(config.BOT_CAP_EXEMPT_USER_IDS).some((a) => a.toLowerCase() === id);
}

/**
 * Recall automatic_leave additions for exempt accounts. Recall's default participant-events detection leaves 10 minutes after
 * minute 20 when nobody in the call has spoken or shared a screen, which can fire in a quiet meeting where a human only
 * listens and other notetakers are present. For these accounts it starts after 1 hour and waits 30 minutes. Name matching
 * stays at Recall's default, so a call with only notetakers left (e.g. "Fireflies.ai Notetaker") is still left after 10 minutes.
 * everyone_left_timeout and silence detection are unchanged.
 */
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

export const EXEMPT_BOT_DETECTION = {
  using_participant_events: { activate_after: 3600, timeout: 1800 },
  using_participant_names: { matches: ['notetaker', 'recorder', 'assistant'], activate_after: 120, timeout: 600 },
} as const;
