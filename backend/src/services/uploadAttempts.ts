/**
 * One row per recording, however many times its upload is tried.
 *
 * Every attempt used to create its own row; the ones whose audio never arrived were marked failed a day later, next to the
 * recording that did arrive. Now an attempt first looks for the row of an earlier one (findRowToReuse):
 *  - by client_recording_id, the app's own id for the recording (migration 043), for apps that send it;
 *  - otherwise, for apps already installed, by what a retry repeats exactly: person, title, byte size, length, type, language.
 *
 * The second match is NOT proof: production has two different recordings by one person with the same title, length and byte size.
 * So sharing a row never means sharing a file. Every attempt uploads to its own path (`<user>/<recording id>.<attempt>.<ext>`),
 * and completeUpload compares what arrived: files with the same size and checksum are one recording, anything else gets a row of
 * its own. No file is deleted unless an identical one is kept.
 */
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid';
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { Errors } from '../middleware/errorHandler.js';
import { FAILED_UPLOAD_CODE } from './shortRecordingGuard.js';
import { isMissingColumn } from './meetingLanguage.js';
import type { Recording } from '../types/database.js';

/** How long after its creation a row can be taken for an earlier attempt when the app sent no id. */
export const REUSE_WINDOW_MS = 72 * 3600_000;
const SPLIT_ID_NAMESPACE = '5b0f6c1e-7d0a-4b52-9f0e-6f1d3a2c8e47';
/** Arrived, not finished yet. A finished recording is not matched without an id: uploading the same file again may be meant. */
const ARRIVED_STATUSES = ['uploaded', 'transcribing', 'transcribed', 'summarizing'];

/** Columns that exist in the database but not in the shared Recording type. */
export type UploadRow = Recording & {
  recording_type?: string | null;
  content_type?: string | null;
  output_language?: string | null;
  summary_template?: string | null;
  client_recording_id?: string | null;
};

export interface NewUpload {
  title: string;
  fileSizeBytes: number;
  durationSeconds: number | null;
  contentType: string;
  recordingType: string;
  outputLanguage: string | null;
  summaryTemplate: string | null;
  clientRecordingId: string | null;
}

interface UploadedFile { path: string; size: number | null; etag: string | null }

const bucket = () => supabaseAdmin.storage.from(config.STORAGE_BUCKET_AUDIO);
const neverArrived = (r: UploadRow) => r.status === 'uploading' || (r.status === 'failed' && r.error_code === FAILED_UPLOAD_CODE);

/** A path of its own for another attempt at an existing row. */
export function attemptPath(row: UploadRow, extension: string): string {
  return `${row.user_id}/${row.id}.${uuidv4()}.${extension}`;
}

/** Everything that was uploaded for this row, by any attempt. Throws when storage cannot be read. */
export async function uploadedFiles(userId: string, recordingId: string): Promise<UploadedFile[]> {
  const { data, error } = await bucket().list(userId, { search: recordingId, limit: 100 });
  if (error || !data) {
    console.error('Storage list error:', error);
    throw Errors.internal('Failed to verify upload');
  }
  return data
    .filter((f) => f.name.startsWith(`${recordingId}.`))
    .map((f) => ({
      path: `${userId}/${f.name}`,
      size: typeof f.metadata?.size === 'number' ? f.metadata.size : null,
      etag: typeof f.metadata?.eTag === 'string' ? f.metadata.eTag : null,
    }));
}

/** The row an earlier attempt at this recording made, or null. */
export async function findRowToReuse(userId: string, upload: NewUpload, now: number = Date.now()): Promise<UploadRow | null> {
  if (upload.clientRecordingId) {
    const { data, error } = await supabaseAdmin
      .from('recordings')
      .select('*')
      .eq('user_id', userId)
      .eq('client_recording_id', upload.clientRecordingId)
      .maybeSingle();
    if (data) return data as UploadRow;
    // Before migration 043 the file details below still find it.
    if (error && !isMissingColumn(error, 'client_recording_id')) throw Errors.internal('Failed to look up the recording');
  }

  const { data, error } = await supabaseAdmin
    .from('recordings')
    .select('*')
    .eq('user_id', userId)
    .eq('file_size_bytes', upload.fileSizeBytes)
    .eq('title', upload.title)
    .is('meeting_id', null)
    .gte('created_at', new Date(now - REUSE_WINDOW_MS).toISOString())
    .order('created_at', { ascending: false })
    .limit(20);
  if (error) {
    console.warn('[Uploads] could not look for an earlier attempt:', error.message);
    return null; // a second row is better than a refused upload
  }
  return ((data ?? []) as UploadRow[]).find((r) =>
    !r.client_recording_id &&
    !!r.file_path &&
    (neverArrived(r) || ARRIVED_STATUSES.includes(r.status)) &&
    (r.duration_seconds ?? null) === upload.durationSeconds &&
    r.content_type === upload.contentType &&
    r.recording_type === upload.recordingType &&
    (r.output_language ?? null) === upload.outputLanguage &&
    (r.summary_template ?? null) === upload.summaryTemplate
  ) ?? null;
}

/** Gets a row ready for another attempt. `alreadyUploaded` is only ever true for a row found by the app's own id. */
export async function reopenForAttempt(row: UploadRow, upload: NewUpload): Promise<{ row: UploadRow; alreadyUploaded: boolean }> {
  const files = await uploadedFiles(row.user_id, row.id);
  const sameId = !!upload.clientRecordingId && row.client_recording_id === upload.clientRecordingId;
  const alreadyUploaded = sameId && files.some((f) => f.size === upload.fileSizeBytes);
  // A file that arrived is waiting to be completed or recovered: leave its clock alone.
  if (!neverArrived(row) || (row.status === 'uploading' && files.length > 0)) return { row, alreadyUploaded };

  const { data, error } = await supabaseAdmin
    .from('recordings')
    .update({
      status: 'uploading',
      error_code: null,
      error_message: null,
      ...(sameId ? { title: upload.title } : {}),
      updated_at: new Date().toISOString(), // the sweepers count from here
    })
    .eq('id', row.id)
    .eq('status', row.status)
    .select()
    .maybeSingle();
  if (error) throw Errors.internal('Failed to prepare the recording');
  return { row: (data as UploadRow | null) ?? row, alreadyUploaded };
}

/** Same tolerance as ever: 1%, and only when both sizes are known. */
const fits = (f: UploadedFile, expected?: number) => !expected || !f.size || Math.abs(f.size - expected) / expected <= 0.01;
const identical = (a: UploadedFile, b: UploadedFile) => a.size !== null && a.size === b.size && a.etag !== null && a.etag === b.etag;

/** Of these files, the ones no other recording uses. */
async function unclaimed(row: UploadRow, files: UploadedFile[]): Promise<UploadedFile[]> {
  if (files.length === 0) return [];
  const { data, error } = await supabaseAdmin.from('recordings').select('id, file_path').eq('user_id', row.user_id).in('file_path', files.map((f) => f.path));
  if (error) throw Errors.internal('Failed to verify upload');
  const taken = new Set((data ?? []).filter((r) => r.id !== row.id).map((r) => r.file_path));
  return files.filter((f) => !taken.has(f.path));
}

/** A file that turned out to be a different recording: its own row. The id follows from the path, so this happens once. */
async function giveOwnRow(row: UploadRow, file: UploadedFile): Promise<{ row: UploadRow; created: boolean }> {
  const id = uuidv5(file.path, SPLIT_ID_NAMESPACE);
  const { data, error } = await supabaseAdmin
    .from('recordings')
    .insert({
      id,
      user_id: row.user_id,
      title: row.title,
      duration_seconds: row.duration_seconds,
      file_size_bytes: file.size ?? row.file_size_bytes,
      file_path: file.path,
      status: 'uploaded',
      tags: [],
      is_favorite: false,
      recording_type: row.recording_type ?? 'general',
      content_type: row.content_type ?? 'audio/mp4',
      output_language: row.output_language ?? null,
      ...(row.summary_template ? { summary_template: row.summary_template } : {}),
    })
    .select()
    .single();
  if (data && !error) return { row: data as UploadRow, created: true };
  if (error?.code === '23505') {
    const { data: existing } = await supabaseAdmin.from('recordings').select('*').eq('id', id).maybeSingle();
    if (existing) return { row: existing as UploadRow, created: false };
  }
  console.error('Failed to give a second recording its own row:', error);
  throw Errors.internal('Failed to update recording status');
}

/**
 * Settles what has arrived for a row: the row gets one file, identical copies go, different recordings get their own rows.
 * Safe to repeat. `toProcess` lists the rows that became 'uploaded' by this call.
 */
export async function completeUpload(row: UploadRow, expectedSize?: number): Promise<{ recording: UploadRow; toProcess: string[] }> {
  const files = await unclaimed(row, await uploadedFiles(row.user_id, row.id));
  const toProcess: string[] = [];
  let current = row;
  let kept: UploadedFile | undefined;

  if (neverArrived(row)) {
    if (files.length === 0) throw Errors.unprocessable('File not found in storage. Please upload the file first.');
    const fitting = files.filter((f) => fits(f, expectedSize));
    kept = fitting.find((f) => f.path === row.file_path) ?? fitting[0];
    if (!kept) throw Errors.unprocessable('File size mismatch', { expected: String(expectedSize), actual: String(files[0].size) });
    const { data, error } = await supabaseAdmin
      .from('recordings')
      .update({
        status: 'uploaded',
        file_path: kept.path,
        file_size_bytes: kept.size || row.file_size_bytes,
        error_code: null,
        error_message: null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('status', row.status)
      .select()
      .maybeSingle();
    if (error) {
      console.error('Failed to update recording:', error);
      throw Errors.internal('Failed to update recording status');
    }
    if (data) {
      current = data as UploadRow;
      toProcess.push(row.id);
    } else {
      // Another attempt (or the sweeper) completed it at the same moment: look at what it kept.
      const { data: latest } = await supabaseAdmin.from('recordings').select('*').eq('id', row.id).eq('user_id', row.user_id).maybeSingle();
      if (!latest) throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');
      if (neverArrived(latest as UploadRow)) throw Errors.conflict('The recording is being updated, try again');
      return completeUpload(latest as UploadRow, expectedSize);
    }
  } else {
    kept = files.find((f) => f.path === row.file_path);
    if (!kept) throw Errors.conflict(`Recording status is '${row.status}', expected 'uploading'`);
  }

  for (const file of files) {
    if (file.path === kept.path) continue;
    // With the app's own id every attempt is the same recording; the size check only guards against a damaged copy being kept.
    const copy = identical(file, kept) || (!!row.client_recording_id && file.size !== null && file.size === kept.size);
    if (copy) {
      const { error } = await bucket().remove([file.path]);
      if (error) console.warn('[Uploads] could not remove a duplicate file:', error.message);
      continue;
    }
    const own = await giveOwnRow(row, file);
    if (own.created) toProcess.push(own.row.id);
    current = own.row;
  }
  return { recording: current, toProcess };
}

/** Before a recording is deleted: files of its other attempts that no row points to. Best effort. */
export async function removeLeftoverAttempts(row: UploadRow): Promise<void> {
  try {
    const left = (await unclaimed(row, await uploadedFiles(row.user_id, row.id))).filter((f) => f.path !== row.file_path);
    if (left.length === 0) return;
    const { error } = await bucket().remove(left.map((f) => f.path));
    if (error) console.warn('[Uploads] could not remove leftover files:', error.message);
  } catch (e) {
    console.warn('[Uploads] could not look for leftover files:', e instanceof Error ? e.message : e);
  }
}
