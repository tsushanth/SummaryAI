/**
 * Fallback recovery for meetings where the Recall `bot.status_change` webhook
 * subscription is missing or pointing at a stale URL. Without those events,
 * `bot_runs.status` stays at `joining` forever and recordings never advance
 * past `status=pending` — even though we DO have all the live transcript
 * segments stored from the (separately-subscribed) transcript webhook.
 *
 * This service runs every 5 min and stitches `live_transcripts` directly into
 * the `transcripts` table for any recording that's been pending too long,
 * marking it `completed` so the iOS / Android clients can show the full
 * transcript via the normal `/recordings/:id?include=transcript` path.
 */

import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from '../lib/supabase.js';
import { finalizeBotRecording, RecallService } from './recallService.js';
import { failNeverRecordedRun, type FailableRun } from './botFailure.js';
import { neverRecordedOutcome, finishedRecordingOutcome } from '../lib/recallStatus.js';
import { reportRecordingFailureById, botFailureCode } from '../lib/recordingFailure.js';
import type { BotRun, Meeting } from '../types/meetings.js';
import { registerLoop, runLoopPass, reportLoopScanError } from '../lib/loopMonitor.js';
import { reportAlert } from '../lib/alerts.js';
import { stitchedLanguage } from '../lib/transcriptionLanguage.js';
import { liveTranscriptIsIncomplete, parseFallbackState } from '../lib/liveSttFallback.js';
import { inc } from '../lib/liveSttMetrics.js';
import { getLatestRunInfo } from './meetingLanguage.js';

const SCAN_INTERVAL_MS = 5 * 60 * 1000;        // 5 min
const MIN_AGE_MS       = 10 * 60 * 1000;       // only touch recordings >10 min old
const PAGE_SIZE        = 500;
const TAG              = '[StuckRecovery]';

// --- bot_runs stuck at `processing` (call_ended/done fired, but the
// `recording.done` / `audio_mixed.done` webhook that finalizes the
// recording never arrived) --------------------------------------------
const BOT_RUN_SCAN_INTERVAL_MS = 3 * 60 * 1000;  // 3 min
const BOT_RUN_MIN_AGE_MS       = 3 * 60 * 1000;  // only touch runs >3 min stale
const BOT_RUN_TAG              = '[BotRecordingReconciler]';

interface LiveSegmentRow {
  segment_text: string | null;
  speaker_name: string | null;
  speaker_id:   string | null;
  is_host:      boolean | null;
  start_timestamp: number | null;
  end_timestamp:   number | null;
}

interface OutSegment {
  id: string;
  speaker_label: string;
  speaker_index: number;
  text: string;
  start_time: number;
  end_time: number;
  confidence: number;
}

export async function fetchAllFinalizedSegments(meetingId: string): Promise<LiveSegmentRow[]> {
  const out: LiveSegmentRow[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await supabaseAdmin
      .from('live_transcripts')
      .select('segment_text, speaker_name, speaker_id, is_host, start_timestamp, end_timestamp')
      .eq('meeting_id', meetingId)
      .eq('is_partial', false)
      .eq('shadow', false)
      .order('start_timestamp', { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);
    if (error) throw error;
    if (!data || data.length === 0) break;
    out.push(...(data as LiveSegmentRow[]));
    if (data.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }
  return out;
}

export function stitchSegments(rows: LiveSegmentRow[]): {
  fullText: string;
  segments: OutSegment[];
  wordCount: number;
  speakerCount: number;
  durationSec: number;
} {
  const speakerMap = new Map<string, number>();
  const segments: OutSegment[] = [];
  const textParts: string[] = [];
  let lastSpeaker: string | null = null;

  for (const r of rows) {
    const text = (r.segment_text ?? '').trim();
    if (!text) continue;
    const speaker = r.speaker_name ?? `Speaker ${r.speaker_id ?? 'unknown'}`;
    if (!speakerMap.has(speaker)) speakerMap.set(speaker, speakerMap.size);
    const speakerIndex = speakerMap.get(speaker)!;

    segments.push({
      id: randomUUID(),
      speaker_label: speaker,
      speaker_index: speakerIndex,
      text,
      start_time: Number(r.start_timestamp ?? 0),
      end_time: Number(r.end_timestamp ?? 0),
      confidence: 1.0,
    });

    if (speaker !== lastSpeaker) {
      textParts.push(`\n\n${speaker}: ${text}`);
      lastSpeaker = speaker;
    } else {
      textParts.push(` ${text}`);
    }
  }

  const fullText = textParts.join('').trim();
  const wordCount = segments.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0);
  const durationSec = segments.length ? Math.round(segments[segments.length - 1].end_time) : 0;

  return { fullText, segments, wordCount, speakerCount: speakerMap.size, durationSec };
}

/**
 * Stitch live_transcripts into a transcripts row + mark the recording complete.
 * Idempotent: if a transcript already exists for this recording, only the
 * recording status is touched.
 */
export async function stitchStuckRecording(
  recordingId: string,
  meetingId: string
): Promise<{ stitched: boolean; reason?: string; wordCount?: number; speakerCount?: number; durationSec?: number }> {
  const { data: existing } = await supabaseAdmin
    .from('transcripts')
    .select('id')
    .eq('recording_id', recordingId)
    .maybeSingle();

  if (existing) {
    await supabaseAdmin
      .from('recordings')
      .update({ status: 'completed', processed_at: new Date().toISOString(), updated_at: new Date().toISOString() })
      .eq('id', recordingId);
    return { stitched: false, reason: 'transcript_exists' };
  }

  const rows = await fetchAllFinalizedSegments(meetingId);
  if (!rows.length) return { stitched: false, reason: 'no_live_segments' };

  const result = stitchSegments(rows);
  if (!result.segments.length) return { stitched: false, reason: 'no_segments_after_stitch' };

  // Which live source produced these rows. 'soniox' = the live-stt path (shadow runs stay recall_realtime: Recall is the source).
  // getLatestRunInfo never throws and tolerates databases without migrations 026/027/030 (a label must not block a stitch).
  const runInfo = await getLatestRunInfo(meetingId);
  const liveProvider = runInfo?.live_stt_provider ?? null;
  const fromSoniox = liveProvider === 'soniox';
  const fallbackState = fromSoniox ? parseFallbackState(runInfo?.live_stt_fallback) : null;
  if (liveTranscriptIsIncomplete(fallbackState)) {
    // The live stream had an outage: these rows have a hole. Do not save them as the transcript; the final pass reads the recording.
    inc('live_stt_stitch_skipped_incomplete');
    return { stitched: false, reason: 'live_incomplete' };
  }
  const fromRecallFallback = fallbackState?.mode === 'recall';

  const transcriptId = randomUUID();
  const { error: insErr } = await supabaseAdmin
    .from('transcripts')
    .insert({
      id: transcriptId,
      recording_id: recordingId,
      full_text: result.fullText,
      segments: result.segments,
      word_count: result.wordCount,
      speaker_count: result.speakerCount,
      language: stitchedLanguage({
        explicit: runInfo?.transcription_language,
        provider: liveProvider,
        fullText: result.fullText,
        recallAutoDetect: process.env.RECALL_AUTO_LANGUAGE === 'detect',
      }),
      transcription_provider: fromRecallFallback ? 'soniox_recall_fallback' : fromSoniox ? 'soniox_realtime' : 'recall_realtime',
      transcription_model: fromRecallFallback ? 'soniox_then_recall_streaming' : fromSoniox ? 'soniox_streaming' : 'recall_streaming',
    });
  if (insErr) throw new Error(`transcript insert failed: ${insErr.message}`);

  const { error: updErr } = await supabaseAdmin
    .from('recordings')
    .update({
      status: 'completed',
      word_count: result.wordCount,
      speaker_count: result.speakerCount,
      duration_seconds: result.durationSec,
      processed_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    .eq('id', recordingId);
  if (updErr) throw new Error(`recording update failed: ${updErr.message}`);

  console.log(
    `${TAG} stitched recording=${recordingId.slice(0, 8)} meeting=${meetingId.slice(0, 8)} ` +
    `words=${result.wordCount} speakers=${result.speakerCount} dur=${result.durationSec}s`
  );

  return {
    stitched: true,
    wordCount: result.wordCount,
    speakerCount: result.speakerCount,
    durationSec: result.durationSec,
  };
}

async function scanAndRecover(): Promise<void> {
  const cutoffIso = new Date(Date.now() - MIN_AGE_MS).toISOString();
  const { data: stuck, error } = await supabaseAdmin
    .from('recordings')
    .select('id, meeting_id, created_at')
    .eq('status', 'pending')
    .eq('source', 'meeting_bot')
    .not('meeting_id', 'is', null)
    .lt('created_at', cutoffIso)
    .limit(50);
  if (error) {
    console.error(`${TAG} scan failed:`, error.message);
    reportLoopScanError('StuckRecovery');
    return;
  }
  if (!stuck?.length) return;

  console.log(`${TAG} scanning ${stuck.length} stuck recording(s)`);
  for (const r of stuck) {
    try {
      await stitchStuckRecording(r.id, r.meeting_id as string);
    } catch (e: any) {
      console.error(`${TAG} recover failed for ${r.id.slice(0, 8)}: ${e?.message || e}`);
      reportAlert('recording_recovery_failed', 'LIVE_TRANSCRIPT_STITCH_FAILED', { loop: 'StuckRecovery' });
    }
  }
}

export function startStuckMeetingRecoveryLoop(): void {
  // Run once on boot then every 5 min.
  registerLoop('StuckRecovery', SCAN_INTERVAL_MS);
  void runLoopPass('StuckRecovery', scanAndRecover);
  setInterval(() => {
    void runLoopPass('StuckRecovery', scanAndRecover);
  }, SCAN_INTERVAL_MS);
  console.log(`${TAG} loop started (interval=${SCAN_INTERVAL_MS / 1000}s, min_age=${MIN_AGE_MS / 1000}s)`);
}

/**
 * Mark a bot run + meeting + its pending recording as failed. Mirrors
 * webhooks.ts's markBotFailed so a reconciled failure is just as visible
 * (error_message populated, not silently stuck) as a webhook-driven one.
 */
async function markBotRunFailed(
  botRun: BotRun,
  meeting: Meeting,
  errorMessage: string
): Promise<void> {
  await supabaseAdmin
    .from('bot_runs')
    .update({ status: 'failed', error_message: errorMessage })
    .eq('id', botRun.id);

  await supabaseAdmin
    .from('meetings')
    .update({ status: 'failed', error_message: errorMessage })
    .eq('id', meeting.id);

  if (meeting.recording_id) {
    await supabaseAdmin
      .from('recordings')
      .update({ status: 'failed', error_message: errorMessage })
      .eq('id', meeting.recording_id);
    reportRecordingFailureById(meeting.recording_id, botFailureCode(errorMessage));
  }
}

/**
 * Errors from `finalizeBotRecording` that will fail identically on every
 * retry, because they're about the recording's fixed content, not a
 * transient network/service blip. Retrying these forever just re-downloads
 * the whole recording from Recall each scan for no benefit.
 */
function isPermanentUploadError(message: string): boolean {
  return /exceeded the maximum allowed size/i.test(message);
}

/**
 * Ask Recall what the bot actually did. When it is finished and never recorded (typically never admitted from the waiting room),
 * close the run, meeting and pending recording as failed. Returns false, changing nothing, in every other case.
 */
async function closeIfNeverRecorded(
  run: FailableRun & { recall_bot_id: string },
  meeting: { id: string; recording_id?: string | null }
): Promise<boolean> {
  const outcome = neverRecordedOutcome(await RecallService.getBot(run.recall_bot_id));
  if (!outcome) return false;
  await failNeverRecordedRun(run, meeting, outcome.code);
  console.log(`${BOT_RUN_TAG} bot_run=${run.id.slice(0, 8)} never recorded (${outcome.code}); marked failed`);
  return true;
}

/** A finished run whose recording row has been gone this long will never be stored. */
export const RECORDING_GONE_MS = 24 * 60 * 60 * 1000;
export const RECORDING_GONE_CODE = 'recording_gone';

/**
 * The bot is finished and the meeting has no recording row: the bot never recorded (closed as failed, at once), or the person
 * deleted the recording before it was stored. The second kind stayed 'processing' forever; after a day the run is closed as
 * cancelled. Recall may still hold the media: that is left alone here, only a person's delete removes media
 * (recallMediaDeletion.ts). Runs deleted since then are closed by the delete itself and never get here.
 */
async function closeRunWithoutRecording(run: BotRun, meeting: Meeting): Promise<void> {
  try {
    if (await closeIfNeverRecorded(run, meeting)) return;
  } catch (e) {
    // Recall no longer knows the bot: nothing more to learn. Any other failure is retried on the next scan.
    if (!/Recall API error: 404/.test(e instanceof Error ? e.message : '')) throw e;
  }
  if (Date.now() - Date.parse(run.updated_at) < RECORDING_GONE_MS) return;

  // The meeting first: the run is what the next scan looks for, so a failure in between is picked up again.
  const { error: meetingError } = await supabaseAdmin.from('meetings').update({ status: 'cancelled' }).eq('id', meeting.id).in('status', OPEN_MEETING_STATUSES);
  if (meetingError) throw new Error(`could not close the meeting: ${meetingError.message}`);
  const { error } = await supabaseAdmin
    .from('bot_runs')
    .update({ status: 'cancelled', error_code: RECORDING_GONE_CODE, error_message: RECORDING_GONE_CODE })
    .eq('id', run.id)
    .eq('status', 'processing'); // never overwrite a status a late webhook just set
  if (error) throw new Error(`could not close the bot run: ${error.message}`);
  console.log(`${BOT_RUN_TAG} bot_run=${run.id.slice(0, 8)} closed: its recording no longer exists`);
}

/**
 * Find bot_runs that reached a terminal Recall state (`call_ended`/`done` —
 * i.e. `status: 'processing'`) more than BOT_RUN_MIN_AGE_MS ago, whose
 * linked recording is still `uploading` with no file_path. This is the
 * actual root-cause backstop: today, the ONLY thing that ever advances a
 * bot recording out of `uploading` is the inbound `recording.done` /
 * `audio_mixed.done` webhook from Recall. If that specific event is dropped
 * or never subscribed (distinct from the `bot.*` lifecycle events, which
 * can arrive fine — see the meetings.status='bot_left' update), the
 * recording is stuck forever with no error ever recorded. Recall's
 * `GET /bot/:id` reliably has the finished media at this point (verified:
 * `status_changes` includes `recording_done` and `done`, and
 * `media_shortcuts` already has a `download_url`), so we just poll for it
 * directly instead of waiting on a webhook that may never come.
 *
 * Runs whose recording is still `pending` (or that have none) never got as far as recording; those are closed as failed once
 * Recall confirms it (closeIfNeverRecorded).
 */
export async function reconcileStuckBotRecordings(): Promise<void> {
  const cutoffIso = new Date(Date.now() - BOT_RUN_MIN_AGE_MS).toISOString();

  const { data: stuckRuns, error } = await supabaseAdmin
    .from('bot_runs')
    .select('*')
    .eq('status', 'processing')
    .lt('updated_at', cutoffIso)
    .limit(50);

  if (error) {
    console.error(`${BOT_RUN_TAG} scan failed:`, error.message);
    reportLoopScanError('BotRecordingReconciler');
    return;
  }
  if (!stuckRuns?.length) return;

  console.log(`${BOT_RUN_TAG} scanning ${stuckRuns.length} bot run(s) stuck in 'processing'`);

  for (const botRun of stuckRuns as BotRun[]) {
    try {
      const { data: meeting, error: meetingError } = await supabaseAdmin
        .from('meetings')
        .select('*')
        .eq('id', botRun.meeting_id)
        .single();

      if (meetingError || !meeting) {
        console.error(`${BOT_RUN_TAG} meeting not found for bot run ${botRun.id}`);
        continue;
      }

      const typedMeeting = meeting as Meeting;

      if (!typedMeeting.recording_id) {
        await closeRunWithoutRecording(botRun, typedMeeting);
        continue;
      }

      const { data: recording, error: recordingError } = await supabaseAdmin
        .from('recordings')
        .select('id, status, file_path')
        .eq('id', typedMeeting.recording_id)
        .single();

      if (recordingError || !recording) {
        continue;
      }

      if (recording.status === 'pending' && !recording.file_path) {
        await closeIfNeverRecorded(botRun, typedMeeting);
        continue;
      }

      // Already finalized (webhook arrived late, or a previous reconcile
      // pass already handled it) or not the failure mode we handle here.
      if (recording.status !== 'uploading' || recording.file_path) {
        continue;
      }

      console.log(`${BOT_RUN_TAG} recovering bot_run=${botRun.id.slice(0, 8)} recording=${recording.id.slice(0, 8)} (recording.done webhook never arrived)`);

      const result = await finalizeBotRecording(botRun, typedMeeting);

      if (result.outcome === 'deleted') {
        console.log(`${BOT_RUN_TAG} recording of bot_run=${botRun.id.slice(0, 8)} was deleted meanwhile; nothing stored`);
      } else if (result.outcome === 'no_media') {
        await markBotRunFailed(botRun, typedMeeting, 'No recording URL available (reconciled after missing webhook)');
        console.error(`${BOT_RUN_TAG} no media available for bot_run=${botRun.id.slice(0, 8)}`);
      } else {
        console.log(`${BOT_RUN_TAG} recovered recording=${result.recordingId} for bot_run=${botRun.id.slice(0, 8)}`);
      }
    } catch (e: any) {
      const message = e?.message || String(e);
      console.error(`${BOT_RUN_TAG} recover failed for bot_run=${botRun.id.slice(0, 8)}: ${message}`);
      // Left in 'processing' for the next scan, so without this a recording that can never be finalized retries silently forever.
      reportAlert('recording_recovery_failed', isPermanentUploadError(message) ? 'BOT_RECORDING_TOO_LARGE' : 'BOT_FINALIZE_FAILED', { loop: 'BotRecordingReconciler' });

      if (isPermanentUploadError(message)) {
        // Retrying this would just re-download the whole recording from
        // Recall and hit the same rejection every scan forever, so stop
        // digging instead of leaving status as 'processing' and (per below)
        // treating it as transient.
        const meetingForFailure = (await supabaseAdmin
          .from('meetings')
          .select('*')
          .eq('id', botRun.meeting_id)
          .single()).data as Meeting | null;
        if (meetingForFailure) {
          await markBotRunFailed(botRun, meetingForFailure, `Recording could not be stored: ${message}`);
        }
      }
      // Otherwise leave status as 'processing' so the next scan retries;
      // bot_runs has no separate retry counter here, so we log loudly
      // instead of marking it failed on a single transient error (network
      // blip, S3 hiccup, etc).
    }
  }
}

/** A run in a live status this long without any change is checked against Recall (its status webhooks may be lost). */
export const SILENT_BOT_RUN_MS = 20 * 60 * 1000;
/** Older runs are left to expireStaleBotRuns: Recall's media is gone by then anyway. */
export const SILENT_BOT_RUN_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const LIVE_RUN_STATUSES = ['pending', 'joining', 'in_call', 'recording'];

/**
 * Recall's status webhooks are the only thing that moves a run out of pending/joining/in_call/recording. When they are lost
 * (stale webhook endpoint in May-June 2026: 7 bots recorded meetings that were never stored), the run used to wait 24 h and
 * then be failed with STATUS_NEVER_REPORTED, recording and all. Instead, after SILENT_BOT_RUN_MS of silence, ask Recall:
 * - finished after recording: the run goes to `processing` and its pending recording to `uploading`, so
 *   reconcileStuckBotRecordings stores it on its next pass, exactly as when only recording.done was lost;
 * - finished without recording: failed with Recall's reason (closeIfNeverRecorded);
 * - still running, or Recall does not know the bot: left alone.
 * Returns the number of runs moved on.
 */
export async function reconcileSilentBotRuns(now: number = Date.now()): Promise<number> {
  const { data: silent, error } = await supabaseAdmin
    .from('bot_runs')
    .select('id, meeting_id, recall_bot_id, created_at, joined_at, left_at')
    .in('status', LIVE_RUN_STATUSES)
    .lt('updated_at', new Date(now - SILENT_BOT_RUN_MS).toISOString())
    .gte('created_at', new Date(now - SILENT_BOT_RUN_MAX_AGE_MS).toISOString())
    .limit(50);
  if (error) {
    console.error(`${BOT_RUN_TAG} silent run scan failed:`, error.message);
    reportLoopScanError('BotRecordingReconciler');
    return 0;
  }

  let moved = 0;
  for (const run of (silent ?? []) as Array<FailableRun & { recall_bot_id: string | null; joined_at: string | null; left_at: string | null }>) {
    if (!run.recall_bot_id) continue;
    try {
      const bot = await RecallService.getBot(run.recall_bot_id);
      const recorded = finishedRecordingOutcome(bot);
      if (!recorded) {
        const outcome = neverRecordedOutcome(bot);
        if (!outcome) continue; // still running
        const { data: meeting } = await supabaseAdmin.from('meetings').select('id, recording_id').eq('id', run.meeting_id).maybeSingle();
        await failNeverRecordedRun(run, (meeting as { id: string; recording_id: string | null } | null) ?? { id: run.meeting_id }, outcome.code);
        console.log(`${BOT_RUN_TAG} bot_run=${run.id.slice(0, 8)} never recorded (${outcome.code}); marked failed (no status webhook)`);
        moved++;
        continue;
      }

      // The recording first: reconcileStuckBotRecordings only finalizes a run whose recording is `uploading`.
      const { data: meeting } = await supabaseAdmin.from('meetings').select('id, recording_id').eq('id', run.meeting_id).maybeSingle();
      const recordingId = (meeting as { recording_id: string | null } | null)?.recording_id;
      if (recordingId) {
        const { error: recError } = await supabaseAdmin.from('recordings').update({ status: 'uploading' }).eq('id', recordingId).eq('status', 'pending');
        if (recError) throw new Error(`could not mark the recording uploading: ${recError.message}`);
      }
      const { error: meetingError } = await supabaseAdmin
        .from('meetings').update({ status: 'bot_left' }).eq('id', run.meeting_id).in('status', OPEN_MEETING_STATUSES);
      if (meetingError) throw new Error(`could not update the meeting: ${meetingError.message}`);
      const { error: runError } = await supabaseAdmin
        .from('bot_runs')
        .update({
          status: 'processing',
          recall_status: 'done',
          joined_at: run.joined_at ?? recorded.joinedAt,
          left_at: run.left_at ?? recorded.leftAt,
        })
        .eq('id', run.id)
        .in('status', LIVE_RUN_STATUSES); // never overwrite a status a late webhook just set
      if (runError) throw new Error(`could not update the bot run: ${runError.message}`);
      reportAlert('bot_webhook_missed', 'BOT_STATUS_WEBHOOK_MISSED', { loop: 'BotRecordingReconciler' });
      console.log(`${BOT_RUN_TAG} bot_run=${run.id.slice(0, 8)} finished at Recall with a recording but no status webhook arrived; queued for storing`);
      moved++;
    } catch (e: any) {
      // Recall no longer knows the bot: expireStaleBotRuns closes it after 24 h. Anything else is retried on the next scan.
      const message = e?.message || String(e);
      if (/Recall API error: 404/.test(message)) continue;
      console.error(`${BOT_RUN_TAG} silent run check failed for bot_run=${run.id.slice(0, 8)}: ${message}`);
    }
  }
  if (moved) console.log(`${BOT_RUN_TAG} moved ${moved} silent bot run(s) on from Recall's own status`);
  return moved;
}

/** A bot run still pending/joining this long after its last update will never get a status webhook. */
export const STALE_BOT_RUN_MS = 24 * 60 * 60 * 1000;

/**
 * Close out bot_runs left in `pending`/`joining` for 24 h+. Recall's status webhooks (bot.joining_call, in_call_recording,
 * call_ended, ...) are the only thing that advances a run; when they were missed (stale webhook subscription, May-June
 * 2026) the row stayed `joining` forever, kept the BOT_NEVER_JOINED invariant firing, and misled anyone reading bot_runs.
 * `completed` when the meeting's recording did complete (the live-transcript stitcher finished it). Otherwise, if Recall
 * confirms the bot never recorded, the run, meeting and pending recording are failed with Recall's reason. In every other case
 * only the bot_runs row is touched here (`failed` with a distinct error_code); closeMeetingsOfClosedRuns then closes the meeting.
 */
export async function expireStaleBotRuns(): Promise<number> {
  const cutoffIso = new Date(Date.now() - STALE_BOT_RUN_MS).toISOString();
  const { data: stale, error } = await supabaseAdmin
    .from('bot_runs')
    .select('id, meeting_id, recall_bot_id, created_at')
    .in('status', ['pending', 'joining'])
    .lt('updated_at', cutoffIso)
    .limit(50);
  if (error) {
    console.error(`${BOT_RUN_TAG} stale scan failed:`, error.message);
    reportLoopScanError('BotRecordingReconciler');
    return 0;
  }
  if (!stale?.length) return 0;

  let closed = 0;
  for (const run of stale as Array<FailableRun & { recall_bot_id: string }>) {
    let recordingDone = false;
    const { data: meeting } = await supabaseAdmin.from('meetings').select('recording_id').eq('id', run.meeting_id).maybeSingle();
    const recordingId = (meeting as { recording_id: string | null } | null)?.recording_id;
    if (recordingId) {
      const { data: rec } = await supabaseAdmin.from('recordings').select('status').eq('id', recordingId).maybeSingle();
      recordingDone = (rec as { status: string } | null)?.status === 'completed';
    }
    if (!recordingDone) {
      try {
        if (await closeIfNeverRecorded(run, { id: run.meeting_id, recording_id: recordingId })) {
          closed++;
          continue;
        }
      } catch (e: any) {
        // Recall unreachable or the bot is gone: fall through and close the run row alone, as before.
        console.warn(`${BOT_RUN_TAG} outcome check failed for bot_run=${run.id.slice(0, 8)}: ${e?.message || e}`);
      }
    }
    const patch = recordingDone
      ? { status: 'completed' }
      : { status: 'failed', error_code: 'STATUS_NEVER_REPORTED', error_message: 'No bot status was reported within 24 hours' };
    const { error: updErr } = await supabaseAdmin
      .from('bot_runs')
      .update(patch)
      .eq('id', run.id)
      .in('status', ['pending', 'joining']); // never overwrite a status a late webhook just set
    if (updErr) {
      console.error(`${BOT_RUN_TAG} stale close failed for bot_run=${run.id.slice(0, 8)}: ${updErr.message}`);
      continue;
    }
    closed++;
  }
  if (closed) console.log(`${BOT_RUN_TAG} closed ${closed} stale pending/joining bot run(s)`);
  return closed;
}

/** Meeting statuses that mean "a bot is still working on this". */
const OPEN_MEETING_STATUSES = ['bot_joining', 'bot_in_meeting', 'bot_left'];
/** A meeting this long without a change is no longer waiting for a late webhook. */
export const STALE_MEETING_MS = 24 * 60 * 60 * 1000;

/**
 * Close meetings left open after their bot run closed. Several paths close only the run (expireStaleBotRuns, a missed
 * webhook), which left the meeting "joining" for months. The newest run decides; a meeting with a run still open, or with
 * none, is left alone. Recordings are not touched: the live-transcript stitcher may still complete them.
 */
export async function closeMeetingsOfClosedRuns(now: number = Date.now()): Promise<number> {
  const { data: open, error } = await supabaseAdmin
    .from('meetings')
    .select('id')
    .in('status', OPEN_MEETING_STATUSES)
    .lt('updated_at', new Date(now - STALE_MEETING_MS).toISOString())
    .limit(50);
  if (error) {
    console.error(`${BOT_RUN_TAG} open meeting scan failed:`, error.message);
    reportLoopScanError('BotRecordingReconciler');
    return 0;
  }
  let closed = 0;
  for (const meeting of (open ?? []) as Array<{ id: string }>) {
    const { data: run, error: runError } = await supabaseAdmin
      .from('bot_runs')
      .select('status, error_code, error_message')
      .eq('meeting_id', meeting.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const latest = run as { status: string; error_code: string | null; error_message: string | null } | null;
    if (runError || !latest || (latest.status !== 'completed' && latest.status !== 'failed')) continue;
    const patch = latest.status === 'completed'
      ? { status: 'completed' }
      : { status: 'failed', error_message: latest.error_code || latest.error_message || 'bot_failed' };
    const { data: updated, error: updErr } = await supabaseAdmin
      .from('meetings')
      .update(patch)
      .eq('id', meeting.id)
      .in('status', OPEN_MEETING_STATUSES) // never overwrite a status a late webhook just set
      .select('id');
    if (updErr) {
      console.error(`${BOT_RUN_TAG} could not close meeting ${meeting.id.slice(0, 8)}: ${updErr.message}`);
      reportLoopScanError('BotRecordingReconciler');
      continue;
    }
    if (updated?.length) closed++;
  }
  if (closed) console.log(`${BOT_RUN_TAG} closed ${closed} meeting(s) whose bot run had already closed`);
  return closed;
}

async function reconcilePass(): Promise<void> {
  await reconcileSilentBotRuns();
  await reconcileStuckBotRecordings();
  await expireStaleBotRuns();
  await closeMeetingsOfClosedRuns();
}

export function startBotRecordingReconcilerLoop(): void {
  registerLoop('BotRecordingReconciler', BOT_RUN_SCAN_INTERVAL_MS);
  void runLoopPass('BotRecordingReconciler', reconcilePass);
  setInterval(() => {
    void runLoopPass('BotRecordingReconciler', reconcilePass);
  }, BOT_RUN_SCAN_INTERVAL_MS);
  console.log(`${BOT_RUN_TAG} loop started (interval=${BOT_RUN_SCAN_INTERVAL_MS / 1000}s, min_age=${BOT_RUN_MIN_AGE_MS / 1000}s)`);
}
