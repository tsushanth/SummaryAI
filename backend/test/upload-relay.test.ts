// The upload relay streams a phone's audio to its own signed Storage URL, and to nothing else.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
vi.mock('../src/middleware/auth.js', () => ({
  authenticate: (req: any, _res: any, next: any) => { req.user = { id: ME }; next(); },
}));
vi.mock('../src/config/index.js', () => ({
  config: { SUPABASE_URL: 'https://proj.supabase.co', STORAGE_BUCKET_AUDIO: 'recordings-audio', MAX_AUDIO_FILE_SIZE_MB: 1 },
}));

vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: {} }));

const { parseRelayTarget, createUploadRelayRouter } = await import('../src/routes/uploadRelay.js');

const signed = (path: string, token = 'tok') => `https://proj.supabase.co/storage/v1/object/upload/sign/recordings-audio/${path}?token=${token}`;

describe('parseRelayTarget', () => {
  const p = (raw: string | undefined) => parseRelayTarget(raw, ME, 'https://proj.supabase.co', 'recordings-audio');
  it('accepts the person\'s own signed upload URL', () => {
    expect(p(signed(`${ME}/rec.m4a`))?.toString()).toBe(signed(`${ME}/rec.m4a`));
  });
  it('refuses anything else', () => {
    expect(p(undefined)).toBeNull();
    expect(p('not a url')).toBeNull();
    expect(p(signed(`${OTHER}/rec.m4a`))).toBeNull();
    expect(p(signed(`${ME}/../${OTHER}/rec.m4a`))).toBeNull();
    expect(p(signed(`${ME}%2F..%2F${OTHER}/rec.m4a`))).toBeNull();
    expect(p(signed(`${ME}/rec.m4a`).replace('https:', 'http:'))).toBeNull();
    expect(p(signed(`${ME}/rec.m4a`).replace('proj.supabase.co', 'evil.example'))).toBeNull();
    expect(p(signed(`${ME}/rec.m4a`).replace('recordings-audio', 'exports'))).toBeNull();
    expect(p(signed(`${ME}/rec.m4a`).replace('/upload/sign/', '/sign/'))).toBeNull();
    expect(p(signed(`${ME}/rec.m4a`).replace('?token=tok', ''))).toBeNull();
    expect(p(signed(`${ME}/rec.m4a`).replace('https://', 'https://u:p@'))).toBeNull();
  });
});

describe('PUT /api/uploads/relay', () => {
  let storage: Server;
  let app: Server;
  let base: string;
  let received: { url?: string; headers?: http.IncomingHttpHeaders; body?: Buffer; status: number };

  beforeAll(async () => {
    storage = http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        received.url = req.url; received.headers = req.headers; received.body = Buffer.concat(chunks);
        res.writeHead(received.status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ Key: 'recordings-audio/x' }));
      });
    });
    await new Promise<void>((r) => storage.listen(0, '127.0.0.1', r));
    const storagePort = (storage.address() as AddressInfo).port;
    // Same request the relay would send, pointed at the fake storage server over plain http.
    const send = (url: URL, options: http.RequestOptions, onResponse: (res: http.IncomingMessage) => void) =>
      http.request({ ...options, host: '127.0.0.1', port: storagePort, path: url.pathname + url.search }, onResponse);
    const e = express();
    e.use(express.json());
    e.use('/api/uploads/relay', createUploadRelayRouter(send));
    await new Promise<void>((r) => (app = e.listen(0, '127.0.0.1', r)));
    base = `http://127.0.0.1:${(app.address() as AddressInfo).port}/api/uploads/relay`;
  });
  afterAll(async () => {
    await new Promise<void>((r) => app.close(() => r()));
    await new Promise<void>((r) => storage.close(() => r()));
  });
  beforeEach(() => {
    received = { status: 200 };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  const put = (headers: Record<string, string>, body: Buffer) =>
    fetch(base, { method: 'PUT', headers: { 'content-type': 'audio/mp4', ...headers }, body });

  it('streams the exact bytes to the signed URL and returns storage\'s answer', async () => {
    const audio = Buffer.from(Array.from({ length: 70_000 }, (_, i) => i % 251));
    const r = await put({ 'x-storage-upload-url': signed(`${ME}/rec.m4a`, 'abc') }, audio);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ Key: 'recordings-audio/x' });
    expect(received.url).toBe(`/storage/v1/object/upload/sign/recordings-audio/${ME}/rec.m4a?token=abc`);
    expect(received.headers?.['content-type']).toBe('audio/mp4');
    expect(received.headers?.['x-upsert']).toBe('true');
    expect(received.headers?.['content-length']).toBe(String(audio.length));
    expect(received.headers?.authorization).toBeUndefined();
    expect(received.body?.equals(audio)).toBe(true);
  });

  it('passes a storage refusal back unchanged', async () => {
    received.status = 400;
    const r = await put({ 'x-storage-upload-url': signed(`${ME}/rec.m4a`) }, Buffer.from('abc'));
    expect(r.status).toBe(400);
  });

  it('refuses another person\'s path without contacting storage', async () => {
    const r = await put({ 'x-storage-upload-url': signed(`${OTHER}/rec.m4a`) }, Buffer.from('abc'));
    expect(r.status).toBe(400);
    expect((await r.json()).error.code).toBe('INVALID_UPLOAD_URL');
    expect(received.url).toBeUndefined();
  });

  it('refuses a file over the size limit without contacting storage', async () => {
    const r = await put({ 'x-storage-upload-url': signed(`${ME}/rec.m4a`) }, Buffer.alloc(1024 * 1024 + 1));
    expect(r.status).toBe(413);
    expect(received.url).toBeUndefined();
  });

  it('answers 502 when storage cannot be reached', async () => {
    const dead = express();
    dead.use('/r', createUploadRelayRouter((_u, _o, _cb) => http.request({ host: '127.0.0.1', port: 1, method: 'PUT' })));
    const s = await new Promise<Server>((r) => { const x = dead.listen(0, '127.0.0.1', () => r(x)); });
    const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/r`, {
      method: 'PUT', headers: { 'content-type': 'audio/mp4', 'x-storage-upload-url': signed(`${ME}/rec.m4a`) }, body: Buffer.from('abc'),
    });
    expect(r.status).toBe(502);
    await new Promise<void>((res) => s.close(() => res()));
  });
});
