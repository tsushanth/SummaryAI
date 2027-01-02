/**
 * Meeting-bot session guard (owner, 2026-12-28: the bot sits the whole meeting and never leaves without telling it).
 *
 * Chat notices (lib/botNotices.ts) are posted only with BOT_CHAT_NOTICES=on; the wording waits for the owner's OK. With them on,
 * every leave the bot decides on is announced 5 minutes ahead in the meeting chat:
 *   ceiling        4 h session ceiling (services/botUsageCap.ts); Recall's in_call_recording_timeout fires at the ceiling.
 *   silence        no transcript for 55 min -> notice; still none at 60 min -> we leave. Speech resets it.
 *   notetakersOnly every participant still in the call looks like a notetaker for 5 min -> notice; 5 min later -> we leave.
 *                  A person joining or anyone speaking (not a notetaker) resets it.
 * and "/mm stop" in the chat makes the bot say so and leave. Recall's own silence / name rules stay as a later backstop
 * (lib/botCapExempt.ts). Participants are tracked in memory from Recall's participant events: a restart forgets them, and
 * then only Recall's backstop applies to that meeting.
 *
 * Always on (unless BOT_DAILY_ALERT_USD=off): one alert a day through the existing pipeline when today's (UTC) bot hours at
 * BOT_HOUR_USD (0.50) pass BOT_DAILY_ALERT_USD (default 5).
 */
import { supabaseAdmin } from '../lib/supabase.js';
import { reportAlert } from '../lib/alerts.js';
import { registerLoop, runLoopPass } from '../lib/loopMonitor.js';
import { BOT_HOUR_USD, runHours } from '../lib/liveSttAdmission.js';
import { isBotCapExemptAccount } from '../lib/botCapExempt.js';
import { NOTICE, type NoticeKind, chatNoticesOn, isStopCommand, looksLikeNotetaker } from '../lib/botNotices.js';
import { RecallService } from './recallService.js';
import { botMaxSessionMinutes } from './botUsageCap.js';

const TAG = '[BotGuard]';
const LOOP = 'BotSessionGuard';
export const GUARD_INTERVAL_MS = 60_000;
const MIN = 60_000;
export const LEAD_MS = 5 * MIN;
export const SILENCE_LEAVE_MS = 60 * MIN;
export const NOTETAKERS_NOTICE_AFTER_MS = 5 * MIN;
export const DEFAULT_DAILY_ALERT_USD = 5;
export const SPEND_CHECK_EVERY_MS = 15 * MIN;

const IN_CALL = ['in_call', 'recording'];

export interface GuardDeps {
  sendChat(botId: string, message: string): Promise<void>;
  leaveCall(botId: string): Promise<void>;
  isExempt(userId: string): Promise<boolean>;
}
const defaultDeps: GuardDeps = {
  sendChat: (b, m) => RecallService.sendChat(b, m),
  leaveCall: (b) => RecallService.leaveCall(b),
  isExempt: (u) => isBotCapExemptAccount(u),
};

interface BotState {
  participants: Map<string, string>; // participant id -> name
  onlyNotetakersSince: number | null;
  notices: Map<NoticeKind, number>; // kind -> when it was posted
  left: boolean;
}
const bots = new Map<string, BotState>();
const state = (botId: string): BotState => {
  let s = bots.get(botId);
  if (!s) { s = { participants: new Map(), onlyNotetakersSince: null, notices: new Map(), left: false }; bots.set(botId, s); }
  return s;
};
let alertedDay = '';
let lastSpendCheck = 0;

export function dailyAlertUsd(env: Record<string, string | undefined> = process.env): number | null {
  const raw = (env.BOT_DAILY_ALERT_USD ?? '').trim().toLowerCase();
  if (raw === 'off') return null;
  const n = Number(raw);
  return raw && Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_ALERT_USD;
}

async function post(botId: string, kind: NoticeKind, now: number, deps: GuardDeps): Promise<boolean> {
  const s = state(botId);
  if (s.notices.has(kind)) return false;
  s.notices.set(kind, now); // once per stretch, also when the send fails
  try { await deps.sendChat(botId, NOTICE[kind]); return true; }
  catch (e) { console.warn(`${TAG} ${kind} notice not sent:`, e instanceof Error ? e.message : 'unknown'); return false; }
}

async function leave(botId: string, reason: string, deps: GuardDeps): Promise<void> {
  const s = state(botId);
  if (s.left) return;
  s.left = true;
  try { await deps.leaveCall(botId); console.log(`${TAG} bot left: ${reason}`); }
  catch (e) { s.left = false; console.warn(`${TAG} leave (${reason}) failed:`, e instanceof Error ? e.message : 'unknown'); }
}

function recomputeNotetakers(s: BotState, now: number): void {
  const names = [...s.participants.values()];
  const only = names.length > 0 && names.every(looksLikeNotetaker);
  if (!only) { s.onlyNotetakersSince = null; s.notices.delete('notetakersOnly'); }
  else if (s.onlyNotetakersSince === null) s.onlyNotetakersSince = now;
}

/**
 * Recall participant events (routes/webhooks.ts). Our own bot never appears in its own participant list.
 * Returns what was done, for logs and tests.
 */
export async function handleParticipantEvent(
  event: string, botId: string, participant: { id?: string | number | null; name?: string | null } | undefined, text: unknown,
  now: number = Date.now(), deps: GuardDeps = defaultDeps
): Promise<'stopped' | 'tracked' | 'ignored'> {
  if (!chatNoticesOn() || !botId) return 'ignored';
  const s = state(botId);
  const pid = participant?.id != null ? String(participant.id) : '';
  if (event === 'participant_events.chat_message') {
    if (!isStopCommand(text)) return 'ignored';
    await post(botId, 'stopAck', now, deps);
    await leave(botId, 'stop_command', deps);
    return 'stopped';
  }
  if (!pid) return 'ignored';
  if (event === 'participant_events.join') s.participants.set(pid, participant?.name ?? '');
  else if (event === 'participant_events.leave') s.participants.delete(pid);
  else return 'ignored';
  recomputeNotetakers(s, now);
  return 'tracked';
}

/** A real (non-notetaker) person spoke: resets the notetakers-only clock. Silence is read from live_transcripts. */
export function noteSpeech(botId: string, speakerName: string | null | undefined): void {
  const s = bots.get(botId);
  if (!s || looksLikeNotetaker(speakerName)) return;
  s.notices.delete('notetakersOnly');
  if (s.onlyNotetakersSince !== null) s.onlyNotetakersSince = Date.now();
}

interface LiveRun { id: string; user_id: string; recall_bot_id: string | null; joined_at: string | null }

async function lastSpeech(runId: string): Promise<number | null> {
  const { data, error } = await supabaseAdmin
    .from('live_transcripts')
    .select('created_at')
    .eq('bot_run_id', runId)
    .eq('shadow', false)
    .eq('is_partial', false)
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) throw new Error(`live_transcripts lookup failed: ${error.code ?? 'unknown'}`);
  const at = (data as Array<{ created_at: string }> | null)?.[0]?.created_at;
  return at ? Date.parse(at) : null;
}

/** One pass over the bots in a call: notices and the leaves we decide on. Returns the notices posted. */
export async function guardBots(now: Date = new Date(), deps: GuardDeps = defaultDeps): Promise<NoticeKind[]> {
  if (!chatNoticesOn()) return [];
  const t = now.getTime();
  const { data, error } = await supabaseAdmin
    .from('bot_runs')
    .select('id, user_id, recall_bot_id, joined_at')
    .in('status', IN_CALL)
    .gte('joined_at', new Date(t - 24 * 60 * MIN).toISOString())
    .limit(200);
  if (error) throw new Error(`bot_runs lookup failed: ${error.code ?? 'unknown'}`);
  const posted: NoticeKind[] = [];
  const live = new Set<string>();
  for (const r of (data ?? []) as LiveRun[]) {
    if (!r.recall_bot_id || !r.joined_at) continue;
    live.add(r.recall_bot_id);
    const s = state(r.recall_bot_id);
    if (s.left) continue;
    const joined = Date.parse(r.joined_at);

    // 1. Ceiling (not for exempt accounts, which have none).
    const ceilingAt = joined + botMaxSessionMinutes() * MIN;
    if (t >= ceilingAt - LEAD_MS && t < ceilingAt && !(await deps.isExempt(r.user_id))) {
      if (await post(r.recall_bot_id, 'ceiling', t, deps)) posted.push('ceiling');
    }

    // 2. Silence: from the last transcript line (or the join).
    const spoke = Math.max(joined, (await lastSpeech(r.id)) ?? 0);
    const sinceNotice = s.notices.get('silence');
    if (sinceNotice !== undefined && spoke > sinceNotice) s.notices.delete('silence'); // someone spoke
    if (t - spoke >= SILENCE_LEAVE_MS - LEAD_MS) {
      if (await post(r.recall_bot_id, 'silence', t, deps)) posted.push('silence');
      const noticed = s.notices.get('silence');
      if (t - spoke >= SILENCE_LEAVE_MS && noticed !== undefined && t - noticed >= LEAD_MS - MIN) await leave(r.recall_bot_id, 'silence', deps);
    }

    // 3. Only notetakers left.
    if (s.onlyNotetakersSince !== null && t - s.onlyNotetakersSince >= NOTETAKERS_NOTICE_AFTER_MS) {
      if (await post(r.recall_bot_id, 'notetakersOnly', t, deps)) posted.push('notetakersOnly');
      const noticed = s.notices.get('notetakersOnly');
      if (noticed !== undefined && t - noticed >= LEAD_MS) await leave(r.recall_bot_id, 'notetakers_only', deps);
    }
  }
  for (const id of bots.keys()) if (!live.has(id) && (data ?? []).length < 200) bots.delete(id);
  return posted;
}

/** Today's (UTC) bot hours and their bot-hour cost; alerts once a day above the threshold. */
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
export function resetBotGuard(): void { bots.clear(); alertedDay = ''; lastSpendCheck = 0; }

export function startBotSessionGuardLoop(): void {
  registerLoop(LOOP, GUARD_INTERVAL_MS);
  const pass = () => runLoopPass(LOOP, async () => {
    await guardBots();
    if (Date.now() - lastSpendCheck >= SPEND_CHECK_EVERY_MS) { lastSpendCheck = Date.now(); await checkDailySpend(); }
  });
  void pass();
  setInterval(() => void pass(), GUARD_INTERVAL_MS);
  console.log(`${TAG} loop started (chat notices ${chatNoticesOn() ? 'on' : 'off'})`);
}
