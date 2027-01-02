// Recordings pass through a temporary file, never through memory, and what Supabase Storage and Deepgram receive is unchanged:
// a raw body with its exact length. Real HTTP against a local server.
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import http from 'node:http';
import { createHash, randomBytes } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

const MEDIA = randomBytes(5 * 1024 * 1024 + 123);
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
interface Seen { method: string; url: string; headers: http.IncomingHttpHeaders; sha: string; tempFiles: number }
let seen: Seen[] = [];
let mode: 'ok' | 'too_large' | 'cut' | 'missing' = 'ok';
let tmp: string;
let base: string;
const spooled = () => readdirSync(tmp).filter((f) => f.startsWith('mm-recording-'));

const server = http.createServer((req, res) => {
  if (req.method === 'GET') {
    if (mode === 'missing') { res.writeHead(404).end('{}'); return; }
    res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': MEDIA.length });
    if (mode === 'cut') { res.write(MEDIA.subarray(0, 1_000_000), () => res.destroy()); return; }
    res.end(MEDIA);
    return;
  }
  const chunks: Buffer[] = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    seen.push({ method: req.method!, url: req.url!, headers: req.headers, sha: sha(Buffer.concat(chunks)), tempFiles: spooled().length });
    if (mode === 'too_large') { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ statusCode: '413', error: 'Payload too large', message: 'The object exceeded the maximum allowed size' })); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url!.startsWith('/v1/listen') ? { results: {} } : { Id: 'x', Key: 'k' }));
  });
});

let store: typeof import('../src/services/recallService.js').downloadAndStoreRecording;
let spool: typeof import('../src/lib/recordingFile.js');
let deepgram: typeof import('../src/services/stt/deepgramProvider.js').deepgramProvider;
beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  tmp = mkdtempSync(join(tmpdir(), 'mmspool-'));
  Object.assign(process.env, { NODE_ENV: 'development', TMPDIR: tmp, SUPABASE_URL: base, DEEPGRAM_API_KEY: 'fake' });
  process.env.SUPABASE_ANON_KEY ??= 'dummy';
  process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';
  ({ downloadAndStoreRecording: store } = await import('../src/services/recallService.js'));
  spool = await import('../src/lib/recordingFile.js');
  ({ deepgramProvider: deepgram } = await import('../src/services/stt/deepgramProvider.js'));
});
afterAll(() => { server.close(); rmSync(tmp, { recursive: true, force: true }); });
beforeEach(() => { seen = []; mode = 'ok'; for (const m of ['log', 'error', 'warn'] as const) vi.spyOn(console, m).mockImplementation(() => {}); });

describe('storing a bot recording', () => {
  it('sends the same bytes, raw, with the exact length and the same headers as before', async () => {
    const r = await store(`${base}/media/a.mp4`, 'u1', 'm1');
    expect(r).toEqual({ storagePath: 'u1/m1.mp4', durationSeconds: Math.round((MEDIA.length / 1024 / 1024) * 60) });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', url: '/storage/v1/object/recordings-audio/u1/m1.mp4', sha: sha(MEDIA), tempFiles: 1 });
    expect(seen[0].headers).toMatchObject({ 'content-length': String(MEDIA.length), 'content-type': 'audio/mp4', 'x-upsert': 'true', 'cache-control': 'max-age=3600' });
    expect(seen[0].headers['transfer-encoding']).toBeUndefined();
    expect(spooled()).toEqual([]);
  });

  it('a refused upload keeps its message (the reconciler reads it) and leaves no file behind', async () => {
    mode = 'too_large';
    await expect(store(`${base}/media/a.mp4`, 'u1', 'm1')).rejects.toThrow(/exceeded the maximum allowed size/);
    expect(spooled()).toEqual([]);
  });

  it('a download that breaks off stores nothing and leaves no file behind', async () => {
    mode = 'cut';
    await expect(store(`${base}/media/a.mp4`, 'u1', 'm1')).rejects.toThrow();
    expect(seen).toEqual([]);
    expect(spooled()).toEqual([]);
  });
});

describe('transcribing a stored recording', () => {
  it('Deepgram gets the same bytes with the exact length, also on its second request', async () => {
    const real = globalThis.fetch;
    const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((u: any, i?: any) => real(typeof u === 'string' ? u.replace('https://api.deepgram.com', base) : u, i));
    const file = await spool.downloadStoredRecording('recordings-audio', 'u1/m1.mp4');
    expect(file.blob.size).toBe(MEDIA.length);
    expect(spooled()).toHaveLength(1);
    await deepgram.transcribe(file.blob, 'u1/m1.mp4');
    await deepgram.transcribe(file.blob, 'u1/m1.mp4');
    expect(seen.map((s) => s.sha)).toEqual([sha(MEDIA), sha(MEDIA)]);
    expect(seen[0].headers).toMatchObject({ 'content-length': String(MEDIA.length), 'content-type': 'audio/mp4' });
    expect(seen[0].headers['transfer-encoding']).toBeUndefined();
    await file.remove();
    expect(spooled()).toEqual([]);
    spy.mockRestore();
  });

  it('a missing file is an error, not an empty recording', async () => {
    mode = 'missing';
    await expect(spool.downloadStoredRecording('recordings-audio', 'u1/none.mp4')).rejects.toThrow(/Failed to download file/);
    expect(spooled()).toEqual([]);
  });
});
