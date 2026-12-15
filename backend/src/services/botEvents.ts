/**
 * Steps of the bot plan offer and of the "record your next meeting" prompt, in the existing activation_events table
 * (names allowed by migration 043). Short codes and numbers only. Rows carry the account, so one person counts once; test
 * accounts are marked by the database (migration 039). Queries: docs/BOT_PLAN.md.
 */
import { createHash } from 'node:crypto';
import { supabaseAdmin } from '../lib/supabase.js';
import { sanitizeProps } from './activationEvents.js';

/** What the app may report. `limit_refused` and `bought` are written by the server only. */
export const CLIENT_BOT_STEPS = {
  bot_plan_step: ['limit_seen', 'offer_shown', 'buy_tapped', 'store_cancelled', 'store_error', 'store_pending', 'store_unavailable', 'confirm_failed'],
  next_meeting_step: ['shown', 'accepted', 'dismissed', 'scheduled', 'schedule_failed'],
} as const;
export type BotEventName = keyof typeof CLIENT_BOT_STEPS;

export const isClientBotStep = (name: unknown, step: unknown): name is BotEventName =>
  typeof name === 'string' && Object.hasOwn(CLIENT_BOT_STEPS, name) && (CLIENT_BOT_STEPS[name as BotEventName] as readonly unknown[]).includes(step);

/** Never throws and never fails a request. */
export async function trackBotStep(name: BotEventName, step: string, userId: string, props: Record<string, unknown> = {}): Promise<void> {
  try {
    const { step: _s, test, ...rest } = props;
    const { error } = await supabaseAdmin.from('activation_events').insert({
      anon_id: `bot-${createHash('sha256').update(userId).digest('hex').slice(0, 32)}`,
      user_id: userId,
      name,
      platform: 'server',
      props: sanitizeProps({ step, ...(test === true ? { test: true } : {}), ...rest }),
    });
    if (error) console.error(`[BotEvents] ${name} not stored: ${error.code ?? 'error'}`);
  } catch {
    console.error(`[BotEvents] ${name} not stored`);
  }
}
