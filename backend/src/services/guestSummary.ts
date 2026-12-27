/**
 * Guest first summary (owner 2026-12-27: "First summary BEFORE sign-up: a guest upload with limits").
 *
 * A fresh install may upload ONE recording before it has an account and get its summary. The rules live here, on the
 * server, not only in the app:
 *  - one per device, ever: guest_uploads.device_hash is unique (sha256 of the app's sha256 of the Android ID). A guest
 *    attempt that produced no summary (too short, no speech, failed, never uploaded) may be retried, at most
 *    GUEST_MAX_ATTEMPTS times in all;
 *  - per IP: at most GUEST_MAX_PER_IP_PER_DAY guest attempts per 24 h (device ids can be made up; IPs less easily);
 *  - in all: at most GUEST_MAX_PER_DAY guest attempts per 24 h (cost backstop);
 *  - size: at most GUEST_MAX_SECONDS long and GUEST_MAX_MB large, and at least the summary minimum (30 s): a clip the
 *    server would not summarize is refused before it uses the device's one try.
 *  - 24 h: the guest recording, transcript and summary are deleted GUEST_TTL_HOURS after the attempt unless the person
 *    signs up and claims it (sweepExpiredGuests, every 30 min); claiming moves the recording and its files to the account.
 *
 * Guest recordings are owned by one internal account (the "holder", an @example.com address that never signs in and that
 * test-traffic rules already leave out of counts and alerts), so the normal upload and processing pipeline runs unchanged.
 * Processing skips the per-account side effects (to-dos, push, activation) for the holder; claim runs them for the new owner.
 */
import { createHash, randomBytes } from 'node:crypto';
import { v4 as uuidv4 } from 'uuid';
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { getRecordingLimits } from '../config/recordingLimits.js';
import { summaryStateFor, TOO_SHORT_CODE, NO_SPEECH_CODE } from './shortRecordingGuard.js';
import { removeLeftoverAttempts, uploadedFiles, type UploadRow } from './uploadAttempts.js';
import { registerLoop, runLoopPass, reportLoopScanError } from '../lib/loopMonitor.js';

export const GUEST_HOLDER_EMAIL = 'meetingmind-guest-holder@example.com';
export const DEVICE_ID_RE = /^[a-f0-9]{64}$/;
export const GUEST_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
const TAG = '[Guest]';

export interface GuestLimits {
  enabled: boolean;
  maxPerDay: number;
  maxPerIpPerDay: number;
  maxAttempts: number;
  maxSeconds: number;
  maxBytes: number;
  ttlHours: number;
  rowRetentionDays: number;
}

function num(raw: string | undefined, fallback: number, min: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n >= min ? n : fallback;
}

export function getGuestLimits(env: Record<string, string | undefined> = process.env): GuestLimits {
  return {
    enabled: (env.GUEST_SUMMARY_ENABLED ?? 'true').toLowerCase() !== 'false',
    maxPerDay: num(env.GUEST_MAX_PER_DAY, 50, 0),
    maxPerIpPerDay: num(env.GUEST_MAX_PER_IP_PER_DAY, 3, 1),
    maxAttempts: num(env.GUEST_MAX_ATTEMPTS, 3, 1),
    maxSeconds: num(env.GUEST_MAX_SECONDS, 3600, 60),
    maxBytes: num(env.GUEST_MAX_MB, 60, 1) * 1024 * 1024,
    ttlHours: num(env.GUEST_TTL_HOURS, 24, 1),
    rowRetentionDays: num(env.GUEST_ROW_RETENTION_DAYS, 180, 1),
  };
}

export const sha256 = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');
export const newGuestToken = () => randomBytes(32).toString('base64url');

export class GuestError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

// ---------------------------------------------------------------------------------------------------------------------
// Holder account
// ---------------------------------------------------------------------------------------------------------------------

let holderId: string | null = null;
let holderPromise: Promise<string> | null = null;

/** Test hook. */
export function resetGuestHolderCache(id: string | null = null): void { holderId = id; holderPromise = null; }

async function readHolderSetting(): Promise<string | null> {
  const { data, error } = await supabaseAdmin.from('guest_settings').select('value').eq('key', 'holder_user_id').maybeSingle();
  if (error) throw new Error(`guest_settings read failed: ${error.code ?? error.message}`);
  return (data as { value?: string } | null)?.value ?? null;
}

async function findHolderByEmail(): Promise<string | null> {
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await supabaseAdmin.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) return null;
    const users = (data?.users ?? []) as Array<{ id: string; email?: string }>;
    const hit = users.find((u) => u.email === GUEST_HOLDER_EMAIL);
    if (hit) return hit.id;
    if (users.length < 1000) return null;
  }
  return null;
}

async function provisionHolder(): Promise<string> {
  const saved = await readHolderSetting();
  if (saved) return saved;
  const { data, error } = await supabaseAdmin.auth.admin.createUser({
    email: GUEST_HOLDER_EMAIL,
    email_confirm: true,
    password: randomBytes(32).toString('base64url'),
    app_metadata: { guest_holder: true },
  });
  let id = data?.user?.id ?? null;
  if (!id) {
    // Another machine made it first (or an earlier boot made it and failed to save): find it.
    console.warn(`${TAG} holder create failed (${error?.message ?? 'no user'}), looking it up`);
    id = (await readHolderSetting()) ?? (await findHolderByEmail());
  }
  if (!id) throw new Error('guest holder account unavailable');
  await supabaseAdmin.from('guest_settings').upsert({ key: 'holder_user_id', value: id }, { onConflict: 'key', ignoreDuplicates: true });
  return (await readHolderSetting()) ?? id;
}

/** The holder account's id, made on first use. Throws when it cannot be read or made. */
export async function guestHolderId(): Promise<string> {
  if (holderId) return holderId;
  holderPromise ??= provisionHolder().then((id) => { holderId = id; return id; }).finally(() => { holderPromise = null; });
  return holderPromise;
}

/** True when `userId` is the guest holder. Never throws: unknown = false. */
export async function isGuestHolder(userId: string | null | undefined): Promise<boolean> {
  if (!userId) return false;
  if (holderId) return holderId === userId;
  try { return (await readHolderSetting()) === userId; } catch { return false; }
}

// ---------------------------------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------------------------------

export interface GuestRow {
  id: string;
  device_hash: string;
  ip_hash: string | null;
  token_hash: string | null;
  recording_id: string | null;
  status: 'active' | 'claimed' | 'deleted';
  outcome: string | null;
  attempts: number;
  created_at: string;
  last_attempt_at: string;
  expires_at: string;
  claimed_by: string | null;
}

type RecordingRow = UploadRow & { status: string; error_code?: string | null };

async function recordingOf(id: string | null): Promise<RecordingRow | null> {
  if (!id) return null;
  const { data } = await supabaseAdmin.from('recordings').select('*').eq('id', id).maybeSingle();
  return (data as RecordingRow | null) ?? null;
}

async function hasSummary(recordingId: string): Promise<boolean> {
  const { data } = await supabaseAdmin.from('summaries').select('id').eq('recording_id', recordingId).maybeSingle();
  return !!data;
}

/** What the guest got from this recording: summary | too_short | no_speech | failed, or null while it is still running. */
export function outcomeFor(rec: { status: string; error_code?: string | null } | null, summary: boolean): string | null {
  if (!rec) return 'failed';
  const s = summaryStateFor(rec, summary, getRecordingLimits()).summary_status;
  if (s === 'ready') return 'summary';
  if (s === 'too_short' || s === 'no_speech') return s;
  if (s === 'processing') return null;
  return 'failed';
}

/** A finished attempt that gave no summary: the device may try again (within maxAttempts). */
async function attemptGaveNoSummary(row: GuestRow, now: number): Promise<boolean> {
  const rec = await recordingOf(row.recording_id);
  if (!rec) return row.outcome !== 'summary';
  if (rec.status === 'uploading') return now - Date.parse(row.last_attempt_at) > config.UPLOAD_URL_EXPIRY_SECONDS * 1000;
  const outcome = outcomeFor(rec, rec.status === 'completed' && (await hasSummary(rec.id)));
  return outcome !== null && outcome !== 'summary';
}

/** Deletes a guest recording's row (cascades to transcript and summary) and every file uploaded for it. Never throws. */
export async function deleteGuestRecording(recordingId: string | null): Promise<void> {
  const rec = await recordingOf(recordingId);
  if (!rec) return;
  try {
    await removeLeftoverAttempts(rec);
    if (rec.file_path) {
      const { error } = await supabaseAdmin.storage.from(config.STORAGE_BUCKET_AUDIO).remove([rec.file_path]);
      if (error) console.warn(`${TAG} could not remove audio ${rec.id}: ${error.message}`);
    }
    const { error } = await supabaseAdmin.from('recordings').delete().eq('id', rec.id);
    if (error) console.warn(`${TAG} could not delete recording ${rec.id}: ${error.message}`);
  } catch (e) {
    console.warn(`${TAG} delete ${rec.id} failed:`, e instanceof Error ? e.message : e);
  }
}

async function countSince(column: 'ip_hash' | null, value: string | null, sinceIso: string): Promise<number> {
  let q = supabaseAdmin.from('guest_uploads').select('id').gte('last_attempt_at', sinceIso);
  if (column && value) q = q.eq(column, value);
  const { data, error } = await q.limit(1000);
  if (error) throw new Error(`guest_uploads count failed: ${error.code ?? error.message}`);
  return Array.isArray(data) ? data.length : 0;
}

/** Whether this device may make a guest upload now (no row, or a retry is allowed). Never reveals more than yes/no + why. */
export async function guestEligibility(deviceId: string, limits = getGuestLimits(), now = Date.now()):
  Promise<{ eligible: boolean; reason?: 'disabled' | 'used' | 'busy' }> {
  if (!limits.enabled) return { eligible: false, reason: 'disabled' };
  const { data } = await supabaseAdmin.from('guest_uploads').select('*').eq('device_hash', sha256(deviceId)).maybeSingle();
  const row = data as GuestRow | null;
  if (row) {
    if (row.status === 'claimed' || row.attempts >= limits.maxAttempts) return { eligible: false, reason: 'used' };
    if (!(await attemptGaveNoSummary(row, now))) return { eligible: false, reason: 'used' };
  }
  if ((await countSince(null, null, new Date(now - 24 * 3600_000).toISOString())) >= limits.maxPerDay) return { eligible: false, reason: 'busy' };
  return { eligible: true };
}

export interface GuestCreateInput {
  deviceId: string;
  ip: string;
  /** The token the app already holds for this device's guest upload (a retry of the same upload), if any. */
  token?: string | null;
  title: string;
  durationSeconds: number;
  fileSizeBytes: number;
  contentType: string;
  outputLanguage?: string | null;
  clientRecordingId?: string | null;
}

export interface GuestCreateResult {
  token: string;
  recording: RecordingRow;
  filePath: string;
  expiresAt: string;
  created: boolean;
}

/**
 * Starts (or resumes) this device's guest upload. Throws GuestError:
 *  403 GUEST_DISABLED, 422 TOO_SHORT, 413 GUEST_TOO_LONG, 409 GUEST_USED, 429 GUEST_IP_LIMIT / GUEST_BUSY.
 */
export async function createGuestUpload(input: GuestCreateInput, limits = getGuestLimits(), now = Date.now()): Promise<GuestCreateResult> {
  if (!limits.enabled) throw new GuestError(403, 'GUEST_DISABLED', 'Guest summaries are off');
  const minSeconds = getRecordingLimits().minSummarySeconds;
  if (input.durationSeconds < minSeconds) throw new GuestError(422, 'TOO_SHORT', `Recordings under ${minSeconds} seconds get no summary`);
  if (input.durationSeconds > limits.maxSeconds || input.fileSizeBytes > limits.maxBytes) {
    throw new GuestError(413, 'GUEST_TOO_LONG', 'Too long for a guest summary');
  }

  const deviceHash = sha256(input.deviceId);
  const ipHash = sha256(input.ip || 'unknown');
  const holder = await guestHolderId();
  const { data: existingData } = await supabaseAdmin.from('guest_uploads').select('*').eq('device_hash', deviceHash).maybeSingle();
  const existing = existingData as GuestRow | null;

  // A retry of the same upload (the app lost the answer or the PUT failed): same row, same recording, new upload URL.
  if (existing && input.token && existing.status === 'active' && existing.token_hash === sha256(input.token)) {
    const rec = await recordingOf(existing.recording_id);
    if (rec && (rec.status === 'uploading' || (rec.status === 'failed' && rec.error_code === 'FAILED_UPLOAD'))) {
      if (rec.status === 'failed') {
        await supabaseAdmin.from('recordings').update({ status: 'uploading', error_code: null, error_message: null, updated_at: new Date(now).toISOString() }).eq('id', rec.id);
      }
      return { token: input.token, recording: { ...rec, status: 'uploading' }, filePath: rec.file_path, expiresAt: existing.expires_at, created: false };
    }
  }

  if (existing) {
    if (existing.status === 'claimed' || existing.attempts >= limits.maxAttempts || !(await attemptGaveNoSummary(existing, now))) {
      throw new GuestError(409, 'GUEST_USED', 'This phone already had its guest summary');
    }
  }

  const dayAgo = new Date(now - 24 * 3600_000).toISOString();
  if ((await countSince('ip_hash', ipHash, dayAgo)) >= limits.maxPerIpPerDay) throw new GuestError(429, 'GUEST_IP_LIMIT', 'Too many guest summaries from this network');
  if ((await countSince(null, null, dayAgo)) >= limits.maxPerDay) throw new GuestError(429, 'GUEST_BUSY', 'Guest summaries are busy, sign up to continue');

  const recordingId = uuidv4();
  const filePath = `${holder}/${recordingId}.m4a`;
  const { data: recData, error: recError } = await supabaseAdmin.from('recordings').insert({
    id: recordingId,
    user_id: holder,
    title: input.title,
    duration_seconds: input.durationSeconds,
    file_size_bytes: input.fileSizeBytes,
    file_path: filePath,
    status: 'uploading',
    tags: [],
    is_favorite: false,
    recording_type: 'general',
    content_type: input.contentType,
    output_language: input.outputLanguage ?? null,
  }).select().single();
  if (recError || !recData) throw new GuestError(500, 'GUEST_CREATE_FAILED', 'Could not start the upload');

  const token = newGuestToken();
  const nowIso = new Date(now).toISOString();
  const expiresAt = new Date(now + limits.ttlHours * 3600_000).toISOString();
  const fields = {
    ip_hash: ipHash,
    token_hash: sha256(token),
    recording_id: recordingId,
    status: 'active',
    outcome: null,
    last_attempt_at: nowIso,
    expires_at: expiresAt,
  };
  let saveError: { code?: string; message?: string } | null;
  if (existing) {
    const oldRecording = existing.recording_id;
    ({ error: saveError } = await supabaseAdmin.from('guest_uploads')
      .update({ ...fields, attempts: existing.attempts + 1 }).eq('id', existing.id).eq('attempts', existing.attempts));
    if (!saveError) await deleteGuestRecording(oldRecording);
  } else {
    ({ error: saveError } = await supabaseAdmin.from('guest_uploads').insert({ device_hash: deviceHash, attempts: 1, created_at: nowIso, ...fields }));
  }
  if (saveError) {
    await deleteGuestRecording(recordingId);
    if (saveError.code === '23505') throw new GuestError(409, 'GUEST_USED', 'This phone already had its guest summary');
    throw new GuestError(500, 'GUEST_CREATE_FAILED', 'Could not start the upload');
  }
  return { token, recording: recData as RecordingRow, filePath, expiresAt, created: true };
}

/** The active guest row for this token and recording, or a GuestError (404 not found, 410 deleted or already claimed). */
export async function guestByToken(token: string | undefined | null, recordingId: string): Promise<GuestRow> {
  if (!token || !GUEST_TOKEN_RE.test(token)) throw new GuestError(401, 'GUEST_TOKEN_INVALID', 'Missing or invalid guest token');
  const { data } = await supabaseAdmin.from('guest_uploads').select('*').eq('token_hash', sha256(token)).maybeSingle();
  const row = data as GuestRow | null;
  if (!row || row.recording_id !== recordingId) throw new GuestError(404, 'RECORDING_NOT_FOUND', 'Recording not found');
  if (row.status !== 'active' || Date.parse(row.expires_at) <= Date.now()) throw new GuestError(410, 'GUEST_EXPIRED', 'This guest recording was deleted');
  return row;
}

/** Records what the guest got (summary / too_short / no_speech / failed) once it is known; counts only. Never throws. */
export async function noteGuestOutcome(row: GuestRow, rec: { status: string; error_code?: string | null }, summary: boolean): Promise<void> {
  const outcome = outcomeFor(rec, summary);
  if (!outcome || outcome === row.outcome) return;
  try { await supabaseAdmin.from('guest_uploads').update({ outcome }).eq('id', row.id); } catch { /* counts only */ }
}

/**
 * Moves the guest recording to `userId`: its files to the account's folder, the row's owner and path. Idempotent for the
 * same account. Returns the moved recording. Throws GuestError 410 when it was deleted (24 h) or claimed by someone else.
 */
export async function claimGuestRecording(token: string | undefined | null, recordingId: string, userId: string): Promise<RecordingRow> {
  if (!token || !GUEST_TOKEN_RE.test(token)) throw new GuestError(401, 'GUEST_TOKEN_INVALID', 'Missing or invalid guest token');
  const { data } = await supabaseAdmin.from('guest_uploads').select('*').eq('recording_id', recordingId).maybeSingle();
  const row = data as GuestRow | null;
  if (row?.status === 'claimed' && row.claimed_by === userId) {
    const rec = await recordingOf(recordingId);
    if (rec && rec.user_id === userId) return rec;
  }
  if (!row || row.token_hash !== sha256(token)) throw new GuestError(404, 'RECORDING_NOT_FOUND', 'Recording not found');
  if (row.status !== 'active' || Date.parse(row.expires_at) <= Date.now()) throw new GuestError(410, 'GUEST_EXPIRED', 'This guest recording was deleted');
  const rec = await recordingOf(recordingId);
  if (!rec) throw new GuestError(410, 'GUEST_EXPIRED', 'This guest recording was deleted');

  // Take the row first (conditional on it still being active with this token), so two claims cannot both move it.
  const { data: taken, error: takeError } = await supabaseAdmin.from('guest_uploads')
    .update({ status: 'claimed', claimed_by: userId, claimed_at: new Date().toISOString(), token_hash: null, ip_hash: null })
    .eq('id', row.id).eq('status', 'active').select().maybeSingle();
  if (takeError || !taken) throw new GuestError(409, 'GUEST_CLAIM_CONFLICT', 'Claim already in progress');

  // Files: every attempt's file, holder folder -> account folder. A file that cannot be moved keeps its path (the row
  // still points at it, so playback and deletion of the recording keep working).
  const holderPrefix = `${rec.user_id}/`;
  let filePath = rec.file_path;
  try {
    const files = await uploadedFiles(rec.user_id, rec.id);
    for (const f of files) {
      if (!f.path.startsWith(holderPrefix)) continue;
      const to = `${userId}/${f.path.slice(holderPrefix.length)}`;
      const { error } = await supabaseAdmin.storage.from(config.STORAGE_BUCKET_AUDIO).move(f.path, to);
      if (error) { console.warn(`${TAG} claim: could not move ${rec.id} file: ${error.message}`); continue; }
      if (f.path === rec.file_path) filePath = to;
    }
  } catch (e) {
    console.warn(`${TAG} claim: could not list files of ${rec.id}:`, e instanceof Error ? e.message : e);
  }
  const { data: moved, error: moveError } = await supabaseAdmin.from('recordings')
    .update({ user_id: userId, file_path: filePath, updated_at: new Date().toISOString() })
    .eq('id', rec.id).select().single();
  if (moveError || !moved) {
    console.error(`${TAG} claim: recording ${rec.id} not moved: ${moveError?.message}`);
    throw new GuestError(500, 'GUEST_CLAIM_FAILED', 'Could not move the recording');
  }
  return moved as RecordingRow;
}

// ---------------------------------------------------------------------------------------------------------------------
// 24 h deletion
// ---------------------------------------------------------------------------------------------------------------------

/** Deletes every guest recording past its 24 h, purges old device rows, and removes holder recordings nothing points at. */
export async function sweepExpiredGuests(now = Date.now(), limits = getGuestLimits()): Promise<{ deleted: number; purged: number; orphans: number }> {
  const out = { deleted: 0, purged: 0, orphans: 0 };
  const { data, error } = await supabaseAdmin.from('guest_uploads').select('*')
    .eq('status', 'active').lt('expires_at', new Date(now).toISOString()).limit(100);
  if (error) { console.error(`${TAG} sweep scan failed: ${error.message}`); reportLoopScanError('GuestSweep'); return out; }
  for (const row of (data ?? []) as GuestRow[]) {
    const rec = await recordingOf(row.recording_id);
    const outcome = row.outcome ?? (rec ? outcomeFor(rec, rec.status === 'completed' && (await hasSummary(rec.id))) ?? 'failed' : 'failed');
    await deleteGuestRecording(row.recording_id);
    const { error: upErr } = await supabaseAdmin.from('guest_uploads').update({
      status: 'deleted', outcome, deleted_at: new Date(now).toISOString(), token_hash: null, ip_hash: null, recording_id: null,
    }).eq('id', row.id).eq('status', 'active');
    if (!upErr) out.deleted++;
  }

  const { data: old } = await supabaseAdmin.from('guest_uploads').select('id')
    .lt('created_at', new Date(now - limits.rowRetentionDays * 86400_000).toISOString()).neq('status', 'active').limit(500);
  for (const r of (old ?? []) as Array<{ id: string }>) {
    await supabaseAdmin.from('guest_uploads').delete().eq('id', r.id);
    out.purged++;
  }

  // Backstop: a holder recording older than the TTL + 1 h that no active guest row points at is deleted too.
  try {
    const holder = await guestHolderId();
    const { data: recs } = await supabaseAdmin.from('recordings').select('id')
      .eq('user_id', holder).lt('created_at', new Date(now - (limits.ttlHours + 1) * 3600_000).toISOString()).limit(100);
    for (const r of (recs ?? []) as Array<{ id: string }>) {
      const { data: ref } = await supabaseAdmin.from('guest_uploads').select('id').eq('recording_id', r.id).eq('status', 'active').maybeSingle();
      if (ref) continue;
      await deleteGuestRecording(r.id);
      out.orphans++;
    }
  } catch (e) {
    console.warn(`${TAG} orphan pass skipped:`, e instanceof Error ? e.message : e);
  }
  if (out.deleted || out.purged || out.orphans) console.log(`${TAG} sweep: deleted ${out.deleted}, purged ${out.purged} old rows, ${out.orphans} orphan recordings`);
  return out;
}

export const GUEST_SWEEP_INTERVAL_MS = 30 * 60 * 1000;

export function startGuestSweepLoop(): void {
  registerLoop('GuestSweep', GUEST_SWEEP_INTERVAL_MS);
  const run = () => runLoopPass('GuestSweep', () => sweepExpiredGuests());
  setTimeout(run, 60_000);
  setInterval(run, GUEST_SWEEP_INTERVAL_MS);
  // Make the holder at boot so the first guest upload does not wait on it.
  guestHolderId().catch((e) => console.warn(`${TAG} holder not ready at boot:`, e instanceof Error ? e.message : e));
}

export { TOO_SHORT_CODE, NO_SPEECH_CODE };
