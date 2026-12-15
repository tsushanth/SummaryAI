/**
 * A recording on its way through this server, held in a temporary file instead of in memory. A two hour meeting is a file of a few
 * hundred MB, and buffering it cost several times its size (the process was OOM-killed at 512 MB).
 *
 * `blob` reads from the file as it is sent, so it can be used as a request body (with an exact content-length) any number of
 * times until `remove()`.
 */
import { createWriteStream, openAsBlob } from 'node:fs';
import { rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import { supabaseAdmin } from './supabase.js';

export interface RecordingFile {
  path: string;
  blob: Blob;
  remove(): Promise<void>;
}

export async function saveToTempFile(body: ReadableStream<Uint8Array>): Promise<RecordingFile> {
  const path = join(tmpdir(), `mm-recording-${randomUUID()}`);
  const remove = () => rm(path, { force: true });
  try {
    await pipeline(Readable.fromWeb(body as NodeReadableStream), createWriteStream(path));
    return { path, blob: await openAsBlob(path), remove };
  } catch (e) {
    await remove();
    throw e;
  }
}

/** A stored object, from Supabase Storage. */
export async function downloadStoredRecording(bucket: string, filePath: string): Promise<RecordingFile> {
  const { data, error } = await supabaseAdmin.storage.from(bucket).download(filePath).asStream();
  if (error || !data) throw new Error(`Failed to download file: ${error?.message}`);
  return saveToTempFile(data);
}
