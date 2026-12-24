/**
 * Calendar auto-join: the bot joins the video meetings imported from a connected calendar.
 *
 * Why (2026-12-23): 11 outside users connected a calendar between Nov 1 and Dec 23 and 10 never got a meeting or a bot.
 * Imported meetings were always written with auto_join false and nothing ever turned it on, calendars were only read while
 * the app was open, and events removed from the calendar stayed. A connection now carries `auto_join` (true for a new
 * connection, migration 052); every newly imported meeting from such a connection is queued for the bot, the server reads
 * calendars on its own (calendarSyncLoop in routes/calendar.ts), and the apps show the next recorded meeting with an off switch.
 *
 * A per-meeting choice always wins: a meeting someone turned off is never turned back on by a later sync. Switching the
 * connection off cancels every queued calendar bot; switching it on queues the upcoming ones.
 */
import { supabaseAdmin } from '../lib/supabase.js';
import { reportAlert } from '../lib/alerts.js';
import { cancelScheduledBot, scheduleBotJoin } from './botSchedulerService.js';
import { trackBotStep } from './botEvents.js';

/** A meeting that started at most this long ago can still be joined (people are late; so is the bot's first try). */
export const LATE_JOIN_MS = 10 * 60_000;

/** True when the bot can still be sent: the meeting has not ended and did not start more than LATE_JOIN_MS ago. */
export function botCanStillJoin(start: string, end: string | null | undefined, now: number = Date.now()): boolean {
  const s = new Date(start).getTime();
  if (!Number.isFinite(s) || s < now - LATE_JOIN_MS) return false;
  if (end) {
    const e = new Date(end).getTime();
    if (Number.isFinite(e) && e <= now) return false;
  }
  return true;
}

export type BotQueueSource = 'sync' | 'switch_on' | 'moved';

/**
 * Queues the bot for a calendar meeting whose row already says auto_join true / bot_queued. On failure the row goes back to
 * "not recorded" (so the apps do not promise a recording) and the failure is reported. Never throws.
 */
export async function queueCalendarBot(
  meetingId: string,
  userId: string,
  scheduledStart: string,
  offsetMinutes: number | null | undefined,
  source: BotQueueSource,
): Promise<boolean> {
  try {
    await scheduleBotJoin(meetingId, userId, scheduledStart, offsetMinutes ?? 1);
    void trackBotStep('calendar_step', 'bot_scheduled', userId, { source });
    return true;
  } catch (e) {
    console.error(`[CalendarAutoJoin] could not queue the bot for meeting ${meetingId}:`, e);
    reportAlert('calendar_bot_schedule_failed', 'SCHEDULE_FAILED', { source }, 0);
    void trackBotStep('calendar_step', 'schedule_failed', userId, { source });
    await supabaseAdmin.from('meetings').update({ status: 'scheduled', auto_join: false }).eq('id', meetingId);
    return false;
  }
}

/** Cancels the bot of a queued calendar meeting and marks it not recorded. Never throws. */
export async function unqueueCalendarBot(meetingId: string): Promise<void> {
  try {
    await cancelScheduledBot(meetingId);
    await supabaseAdmin.from('meetings').update({ status: 'scheduled', auto_join: false }).eq('id', meetingId).eq('status', 'bot_queued');
  } catch (e) {
    console.error(`[CalendarAutoJoin] could not cancel the bot for meeting ${meetingId}:`, e);
  }
}

interface MeetingRow {
  id: string;
  scheduled_start: string;
  scheduled_end: string | null;
  join_offset_minutes: number | null;
  status: string;
  auto_join: boolean;
}

/**
 * Turns auto-join on or off for one connection of this user and applies it to the upcoming meetings from it.
 * Returns false when the connection does not exist for this user.
 */
export async function setConnectionAutoJoin(userId: string, connectionId: string, on: boolean): Promise<boolean> {
  const { data: updated, error } = await supabaseAdmin
    .from('calendar_connections')
    .update({ auto_join: on })
    .eq('id', connectionId)
    .eq('user_id', userId)
    .select('id');
  if (error) throw error;
  if (!updated?.length) return false;

  const since = new Date(Date.now() - LATE_JOIN_MS).toISOString();
  const { data: meetings, error: listError } = await supabaseAdmin
    .from('meetings')
    .select('id, scheduled_start, scheduled_end, join_offset_minutes, status, auto_join')
    .eq('calendar_connection_id', connectionId)
    .eq('user_id', userId)
    .gte('scheduled_start', since)
    .in('status', on ? ['scheduled'] : ['bot_queued'])
    .limit(200);
  if (listError) throw listError;

  let changed = 0;
  for (const m of (meetings ?? []) as MeetingRow[]) {
    if (on) {
      if (!botCanStillJoin(m.scheduled_start, m.scheduled_end)) continue;
      const { data: claimed } = await supabaseAdmin
        .from('meetings')
        .update({ auto_join: true, status: 'bot_queued' })
        .eq('id', m.id)
        .eq('status', 'scheduled')
        .select('id');
      if (!claimed?.length) continue;
      if (await queueCalendarBot(m.id, userId, m.scheduled_start, m.join_offset_minutes, 'switch_on')) changed++;
    } else {
      await unqueueCalendarBot(m.id);
      changed++;
    }
  }
  void trackBotStep('calendar_step', on ? 'auto_join_on' : 'auto_join_off', userId, { meetings: changed });
  return true;
}

export interface ConnectionMeetingInfo {
  next_recorded_meeting: { id: string; scheduled_start: string; platform: string } | null;
  upcoming_meetings: number;
}

/** For GET /api/calendar/connections: the next meeting the bot will join and how many upcoming meetings each calendar has. */
export async function meetingInfoFor(userId: string, connectionIds: string[]): Promise<Map<string, ConnectionMeetingInfo>> {
  const out = new Map<string, ConnectionMeetingInfo>();
  for (const id of connectionIds) out.set(id, { next_recorded_meeting: null, upcoming_meetings: 0 });
  if (!connectionIds.length) return out;
  const since = new Date(Date.now() - LATE_JOIN_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from('meetings')
    .select('id, scheduled_start, platform, status, auto_join, calendar_connection_id')
    .eq('user_id', userId)
    .in('calendar_connection_id', connectionIds)
    .in('status', ['scheduled', 'bot_queued'])
    .gte('scheduled_start', since)
    .order('scheduled_start', { ascending: true })
    .limit(500);
  if (error || !data) return out;
  for (const m of data as Array<{ id: string; scheduled_start: string; platform: string; status: string; auto_join: boolean; calendar_connection_id: string }>) {
    const info = out.get(m.calendar_connection_id);
    if (!info) continue;
    info.upcoming_meetings++;
    if (!info.next_recorded_meeting && m.auto_join && m.status === 'bot_queued') {
      info.next_recorded_meeting = { id: m.id, scheduled_start: m.scheduled_start, platform: m.platform };
    }
  }
  return out;
}

/**
 * Outcome check, run with the calendar sync loop: a calendar meeting the bot was queued for that started over LATE_JOIN_MS ago
 * and still has no bot run means the person was promised a recording and got nothing. Reported once per meeting per process.
 */
const missedReported = new Set<string>();
export async function reportMissedCalendarBots(now: number = Date.now()): Promise<number> {
  const { data, error } = await supabaseAdmin
    .from('meetings')
    .select('id')
    .eq('source', 'calendar')
    .eq('auto_join', true)
    .eq('status', 'bot_queued')
    .lt('scheduled_start', new Date(now - LATE_JOIN_MS).toISOString())
    .gte('scheduled_start', new Date(now - 24 * 3_600_000).toISOString())
    .limit(50);
  if (error || !data?.length) return 0;
  let sent = 0;
  for (const { id } of data as Array<{ id: string }>) {
    if (missedReported.has(id)) continue;
    missedReported.add(id);
    const { count } = await supabaseAdmin.from('bot_runs').select('id', { count: 'exact', head: true }).eq('meeting_id', id);
    if ((count ?? 0) > 0) continue;
    reportAlert('calendar_bot_not_sent', 'QUEUED_BOT_NEVER_SENT', {}, 0);
    sent++;
  }
  if (missedReported.size > 5000) missedReported.clear();
  return sent;
}
