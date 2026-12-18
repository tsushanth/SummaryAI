/**
 * Deleting the copy of a meeting that Recall.ai holds, when a person deletes the recording or the meeting. (Account deletion
 * has its own ledger: accountPurge.ts.) Recall keeps media until told otherwise, so without this our file went and theirs stayed.
 *
 * The delete must not be lost when Recall fails: the bot id is queued in recall_media_deletions (migration 042) BEFORE our rows
 * go, and a loop retries with backoff until Recall confirms. It never gives up; from STUCK_AFTER_ATTEMPTS on it raises an alert.
 * If the queue cannot be written, Recall is asked directly, and without its confirmation nothing is deleted: the person
 * sees an error and can try again.
 *
 * The text captured live during the meeting is ours, not Recall's: deleteLiveText removes it with the recording.
 *
 * Only bots that belong to the person are ever queued, and only here: the reconciler that closes old runs never queues media.
 */
import { supabaseAdmin } from '../lib/supabase.js';
import { reportAlert } from '../lib/alerts.js';
import { registerLoop, reportLoopScanError, runLoopPass } from '../lib/loopMonitor.js';
import { AppError } from '../middleware/errorHandler.js';
import { RecallService } from './recallService.js';

const TABLE = 'recall_media_deletions';
const LOOP = 'RecallMediaDeletion';
const TAG = '[RecallMediaDeletion]';
const INTERVAL_MS = 5 * 60_000;
const BATCH = 25;
const RETRY_BASE_MS = 5 * 60_000;
const RETRY_MAX_MS = 24 * 3600_000;
/** About two and a half hours of retries. */
export const STUCK_AFTER_ATTEMPTS = 6;

/** bot_runs.error_code of a run closed because its recording was deleted. Nothing may be recorded or stored for it any more. */
export const RECORDING_DELETED_CODE = 'recording_deleted';

const LIVE_RUN_STATUSES = ['pending', 'joining', 'in_call', 'recording'];
const OPEN_RUN_STATUSES = [...LIVE_RUN_STATUSES, 'processing'];
const OPEN_MEETING_STATUSES = ['bot_queued', 'bot_joining', 'bot_in_meeting', 'bot_left'];

export type DeletionReason = 'recording_deleted' | 'meeting_deleted';
export interface OwnedRun {
  id: string;
  meeting_id: string;
  recall_bot_id: string;
  status: string;
  joined_at: string | null;
  left_at: string | null;
  created_at: string;
}
interface QueueRow { recall_bot_id: string; stop_bot: boolean; attempts: number }

const RUN_COLUMNS = 'id, meeting_id, recall_bot_id, status, joined_at, left_at, created_at';

export function runIsClosedByDeletion(run: { status?: string | null; error_code?: string | null }): boolean {
  return run.status === 'cancelled' && run.error_code === RECORDING_DELETED_CODE;
}

function must<T>(result: { data: T; error: { message?: string } | null }, what: string): T {
  if (result.error) throw new Error(`${what} failed: ${result.error.message ?? 'unknown'}`);
  return result.data;
}

/** Drops runs whose bot id also appears on somebody else's run (never seen, but the deletion cannot be undone). */
async function withoutSharedBots(userId: string, runs: OwnedRun[]): Promise<OwnedRun[]> {
  const mine = runs.filter((r) => !!r.recall_bot_id);
  if (mine.length === 0) return [];
  const shared = must(
    await supabaseAdmin.from('bot_runs').select('recall_bot_id').in('recall_bot_id', mine.map((r) => r.recall_bot_id)).neq('user_id', userId),
    'shared bot lookup'
  ) as Array<{ recall_bot_id: string }> | null;
  const foreign = new Set((shared ?? []).map((r) => r.recall_bot_id));
  if (foreign.size > 0) reportAlert('recall_media_delete', 'BOT_SHARED_BETWEEN_USERS', { bots: foreign.size });
  return mine.filter((r) => !foreign.has(r.recall_bot_id));
}

export async function botRunsOfMeeting(userId: string, meetingId: string): Promise<OwnedRun[]> {
  const runs = must(
    await supabaseAdmin.from('bot_runs').select(RUN_COLUMNS).eq('meeting_id', meetingId).eq('user_id', userId),
    'bot run lookup'
  ) as OwnedRun[] | null;
  return withoutSharedBots(userId, runs ?? []);
}

interface RecordingRef { id: string; meeting_id?: string | null; created_at?: string | null }

async function meetingIdsOfRecording(userId: string, recording: RecordingRef): Promise<string[]> {
  const linked = must(
    await supabaseAdmin.from('meetings').select('id').eq('recording_id', recording.id).eq('user_id', userId),
    'meeting lookup'
  ) as Array<{ id: string }> | null;
  return [...new Set([...(linked ?? []).map((m) => m.id), ...(recording.meeting_id ? [recording.meeting_id] : [])])];
}

async function otherRecordings(userId: string, meetingId: string, recordingId: string): Promise<Array<{ id: string; created_at: string }>> {
  const siblings = must(
    await supabaseAdmin.from('recordings').select('id, created_at').eq('meeting_id', meetingId).eq('user_id', userId),
    'recording lookup'
  ) as Array<{ id: string; created_at: string }> | null;
  return (siblings ?? []).filter((r) => r.id !== recordingId);
}

/** The bot runs that made this recording. When its meeting has other recordings too, their bots are left alone. */
export async function botRunsOfRecording(userId: string, recording: RecordingRef): Promise<OwnedRun[]> {
  const out: OwnedRun[] = [];
  for (const meetingId of await meetingIdsOfRecording(userId, recording)) {
    const runs = await botRunsOfMeeting(userId, meetingId);
    if (runs.length === 0) continue;
    const others = await otherRecordings(userId, meetingId, recording.id);
    if (others.length === 0) { out.push(...runs); continue; }
    // A recording row is written moments before its bot run: a run belongs to the newest recording that existed by then.
    const all = [...others, { id: recording.id, created_at: recording.created_at ?? '' }].sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
    for (const run of runs) {
      const owner = [...all].reverse().find((r) => Date.parse(r.created_at) <= Date.parse(run.created_at)) ?? all[0];
      if (owner.id === recording.id) out.push(run);
    }
  }
  return out;
}

const errorClass = (e: unknown): string => {
  const status = /failed: (\d{3})/.exec(e instanceof Error ? e.message : '')?.[1];
  return status ? `HTTP_${status}` : 'NETWORK';
};

/** Null when Recall confirmed the deletion (or no longer knows the bot), else why not. */
async function askRecall(botId: string, stop: boolean): Promise<string | null> {
  try {
    if (stop) await RecallService.stopBot(botId);
    const result = await RecallService.deleteBotMedia(botId);
    // 'in_progress': the bot has not finished, or Recall is still deleting. Confirmed on a later attempt.
    return result === 'in_progress' ? 'IN_PROGRESS' : null;
  } catch (e) {
    return errorClass(e);
  }
}

/**
 * Makes sure the media of these runs will be deleted at Recall. Call it BEFORE deleting our rows; it throws (503) when that
 * cannot be promised.
 */
export async function queueMediaDeletion(runs: OwnedRun[], reason: DeletionReason): Promise<void> {
  if (runs.length === 0) return;
  const rows = runs.map((r) => ({ recall_bot_id: r.recall_bot_id, reason, stop_bot: LIVE_RUN_STATUSES.includes(r.status) }));
  const { error } = await supabaseAdmin.from(TABLE).upsert(rows, { onConflict: 'recall_bot_id', ignoreDuplicates: true });
  if (!error) return;

  console.error(`${TAG} queue unavailable:`, error.message);
  reportAlert('recall_media_delete', 'QUEUE_UNAVAILABLE');
  for (const r of rows) {
    if (await askRecall(r.recall_bot_id, r.stop_bot)) throw new AppError(503, 'RECORDING_DELETE_RETRY', 'The recording could not be deleted everywhere right now. Please try again in a few minutes.');
  }
}

/**
 * The recording is being deleted while its bot run is still open: close the run and its meeting, so that no webhook or
 * reconciler brings the recording back. The leave time is kept for the monthly bot allowance.
 */
export async function closeRunsOfDeletedRecording(runs: OwnedRun[], now: number = Date.now()): Promise<void> {
  for (const run of runs.filter((r) => OPEN_RUN_STATUSES.includes(r.status))) {
    must(
      await supabaseAdmin
        .from('bot_runs')
        .update({
          status: 'cancelled',
          error_code: RECORDING_DELETED_CODE,
          error_message: RECORDING_DELETED_CODE,
          ...(run.joined_at && !run.left_at ? { left_at: new Date(now).toISOString() } : {}),
        })
        .eq('id', run.id)
        .in('status', OPEN_RUN_STATUSES),
      'bot run close'
    );
    must(
      await supabaseAdmin.from('meetings').update({ status: 'cancelled' }).eq('id', run.meeting_id).in('status', OPEN_MEETING_STATUSES),
      'meeting close'
    );
  }
}

/**
 * The text captured live during the meeting, and the live notes made from it, go with the recording. `runs`: botRunsOfRecording.
 * Throws when the database refuses, so that a delete never reports success while this text is still there.
 */
export async function deleteLiveText(userId: string, recording: RecordingRef, runs: OwnedRun[]): Promise<void> {
  for (const meetingId of await meetingIdsOfRecording(userId, recording)) {
    if ((await otherRecordings(userId, meetingId, recording.id)).length === 0) {
      for (const table of ['live_transcripts', 'live_insights']) {
        must(await supabaseAdmin.from(table).delete().eq('meeting_id', meetingId).eq('user_id', userId), `${table} delete`);
      }
      continue;
    }
    // Another recording of the same meeting stays, and so does its text. Notes name no bot: they belong to the latest run before them.
    const all = must(
      await supabaseAdmin.from('bot_runs').select('id, created_at').eq('meeting_id', meetingId).eq('user_id', userId),
      'bot run lookup'
    ) as Array<{ id: string; created_at: string }> | null;
    for (const run of runs.filter((r) => r.meeting_id === meetingId)) {
      must(await supabaseAdmin.from('live_transcripts').delete().eq('bot_run_id', run.id).eq('user_id', userId), 'live_transcripts delete');
      const next = (all ?? []).map((r) => r.created_at).filter((t) => Date.parse(t) > Date.parse(run.created_at)).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
      const notes = supabaseAdmin.from('live_insights').delete().eq('meeting_id', meetingId).eq('user_id', userId).gte('created_at', run.created_at);
      must(await (next ? notes.lt('created_at', next) : notes), 'live_insights delete');
    }
  }
}

/** One pass over the queue (or over the given bots at once). Returns how many deletions Recall confirmed. */
export async function processMediaDeletions(opts: { now?: number; botIds?: string[] } = {}): Promise<number> {
  const now = opts.now ?? Date.now();
  let query = supabaseAdmin.from(TABLE).select('recall_bot_id, stop_bot, attempts').eq('status', 'pending').lte('next_attempt_at', new Date(now).toISOString());
  if (opts.botIds) query = query.in('recall_bot_id', opts.botIds);
  const { data, error } = await query.order('next_attempt_at', { ascending: true }).limit(BATCH);
  if (error) {
    console.error(`${TAG} scan failed:`, error.message);
    reportLoopScanError(LOOP);
    return 0;
  }

  let done = 0;
  for (const row of (data ?? []) as QueueRow[]) {
    const failure = await askRecall(row.recall_bot_id, row.stop_bot);
    const attempts = row.attempts + 1;
    const patch = !failure
      ? { status: 'done', attempts, last_error: null, completed_at: new Date(now).toISOString() }
      : { attempts, last_error: failure, next_attempt_at: new Date(now + Math.min(RETRY_BASE_MS * 2 ** (attempts - 1), RETRY_MAX_MS)).toISOString() };
    const { error: saveError } = await supabaseAdmin.from(TABLE).update(patch).eq('recall_bot_id', row.recall_bot_id).eq('status', 'pending');
    if (saveError) {
      // Stays due. Asking Recall twice is harmless.
      console.error(`${TAG} could not save the result:`, saveError.message);
      reportLoopScanError(LOOP);
      continue;
    }
    if (!failure) done++;
    else if (attempts >= STUCK_AFTER_ATTEMPTS) reportAlert('recall_media_delete', 'RECALL_MEDIA_DELETE_STUCK', { attempts, error: failure });
  }
  if (done > 0) console.log(`${TAG} Recall confirmed ${done} deletion(s)`);
  return done;
}

/** Right after a delete, without making the person wait. The loop is the backstop. */
export function startMediaDeletion(runs: OwnedRun[]): void {
  if (runs.length === 0) return;
  void processMediaDeletions({ botIds: runs.map((r) => r.recall_bot_id) }).catch((e) => console.error(`${TAG} first attempt failed:`, e instanceof Error ? e.message : e));
}

export function startRecallMediaDeletionLoop(): void {
  registerLoop(LOOP, INTERVAL_MS);
  const pass = () => runLoopPass(LOOP, () => processMediaDeletions());
  void pass();
  setInterval(() => void pass(), INTERVAL_MS);
  console.log(`${TAG} loop started`);
}
