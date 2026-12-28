/**
 * Meeting-bot session guard (owner, 2026-12-28). One loop, every minute:
 *
 *  1. Ceiling notice. Every bot (except exempt accounts) has a fixed 4 h ceiling (services/botUsageCap.ts). A few minutes before
 *     it, the bot posts one chat message so it does not leave without a word. OFF unless BOT_CEILING_CHAT=on: the text below
 *     waits for the owner's wording OK. Recall cannot chat on every platform (Webex, GoTo); a failed send is logged, never retried.
 *  2. Daily bot-hours spend check. Today's (UTC) bot hours at BOT_HOUR_USD (0.50); one alert a day through the existing alert
 *     pipeline when it passes BOT_DAILY_ALERT_USD (default 5). On unless BOT_DAILY_ALERT_USD=off.
 *
 * Nothing here changes what a bot does in a call apart from the one chat message.
 */
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { reportAlert } from '../lib/alerts.js';
import { registerLoop, runLoopPass } from '../lib/loopMonitor.js';
import { BOT_HOUR_USD, runHours } from '../lib/liveSttAdmission.js';
import { isBotCapExemptAccount } from '../lib/botCapExempt.js';
import { botMaxSessionMinutes } from './botUsageCap.js';

const TAG = '[BotGuard]';
const LOOP = 'BotSessionGuard';
export const GUARD_INTERVAL_MS = 60_000;
/** The chat message goes out this long before the ceiling. */
export const CEILING_NOTICE_LEAD_MINUTES = 5;
export const DEFAULT_DAILY_ALERT_USD = 5;

/** PROPOSED wording, not approved yet (BOT_CEILING_CHAT stays off until it is). Plain ASCII, under Meet's 500-char limit. */
export const CEILING_CHAT_MESSAGE =
  'MeetingMind will stop recording in 5 minutes because this meeting has reached the 4 hour limit. The notes so far will be saved.';

const IN_CALL = ['in_call', 'recording'];
const noticed = new Set<string>();
let alertedDay = '';
let lastSpendCheck = 0;
/** The spend check reads the whole day's runs: every 15 minutes is enough. */
export const SPEND_CHECK_EVERY_MS = 15 * 60_000;

export function ceilingChatOn(env: Record<string, string | undefined> = process.env): boolean {
  return ['1', 'true', 'on', 'yes'].includes((env.BOT_CEILING_CHAT ?? '').trim().toLowerCase());
}

export function dailyAlertUsd(env: Record<string, string | undefined> = process.env): number | null {
  const raw = (env.BOT_DAILY_ALERT_USD ?? '').trim().toLowerCase();
  if (raw === 'off') return null;
  const n = Number(raw);
  return raw && Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_ALERT_USD;
}

export interface GuardDeps {
  sendChat(botId: string, message: string): Promise<void>;
  isExempt(userId: string): Promise<boolean>;
}

const RECALL_BASE = () => `https://${config.RECALL_REGION || 'us-west-2'}.recall.ai/api/v1`;

const defaultDeps: GuardDeps = {
  async sendChat(botId, message) {
    const res = await fetch(`${RECALL_BASE()}/bot/${botId}/send_chat_message/`, {
      method: 'POST',
      headers: { Authorization: `Token ${config.RECALL_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ to: 'everyone', message }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`Recall ${res.status}`);
  },
  isExempt: (userId) => isBotCapExemptAccount(userId),
};

/** Sends the ceiling notice to bots that are within the lead time of the ceiling. Returns how many were sent. */
export async function sendCeilingNotices(now: Date = new Date(), deps: GuardDeps = defaultDeps): Promise<number> {
  if (!ceilingChatOn()) return 0;
  const ceilingMs = botMaxSessionMinutes() * 60_000;
  const leadMs = CEILING_NOTICE_LEAD_MINUTES * 60_000;
  // Joined between (ceiling) and (ceiling - lead) ago: the ceiling is less than `lead` away and not passed yet.
  const from = new Date(now.getTime() - ceilingMs).toISOString();
  const to = new Date(now.getTime() - ceilingMs + leadMs).toISOString();
  const { data, error } = await supabaseAdmin
    .from('bot_runs')
    .select('id, user_id, recall_bot_id, status, joined_at')
    .in('status', IN_CALL)
    .gt('joined_at', from)
    .lte('joined_at', to)
    .limit(200);
  if (error) throw new Error(`bot_runs lookup failed: ${error.code ?? 'unknown'}`);
  let sent = 0;
  for (const r of (data ?? []) as Array<{ id: string; user_id: string; recall_bot_id: string }>) {
    if (noticed.has(r.id) || !r.recall_bot_id) continue;
    noticed.add(r.id); // once per run, also when the send fails
    if (await deps.isExempt(r.user_id)) continue; // no ceiling for exempt accounts
    try {
      await deps.sendChat(r.recall_bot_id, CEILING_CHAT_MESSAGE);
      sent++;
    } catch (e) {
      console.warn(`${TAG} ceiling notice not sent:`, e instanceof Error ? e.message : 'unknown');
    }
  }
  if (noticed.size > 5000) noticed.clear();
  return sent;
}

/** Today's (UTC) bot hours and their bot-hour cost; alerts once a day above the threshold. Returns the numbers. */
export async function checkDailySpend(now: Date = new Date()): Promise<{ hours: number; usd: number; alerted: boolean } | null> {
  const threshold = dailyAlertUsd();
  if (threshold === null) return null;
  const day = now.toISOString().slice(0, 10);
  const { data, error } = await supabaseAdmin
    .from('bot_runs')
    .select('status, duration_seconds, joined_at, left_at, error_code')
    .gte('joined_at', `${day}T00:00:00Z`)
    .limit(5000);
  if (error) throw new Error(`bot_runs lookup failed: ${error.code ?? 'unknown'}`);
  let hours = 0;
  for (const r of (data ?? []) as Parameters<typeof runHours>[0][]) hours += runHours(r, now.getTime());
  const usd = hours * BOT_HOUR_USD;
  let alerted = false;
  if (usd > threshold && alertedDay !== day) {
    alertedDay = day;
    alerted = reportAlert('bot_spend', 'BOT_DAILY_SPEND_HIGH', { usd: usd.toFixed(2), hours: hours.toFixed(1), threshold }, 24 * 3_600_000);
    console.warn(`${TAG} bot time today ${hours.toFixed(1)} h = $${usd.toFixed(2)} (threshold $${threshold})`);
  }
  return { hours, usd, alerted };
}

/** Tests only. */
export function resetBotGuard(): void { noticed.clear(); alertedDay = ''; lastSpendCheck = 0; }

export function startBotSessionGuardLoop(): void {
  registerLoop(LOOP, GUARD_INTERVAL_MS);
  const pass = () => runLoopPass(LOOP, async () => {
    await sendCeilingNotices();
    if (Date.now() - lastSpendCheck >= SPEND_CHECK_EVERY_MS) { lastSpendCheck = Date.now(); await checkDailySpend(); }
  });
  void pass();
  setInterval(() => void pass(), GUARD_INTERVAL_MS);
  console.log(`${TAG} loop started (ceiling chat ${ceilingChatOn() ? 'on' : 'off'})`);
}
