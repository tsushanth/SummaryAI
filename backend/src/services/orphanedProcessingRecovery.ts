/**
 * Recovery for recordings whose in-process processing job was killed mid-way
 * (deploy, restart, OOM kill). processRecordingAsync runs inside the Node process, so when the
 * process dies nothing resumes the job and nothing marks it failed: the row stays
 * 'transcribing' / 'summarizing' forever.
 *
 * Every 5 min we look for recordings in a processing state whose updated_at has not moved for
 * ORPHAN_MIN_AGE_MS (the recordings table has an updated_at trigger, so every status change bumps it):
 *   - younger than 24 h and never retried by this mechanism  -> retry ONCE (marker written first)
 *   - already retried, or older than 24 h                    -> mark failed (PROCESSING_INTERRUPTED)
 * Old orphans are never re-processed automatically: that would fire Slack/Notion/webhook
 * integrations long after the meeting.
 *
 * Poison-pill safety (see fly.toml: an OOM-killed recording once looped every 3 min):
 *   - the retry marker (error_code RECOVERY_RETRY_1) is written BEFORE the re-trigger, via a
 *     compare-and-set on updated_at, so a crash during the retry cannot loop and a second
 *     machine cannot double-process;
 *   - at most MAX_ORPHANS_PER_PASS orphans per pass, and at most ONE re-trigger per pass
 *     (triggerProcessing returns immediately and the job runs in the background, so a second
 *     retry would run concurrently with the first);
 *   - a recording whose job is active in this process is never touched;
 *   - a retry is deferred only for a memory reason, never merely because SOME job is running: the finalize
 *     path buffers whole recordings (fly.toml: 2 GB machine), so we allow at most MAX_CONCURRENT_RETRIES
 *     recovery-started retries in flight (1) and no retry while MAX_ACTIVE_JOBS_FOR_RETRY (3) or more jobs of any
 *     kind are active. Before this, `active.size > 0` deferred every retry whenever the process was continuously
 *     busy, so genuine orphans aged past the 3 h STUCK_RECORDINGS invariant and raised pipeline_invariant.
 */

import { supabaseAdmin } from '../lib/supabase.js';
import { triggerProcessing, getActiveProcessingIds } from './processingService.js';
import { reportRecordingFailure, reportRecordingRetry } from '../lib/recordingFailure.js';
import { registerLoop, runLoopPass, reportLoopScanError } from '../lib/loopMonitor.js';
import { reportAlert } from '../lib/alerts.js';

export const ORPHAN_SCAN_INTERVAL_MS = 5 * 60 * 1000;   // 5 min
export const ORPHAN_MIN_AGE_MS       = 45 * 60 * 1000;  // legit processing takes minutes, even for multi-hour audio
export const ORPHAN_MAX_RETRY_AGE_MS = 24 * 60 * 60 * 1000;
export const MAX_ORPHANS_PER_PASS    = 2;
/** Recovery-started retries allowed to run at once in this process (each buffers a whole recording in memory). */
export const MAX_CONCURRENT_RETRIES  = 1;
/** Retries wait while this many jobs (any kind) are already active, to protect the 2 GB machine. */
export const MAX_ACTIVE_JOBS_FOR_RETRY = 3;
export const RETRY_MARKER_PREFIX     = 'RECOVERY_RETRY_';
export const RETRY_MARKER            = `${RETRY_MARKER_PREFIX}1`;
export const INTERRUPTED_CODE        = 'PROCESSING_INTERRUPTED';
export const INTERRUPTED_MESSAGE     = 'Processing was interrupted by a server restart. Tap retry to process it again.';
const ORPHAN_STATUSES = ['transcribing', 'summarizing', 'transcribed', 'uploaded'];
const TAG = '[OrphanRecovery]';

// Recordings this mechanism re-triggered; pruned against the live active set on every pass.
const retriesInFlight = new Set<string>();

interface OrphanRow {
  id: string;
  user_id: string;
  status: string;
  source: string | null;
  duration_seconds: number | null;
  error_code: string | null;
  created_at: string;
  updated_at: string;
}

const short = (id: string) => id.slice(0, 8);
const meta = (r: OrphanRow) => ({ userId: r.user_id, source: r.source, durationSeconds: r.duration_seconds, stage: r.status });

export async function recoverOrphanedProcessing(now: number = Date.now()): Promise<void> {
  const cutoffIso = new Date(now - ORPHAN_MIN_AGE_MS).toISOString();
  const { data, error } = await supabaseAdmin
    .from('recordings')
    .select('id, user_id, status, source, duration_seconds, error_code, created_at, updated_at')
    .in('status', ORPHAN_STATUSES)
    .lt('updated_at', cutoffIso)
    .not('file_path', 'is', null)
    .neq('file_path', '')
    .order('updated_at', { ascending: true })
    .limit(MAX_ORPHANS_PER_PASS * 5);
  if (error) {
    console.error(`${TAG} scan failed:`, error.message);
    reportLoopScanError('OrphanRecovery');
    return;
  }
  if (!data?.length) return;

  const active = getActiveProcessingIds();
  for (const id of retriesInFlight) if (!active.has(id)) retriesInFlight.delete(id);
  let handled = 0;

  for (const r of data as OrphanRow[]) {
    if (handled >= MAX_ORPHANS_PER_PASS) break;
    const ageMin = Math.round((now - new Date(r.updated_at).getTime()) / 60000);
    const createdAgeMs = now - new Date(r.created_at).getTime();
    const tag = `recording=${short(r.id)} status=${r.status} idle_min=${ageMin}`;

    if (active.has(r.id)) {
      console.log(`${TAG} ${tag} decision=skip_active_in_process`);
      continue;
    }

    const alreadyRetried = (r.error_code ?? '').startsWith(RETRY_MARKER_PREFIX);
    const canRetry = createdAgeMs < ORPHAN_MAX_RETRY_AGE_MS && !alreadyRetried;

    try {
      if (canRetry) {
        // One re-trigger per pass. This recording itself is not active (checked above); other unrelated jobs
        // do not block it, only the memory caps do.
        if (retriesInFlight.size >= MAX_CONCURRENT_RETRIES || active.size >= MAX_ACTIVE_JOBS_FOR_RETRY) {
          console.log(`${TAG} ${tag} decision=defer_retry_capacity retries_in_flight=${retriesInFlight.size} active=${active.size}`);
          continue;
        }
        handled++;
        // Claim + write the retry marker BEFORE re-triggering (compare-and-set on updated_at).
        const claimed = await claim(r, { status: 'uploaded', error_code: RETRY_MARKER, error_message: null });
        if (!claimed) {
          console.log(`${TAG} ${tag} decision=skip_claim_lost`);
          continue;
        }
        await supabaseAdmin.from('transcripts').delete().eq('recording_id', r.id);
        await supabaseAdmin.from('summaries').delete().eq('recording_id', r.id);
        console.log(`${TAG} ${tag} decision=retry marker=${RETRY_MARKER}`);
        reportRecordingRetry(meta(r));
        retriesInFlight.add(r.id);
        try {
          await triggerProcessing(r.id, r.user_id);
        } catch (e) {
          retriesInFlight.delete(r.id);
          throw e;
        }
        break; // one re-trigger per pass
      }

      handled++;
      const claimed = await claim(r, {
        status: 'failed',
        error_code: INTERRUPTED_CODE,
        error_message: INTERRUPTED_MESSAGE,
      });
      if (!claimed) {
        console.log(`${TAG} ${tag} decision=skip_claim_lost`);
        continue;
      }
      console.log(`${TAG} ${tag} decision=mark_failed reason=${alreadyRetried ? 'already_retried' : 'older_than_24h'}`);
      reportRecordingFailure(INTERRUPTED_CODE, meta(r));
    } catch (e: any) {
      console.error(`${TAG} ${tag} decision=error message=${e?.message || e}`);
      reportAlert('recording_recovery_failed', 'ORPHAN_RECOVERY_ERROR', { loop: 'OrphanRecovery' });
    }
  }
}

/** Compare-and-set: only succeeds if the row still has the status and updated_at we saw. */
async function claim(r: OrphanRow, patch: Record<string, unknown>): Promise<boolean> {
  const { data, error } = await supabaseAdmin
    .from('recordings')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', r.id)
    .eq('status', r.status)
    .eq('updated_at', r.updated_at)
    .select('id');
  if (error) {
    console.error(`${TAG} recording=${short(r.id)} claim failed: ${error.message}`);
    return false;
  }
  return Array.isArray(data) && data.length > 0;
}

export function startOrphanedProcessingRecoveryLoop(): void {
  registerLoop('OrphanRecovery', ORPHAN_SCAN_INTERVAL_MS);
  void runLoopPass('OrphanRecovery', recoverOrphanedProcessing);
  setInterval(() => {
    void runLoopPass('OrphanRecovery', recoverOrphanedProcessing);
  }, ORPHAN_SCAN_INTERVAL_MS);
  console.log(`${TAG} loop started (interval=${ORPHAN_SCAN_INTERVAL_MS / 1000}s, min_idle=${ORPHAN_MIN_AGE_MS / 60000}min, max_per_pass=${MAX_ORPHANS_PER_PASS})`);
}
