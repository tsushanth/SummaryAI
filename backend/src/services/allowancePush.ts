/**
 * Bot-allowance push notifications (owner-approved wording 2026-12-28; the text lives in the app, in the user's language):
 *   refused  a scheduled / calendar bot did not join because the month's minutes are used up (once per meeting).
 *   warn80   80% of the month's minutes are used (once per account per UTC month), checked when a bot leaves a call.
 * Data keys: type=bot_allowance, kind, meeting_label (refused), used_minutes + limit_minutes (warn80), month (YYYY-MM).
 * Keep them in step with android/.../push (BotAllowancePush). OFF unless BOT_ALLOWANCE_PUSH=on: turn it on with the app release
 * that shows them (older apps ignore the type, but a warn80 sent to them would use up the month's one warning).
 * Never throws.
 */
import { supabaseAdmin } from '../lib/supabase.js';
import { meetingLabel, sendToUser } from './pushNotifications.js';
import { trackBotStep } from './botEvents.js';
import { checkBotMonthlyCap } from './botUsageCap.js';

export const ALLOWANCE_PUSH = 'bot_allowance';
export const WARN_AT = 0.8;

export const allowancePushOn = (env: Record<string, string | undefined> = process.env): boolean =>
  ['1', 'true', 'on', 'yes'].includes((env.BOT_ALLOWANCE_PUSH ?? '').trim().toLowerCase());

const month = (now: Date) => now.toISOString().slice(0, 7);

export async function notifyRefused(userId: string, meeting: { title?: string | null; platform?: string | null }, now: Date = new Date()): Promise<boolean> {
  if (!allowancePushOn()) return false;
  try {
    const label = meetingLabel(meeting);
    if (!label) return false; // the app shows nothing without a name (approved text has no generic variant)
    const reached = await sendToUser(userId, { type: ALLOWANCE_PUSH, kind: 'refused', meeting_label: label, month: month(now) });
    await trackBotStep('bot_plan_step', 'push_refused_sent', userId, { reached });
    return reached > 0;
  } catch (e) {
    console.error('[AllowancePush] refused push failed:', e instanceof Error ? e.message : 'unknown');
    return false;
  }
}

/** Already warned this month? Reads the server's own bot_plan_step row (activation_events). */
async function warnedThisMonth(userId: string, m: string): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('activation_events')
    .select('id')
    .eq('user_id', userId)
    .eq('name', 'bot_plan_step')
    .eq('props->>step', 'push_warn80_sent')
    .eq('props->>month', m)
    .limit(1);
  if (error) throw new Error(`warn lookup failed: ${error.code ?? 'unknown'}`);
  return (data ?? []).length > 0;
}

export async function maybeWarn80(userId: string, now: Date = new Date()): Promise<boolean> {
  if (!allowancePushOn()) return false;
  try {
    const d = await checkBotMonthlyCap(userId, now);
    if (d.tier === 'unlimited' || d.reason === 'lookup_failed' || d.usedMinutes === null) return false;
    // At or past the limit the next meeting is refused, and that sends its own notice.
    if (d.usedMinutes < Math.ceil(d.capMinutes * WARN_AT) || d.usedMinutes >= d.capMinutes) return false;
    const m = month(now);
    if (await warnedThisMonth(userId, m)) return false;
    // Stored before the send, so two bots ending together send one warning.
    await trackBotStep('bot_plan_step', 'push_warn80_sent', userId, { month: m });
    const reached = await sendToUser(userId, {
      type: ALLOWANCE_PUSH, kind: 'warn80', used_minutes: String(d.usedMinutes), limit_minutes: String(d.capMinutes), month: m,
    });
    return reached > 0;
  } catch (e) {
    console.error('[AllowancePush] warn80 failed:', e instanceof Error ? e.message : 'unknown');
    return false;
  }
}
