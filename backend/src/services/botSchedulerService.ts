/**
 * Bot Scheduler Service
 *
 * Schedules bot joins with an in-process setTimeout for low latency, backed
 * by a `bot_scheduler_jobs` row as the durable source of truth. The Fly.io
 * machine this runs on can restart between a scheduling call and the join
 * time (deploys, crashes), which would silently drop an in-memory timer —
 * so `startBotJoinReconcilerLoop` (called from index.ts) periodically claims
 * any `scheduled` job whose time has passed and triggers it, the same way
 * the other reconcilers in stuckMeetingRecovery.ts backstop missed webhooks.
 *
 * This used to dispatch through Google Cloud Tasks when GCP_PROJECT_ID was
 * set (Cloud Run deployment). That path was removed when the backend moved
 * to Fly.io — Fly keeps at least one machine running continuously
 * (fly.toml min_machines_running=1), so there's no scale-to-zero reason to
 * need an external scheduler, and the leftover GCP project this pointed at
 * had billing disabled, which made every auto-record toggle silently fail.
 */

import { registerLoop, runLoopPass, reportLoopScanError } from '../lib/loopMonitor.js';
import { reportAlert } from '../lib/alerts.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { shouldJoinImmediately } from '../lib/joinTiming.js';

// Track in-memory timers so we can cancel/replace them; the DB row is what
// actually survives a restart.
const scheduledTimers: Map<string, NodeJS.Timeout> = new Map();

/**
 * Schedule a bot to join a meeting
 */
export async function scheduleBotJoin(
  meetingId: string,
  userId: string,
  scheduledStart: string,
  offsetMinutes: number = 1
): Promise<string> {
  // Calculate join time (meeting start minus offset)
  const startTime = new Date(scheduledStart);
  const joinTime = new Date(startTime.getTime() - offsetMinutes * 60 * 1000);
  const now = new Date();

  // Start already past or only minutes away (lib/joinTiming.ts): the user is in the meeting or about to be, so send the bot now.
  if (shouldJoinImmediately(startTime, offsetMinutes, now)) {
    console.log(`[Scheduler] Meeting starts within the immediate-join window or already started, triggering immediately`);
    // A timer left from an earlier schedule of this meeting must not fire a second join later.
    const staleTimer = scheduledTimers.get(meetingId);
    if (staleTimer) {
      clearTimeout(staleTimer);
      scheduledTimers.delete(meetingId);
    }
    // Trigger immediately but asynchronously
    setImmediate(() => triggerBotJoin(meetingId, userId));
    return 'immediate';
  }

  const delayMs = joinTime.getTime() - now.getTime();

  console.log(
    `[Scheduler] Scheduling bot for meeting ${meetingId} at ${joinTime.toISOString()} (in ${Math.round(delayMs / 1000 / 60)} minutes)`
  );

  return scheduleWithTimeout(meetingId, userId, delayMs);
}

/** bot_runs statuses that mean a bot was already sent to Recall for the meeting and has not finished. */
const SENT_BOT_STATUSES = ['pending', 'joining', 'in_call', 'recording'];

/** True when a bot for this meeting has already been sent to Recall and is still pending, joining or in the call. */
export async function hasBotBeenSent(meetingId: string): Promise<boolean> {
  const { data } = await supabaseAdmin
    .from('bot_runs')
    .select('id')
    .eq('meeting_id', meetingId)
    .in('status', SENT_BOT_STATUSES)
    .limit(1);
  return !!data && data.length > 0;
}

/**
 * Moves the queued bot of a meeting whose start time (or join offset) changed: cancels the old timer and job row, then
 * schedules again with the same rule as a new meeting (scheduleBotJoin: send now when the start is past or at most 5 minutes
 * away, otherwise a timer for start minus offset). A meeting whose bot was already sent to Recall is left alone, so the move
 * never sends a second bot. Callers only call this for a meeting that is queued for the bot (auto_join, status bot_queued).
 *
 * Returns 'bot_already_sent', 'immediate', or the new job id.
 */
export async function rescheduleBotJoin(
  meetingId: string,
  userId: string,
  scheduledStart: string,
  offsetMinutes: number = 1
): Promise<string> {
  if (await hasBotBeenSent(meetingId)) {
    console.log(`[Scheduler] Meeting ${meetingId} start changed but a bot was already sent, not rescheduling`);
    return 'bot_already_sent';
  }
  await cancelScheduledBot(meetingId);
  console.log(`[Scheduler] Rescheduling bot for meeting ${meetingId} to start ${scheduledStart}`);
  return scheduleBotJoin(meetingId, userId, scheduledStart, offsetMinutes);
}

/**
 * Schedule using setTimeout, with a `bot_scheduler_jobs` row as the durable
 * fallback in case this process restarts before the timer fires.
 */
async function scheduleWithTimeout(
  meetingId: string,
  userId: string,
  delayMs: number
): Promise<string> {
  // Cancel any existing timer for this meeting
  const existingTimer = scheduledTimers.get(meetingId);
  if (existingTimer) {
    clearTimeout(existingTimer);
    scheduledTimers.delete(meetingId);
  }

  const timer = setTimeout(() => {
    scheduledTimers.delete(meetingId);
    triggerBotJoin(meetingId, userId);
  }, delayMs);

  scheduledTimers.set(meetingId, timer);

  // Store job reference
  const jobId = `timeout-${meetingId}-${Date.now()}`;
  await supabaseAdmin.from('bot_scheduler_jobs').insert({
    meeting_id: meetingId,
    cloud_task_name: jobId,
    scheduled_for: new Date(Date.now() + delayMs).toISOString(),
    status: 'scheduled',
  });

  console.log(`[Scheduler] Created setTimeout for meeting ${meetingId}`);
  return jobId;
}

/**
 * Cancel a scheduled bot join
 */
export async function cancelScheduledBot(meetingId: string): Promise<void> {
  // Cancel in-memory timer if exists
  const timer = scheduledTimers.get(meetingId);
  if (timer) {
    clearTimeout(timer);
    scheduledTimers.delete(meetingId);
    console.log(`[Scheduler] Cancelled in-memory timer for meeting ${meetingId}`);
  }

  // Get scheduled task
  const { data: jobs } = await supabaseAdmin
    .from('bot_scheduler_jobs')
    .select('id, cloud_task_name')
    .eq('meeting_id', meetingId)
    .eq('status', 'scheduled');

  if (!jobs || jobs.length === 0) {
    return;
  }

  for (const job of jobs) {
    // Mark job as cancelled
    await supabaseAdmin
      .from('bot_scheduler_jobs')
      .update({ status: 'cancelled' })
      .eq('id', job.id);
  }
}

/** Answers from our own worker endpoint that mean "try again": the Fly proxy or the machine was briefly unavailable. */
const RETRYABLE_STATUS = new Set([502, 503, 504]);
export const BOT_JOIN_ATTEMPTS = 3;
export const BOT_JOIN_ATTEMPT_TIMEOUT_MS = 30_000;
export const BOT_JOIN_BACKOFF_MS = [1_000, 3_000];

export interface BotJoinCallDeps {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<void>;
}
const realDeps: BotJoinCallDeps = { fetch: (...a) => fetch(...a), sleep: (ms) => new Promise((r) => setTimeout(r, ms)) };

/**
 * POST to our own /internal/worker/bot-join, with a per-attempt timeout and up to BOT_JOIN_ATTEMPTS tries on a network
 * error, a timeout or 502/503/504 (1 s, then 3 s apart). A 4xx or other 5xx is final.
 *
 * Retrying cannot send two bots: the worker claims the meeting with a conditional UPDATE (scheduled|bot_queued ->
 * bot_joining) before it calls Recall, and skips a meeting that is no longer scheduled or already has an active bot run.
 * So a retry after an attempt that did reach the worker (e.g. our side timed out while Recall was answering) is answered
 * 200 skipped, never a second bot.
 *
 * Returns the last answer, or the last error when no attempt got an answer.
 */
export async function postBotJoin(
  url: string,
  init: { headers: Record<string, string>; body: string },
  deps: BotJoinCallDeps = realDeps
): Promise<{ response: Response; attempts: number } | { error: unknown; attempts: number }> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= BOT_JOIN_ATTEMPTS; attempt++) {
    try {
      const response = await deps.fetch(url, {
        method: 'POST',
        headers: init.headers,
        body: init.body,
        signal: AbortSignal.timeout(BOT_JOIN_ATTEMPT_TIMEOUT_MS),
      });
      if (!RETRYABLE_STATUS.has(response.status) || attempt === BOT_JOIN_ATTEMPTS) return { response, attempts: attempt };
      console.warn(`[Scheduler] Bot join attempt ${attempt} answered ${response.status}, retrying`);
      lastError = null;
    } catch (error) {
      lastError = error;
      if (attempt === BOT_JOIN_ATTEMPTS) break;
      console.warn(`[Scheduler] Bot join attempt ${attempt} failed (${(error as Error)?.name ?? 'error'}), retrying`);
    }
    await deps.sleep(BOT_JOIN_BACKOFF_MS[attempt - 1] ?? BOT_JOIN_BACKOFF_MS[BOT_JOIN_BACKOFF_MS.length - 1]!);
  }
  return { error: lastError, attempts: BOT_JOIN_ATTEMPTS };
}

/**
 * Trigger bot join for a meeting
 * Called by scheduled task or immediately
 */
export async function triggerBotJoin(meetingId: string, userId: string, deps: BotJoinCallDeps = realDeps): Promise<void> {
  console.log(`[Scheduler] Triggering bot join for meeting ${meetingId}`);

  try {
    const serviceUrl = config.SERVICE_URL || `http://localhost:${config.PORT}`;

    // Call internal worker endpoint
    const result = await postBotJoin(`${serviceUrl}/internal/worker/bot-join`, {
      headers: {
        'Content-Type': 'application/json',
        ...(config.INTERNAL_SECRET ? { 'X-Internal-Secret': config.INTERNAL_SECRET } : {}),
      },
      body: JSON.stringify({ meetingId, userId }),
    }, deps);

    if ('error' in result) {
      console.error(`[Scheduler] Failed to trigger bot join after ${result.attempts} attempts:`, result.error);
      reportAlert('bot_join_failed', 'TRIGGER_UNREACHABLE', { attempts: result.attempts });
      return;
    }
    const { response } = result;
    if (!response.ok) {
      const error = await response.text();
      console.error(`[Scheduler] Bot join failed: ${error}`);
      // The job is already claimed ('executed'), so nothing retries this after the attempts above: the bot never joins.
      reportAlert('bot_join_failed', 'WORKER_HTTP_ERROR', { status: response.status, attempts: result.attempts });
    }
  } catch (error) {
    console.error(`[Scheduler] Failed to trigger bot join:`, error);
    reportAlert('bot_join_failed', 'TRIGGER_UNREACHABLE');
  }
}

/**
 * Get pending scheduled jobs for a meeting
 */
export async function getScheduledJobs(meetingId: string): Promise<any[]> {
  const { data } = await supabaseAdmin
    .from('bot_scheduler_jobs')
    .select('*')
    .eq('meeting_id', meetingId)
    .eq('status', 'scheduled');

  return data || [];
}

/**
 * Mark a scheduled job as executed
 */
export async function markJobExecuted(meetingId: string): Promise<void> {
  await supabaseAdmin
    .from('bot_scheduler_jobs')
    .update({
      status: 'executed',
      executed_at: new Date().toISOString(),
    })
    .eq('meeting_id', meetingId)
    .eq('status', 'scheduled');
}

/**
 * Mark a scheduled job as failed
 */
export async function markJobFailed(
  meetingId: string,
  errorMessage: string
): Promise<void> {
  await supabaseAdmin
    .from('bot_scheduler_jobs')
    .update({
      status: 'failed',
      error_message: errorMessage,
    })
    .eq('meeting_id', meetingId)
    .eq('status', 'scheduled');
}

const RECONCILER_INTERVAL_MS = 60 * 1000; // 1 min
const RECONCILER_TAG = '[BotJoinReconciler]';
let reconcilerTimer: NodeJS.Timeout | null = null;

/**
 * Backstop for `scheduleWithTimeout`'s in-memory timer getting dropped by a
 * Fly.io machine restart (deploy, crash) between scheduling and join time.
 * Polls for any `bot_scheduler_jobs` row that's due and still `scheduled`,
 * and triggers the join directly — same pattern as the reconcilers in
 * stuckMeetingRecovery.ts.
 */
export async function reconcileDueBotJoins(): Promise<void> {
  const { data: dueJobs, error } = await supabaseAdmin
    .from('bot_scheduler_jobs')
    .select('id, meeting_id, scheduled_for')
    .eq('status', 'scheduled')
    .lte('scheduled_for', new Date().toISOString())
    .limit(50);

  if (error) {
    console.error(`${RECONCILER_TAG} scan failed:`, error);
    reportLoopScanError('BotJoinReconciler');
    return;
  }
  if (!dueJobs || dueJobs.length === 0) return;

  console.log(`${RECONCILER_TAG} found ${dueJobs.length} due job(s)`);

  for (const job of dueJobs) {
    // Claim the job first (scheduled -> executed) so a concurrent instance
    // or an in-memory timer that fires around the same time can't also
    // trigger this meeting's bot twice.
    const { data: claimed } = await supabaseAdmin
      .from('bot_scheduler_jobs')
      .update({ status: 'executed', executed_at: new Date().toISOString() })
      .eq('id', job.id)
      .eq('status', 'scheduled')
      .select('id')
      .single();

    if (!claimed) continue; // lost the race, someone else already claimed it

    const { data: meeting } = await supabaseAdmin
      .from('meetings')
      .select('id, user_id, status')
      .eq('id', job.meeting_id)
      .single();

    if (!meeting) continue;
    if (meeting.status !== 'bot_queued' && meeting.status !== 'scheduled') {
      // Already joined, cancelled, or otherwise moved on since this job was scheduled
      console.log(`${RECONCILER_TAG} skipping meeting ${meeting.id}, status is ${meeting.status}`);
      continue;
    }

    console.log(`${RECONCILER_TAG} recovering missed timer for meeting ${meeting.id}`);
    await triggerBotJoin(meeting.id, meeting.user_id);
  }
}

export function startBotJoinReconcilerLoop(): void {
  if (reconcilerTimer) return;
  registerLoop('BotJoinReconciler', RECONCILER_INTERVAL_MS);
  reconcilerTimer = setInterval(() => {
    void runLoopPass('BotJoinReconciler', reconcileDueBotJoins);
  }, RECONCILER_INTERVAL_MS);
  console.log(`${RECONCILER_TAG} started (interval ${RECONCILER_INTERVAL_MS / 1000}s)`);
}
