// Guest first summary: one per device (server-enforced), per-IP and daily caps, the 30 s minimum, the token, claim
// (recording + files move to the account), the 24 h deletion, and the guest relay check. No model or storage is called.
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { FakeDb } from './helpers-fakeDb.js';

let db = new FakeDb();
let files: Record<string, number> = {};
const moves: Array<[string, string]> = [];
const removed: string[] = [];
let created = 0;

vi.mock('../src/config/index.js', () => ({
  config: { NODE_ENV: 'test', STORAGE_BUCKET_AUDIO: 'audio', UPLOAD_URL_EXPIRY_SECONDS: 3600, SUPABASE_URL: 'https://proj.supabase.co', MAX_AUDIO_FILE_SIZE_MB: 100 },
}));
vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: {
    from: (t: string) => db.from(t),
    storage: {
      from: () => ({
        createSignedUploadUrl: async (p: string) => ({ data: { signedUrl: `https://proj.supabase.co/storage/v1/object/upload/sign/audio/${p}?token=t` }, error: null }),
        list: async (dir: string, o: { search: string }) => ({
          data: Object.entries(files).filter(([k]) => k.startsWith(`${dir}/`) && k.slice(dir.length + 1).startsWith(o.search))
            .map(([k, size]) => ({ name: k.slice(dir.length + 1), metadata: { size } })),
          error: null,
        }),
        move: async (from: string, to: string) => { files[to] = files[from]; delete files[from]; moves.push([from, to]); return { error: null }; },
        remove: async (ps: string[]) => { ps.forEach((p) => { delete files[p]; removed.push(p); }); return { error: null }; },
      }),
    },
    auth: { admin: {
      createUser: async () => { created++; return { data: { user: { id: 'aaaaaaaa-0000-4000-8000-00000000h01d' } }, error: null }; },
      listUsers: async () => ({ data: { users: [] }, error: null }),
    } },
  },
}));
vi.mock('../src/middleware/auth.js', () => ({
  authenticate: (req: any, res: any, next: any) => {
    if (!req.headers['x-user']) return res.status(401).json({ error: { code: 'UNAUTHORIZED' } });
    req.user = { id: req.headers['x-user'] }; next();
  },
}));
const triggerProcessing = vi.fn(async (id: string) => ({ id }));
vi.mock('../src/services/processingService.js', () => ({ triggerProcessing }));
const autoTodos = vi.fn();
vi.mock('../src/services/actionItemTodos.js', () => ({ autoCreateTodosFromActionItems: autoTodos }));
vi.mock('../src/services/outreachActivation.js', () => ({ noteRecordingCompleted: vi.fn() }));

const guest = await import('../src/services/guestSummary.js');
const { createGuestRouter } = await import('../src/routes/guest.js');
const { createUploadRelayRouter } = await import('../src/routes/uploadRelay.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const HOLDER = 'aaaaaaaa-0000-4000-8000-00000000h01d';
const USER = 'bbbbbbbb-0000-4000-8000-000000000001';
const dev = (n: number) => n.toString(16).padStart(64, 'a');

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/api/guest', createGuestRouter());
  app.use('/api/uploads/relay', createUploadRelayRouter(() => { throw new Error('not reached in these tests'); }));
  app.use(errorHandler);
  server = app.listen(0);
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

beforeEach(() => {
  db = new FakeDb();
  db.unique = [['guest_uploads', 'device_hash']];
  files = {};
  moves.length = 0; removed.length = 0; created = 0;
  guest.resetGuestHolderCache();
  triggerProcessing.mockClear(); autoTodos.mockClear();
  delete process.env.GUEST_SUMMARY_ENABLED;
});

let ipN = 0;
async function call(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', 'fly-client-ip': headers.ip ?? `10.0.0.${++ipN}`, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: r.status, body: r.status === 204 ? null : await r.json() };
}
const start = (device: string, extra: Record<string, unknown> = {}, headers: Record<string, string> = {}) =>
  call('POST', '/api/guest/recordings', { device_id: device, title: 'Standup', duration_seconds: 120, file_size_bytes: 1_000_000, ...extra }, headers);

/** Upload lands + processing finishes with (or without) a summary. */
function finish(recId: string, opts: { summary?: boolean; error_code?: string } = { summary: true }) {
  const rec = db.rows('recordings').find((r) => r.id === recId)!;
  rec.status = 'completed';
  rec.error_code = opts.error_code ?? null;
  if (opts.summary) db.seed('summaries', { recording_id: recId, summary: 'We agreed to ship.', action_items: [{ title: 'Ship it' }] });
}

describe('guest upload limits (server-side)', () => {
  it('first upload: recording under the holder, token returned, 24 h expiry; holder made once', async () => {
    const r = await start(dev(1));
    expect(r.status).toBe(201);
    expect(r.body.guest_token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.body.recording.user_id).toBe(HOLDER);
    expect(r.body.upload.url).toContain(`/audio/${HOLDER}/${r.body.recording.id}.m4a`);
    const left = Date.parse(r.body.guest_expires_at) - Date.now();
    expect(left).toBeGreaterThan(23.9 * 3600_000);
    expect(left).toBeLessThanOrEqual(24 * 3600_000);
    const row = db.rows('guest_uploads')[0];
    expect(row.device_hash).toBe(guest.sha256(dev(1)));
    expect(row.token_hash).toBe(guest.sha256(r.body.guest_token));
    expect(JSON.stringify(row)).not.toContain(dev(1));
    expect(created).toBe(1);
    await start(dev(2));
    expect(created).toBe(1);
  });

  it('one per device: a second upload after a summary is refused (409), eligibility says used', async () => {
    const r = await start(dev(1));
    finish(r.body.recording.id);
    expect((await start(dev(1))).body.error.code).toBe('GUEST_USED');
    expect((await call('GET', `/api/guest/eligibility?device=${dev(1)}`)).body).toMatchObject({ eligible: false, reason: 'used' });
    expect((await call('GET', `/api/guest/eligibility?device=${dev(9)}`)).body).toMatchObject({ eligible: true, min_seconds: 30 });
  });

  it('an attempt with no summary (too short / no speech) may be retried, at most 3 attempts; the old one is deleted', async () => {
    const a = await start(dev(1));
    files[`${HOLDER}/${a.body.recording.id}.m4a`] = 1_000_000;
    finish(a.body.recording.id, { error_code: 'NO_SPEECH' });
    const b = await start(dev(1));
    expect(b.status).toBe(201);
    expect(db.rows('recordings').some((r) => r.id === a.body.recording.id)).toBe(false);
    expect(removed).toContain(`${HOLDER}/${a.body.recording.id}.m4a`);
    finish(b.body.recording.id, { error_code: 'TOO_SHORT' });
    const c = await start(dev(1));
    expect(c.status).toBe(201);
    finish(c.body.recording.id, { error_code: 'TOO_SHORT' });
    expect((await start(dev(1))).body.error.code).toBe('GUEST_USED');
  });

  it('a retry with the same token resumes the same recording (lost answer / failed PUT)', async () => {
    const a = await start(dev(1));
    const b = await start(dev(1), {}, { 'x-guest-token': a.body.guest_token });
    expect(b.status).toBe(200);
    expect(b.body.recording.id).toBe(a.body.recording.id);
    expect(db.rows('guest_uploads')[0].attempts).toBe(1);
  });

  it('under 30 s is refused before it uses the device\'s try; too long is refused', async () => {
    expect((await start(dev(1), { duration_seconds: 29 })).body.error.code).toBe('TOO_SHORT');
    expect((await start(dev(1), { duration_seconds: 3601 })).body.error.code).toBe('GUEST_TOO_LONG');
    expect((await start(dev(1), { file_size_bytes: 61 * 1024 * 1024 })).body.error.code).toBe('GUEST_TOO_LONG');
    expect(db.rows('guest_uploads')).toHaveLength(0);
    expect((await start(dev(1))).status).toBe(201);
  });

  it('per IP: the 4th device from one network in 24 h is refused', async () => {
    for (let i = 1; i <= 3; i++) expect((await start(dev(i), {}, { ip: '9.9.9.9' })).status).toBe(201);
    expect((await start(dev(4), {}, { ip: '9.9.9.9' })).body.error.code).toBe('GUEST_IP_LIMIT');
    expect((await start(dev(4), {}, { ip: '8.8.8.8' })).status).toBe(201);
  });

  it('daily cap in all, and the kill switch', async () => {
    process.env.GUEST_MAX_PER_DAY = '2';
    await start(dev(1)); await start(dev(2));
    expect((await start(dev(3))).body.error.code).toBe('GUEST_BUSY');
    delete process.env.GUEST_MAX_PER_DAY;
    process.env.GUEST_SUMMARY_ENABLED = 'false';
    expect((await start(dev(5))).status).toBe(403);
    expect((await call('GET', `/api/guest/eligibility?device=${dev(5)}`)).body).toMatchObject({ eligible: false, reason: 'disabled' });
  });

  it('rejects a malformed device id', async () => {
    expect((await start('android-id-raw')).status).toBe(400);
  });
});

describe('guest token routes', () => {
  it('complete-upload starts processing as the holder; GET returns the summary in the normal shape', async () => {
    const a = await start(dev(1));
    const id = a.body.recording.id;
    const h = { 'x-guest-token': a.body.guest_token };
    files[`${HOLDER}/${id}.m4a`] = 1_000_000;
    const c = await call('POST', `/api/guest/recordings/${id}/complete-upload`, { file_size_bytes: 1_000_000 }, h);
    expect(c.status).toBe(200);
    expect(triggerProcessing).toHaveBeenCalledWith(id, HOLDER);
    expect((await call('GET', `/api/guest/recordings/${id}`, undefined, h)).body.summary_status).toBe('processing');
    finish(id);
    const g = await call('GET', `/api/guest/recordings/${id}`, undefined, h);
    expect(g.body.summary_status).toBe('ready');
    expect(g.body.summary.summary).toBe('We agreed to ship.');
    expect(g.body.audio_url).toBeUndefined();
    await new Promise((r) => setTimeout(r, 10));
    expect(db.rows('guest_uploads')[0].outcome).toBe('summary');
  });

  it('a short clip the server skipped says too_short', async () => {
    const a = await start(dev(1));
    finish(a.body.recording.id, { error_code: 'TOO_SHORT' });
    const g = await call('GET', `/api/guest/recordings/${a.body.recording.id}`, undefined, { 'x-guest-token': a.body.guest_token });
    expect(g.body.summary_status).toBe('too_short');
  });

  it('wrong or missing token, or another recording: refused', async () => {
    const a = await start(dev(1));
    const b = await start(dev(2));
    expect((await call('GET', `/api/guest/recordings/${a.body.recording.id}`)).status).toBe(404);
    expect((await call('GET', `/api/guest/recordings/${a.body.recording.id}`, undefined, { 'x-guest-token': b.body.guest_token })).status).toBe(404);
    expect((await call('GET', `/api/guest/recordings/${a.body.recording.id}`, undefined, { 'x-guest-token': 'x'.repeat(43) })).status).toBe(404);
  });
});

describe('claim after sign-up', () => {
  it('moves the recording and its files to the account; idempotent; to-dos made for the new owner', async () => {
    const a = await start(dev(1));
    const id = a.body.recording.id;
    files[`${HOLDER}/${id}.m4a`] = 1_000_000;
    finish(id);
    const h = { 'x-guest-token': a.body.guest_token, 'x-user': USER };
    expect((await call('POST', `/api/guest/recordings/${id}/claim`, {}, { 'x-guest-token': a.body.guest_token })).status).toBe(401);
    const c = await call('POST', `/api/guest/recordings/${id}/claim`, {}, h);
    expect(c.status).toBe(200);
    expect(c.body.recording.user_id).toBe(USER);
    expect(c.body.recording.file_path).toBe(`${USER}/${id}.m4a`);
    expect(files[`${USER}/${id}.m4a`]).toBe(1_000_000);
    expect(files[`${HOLDER}/${id}.m4a`]).toBeUndefined();
    const row = db.rows('guest_uploads')[0];
    expect(row).toMatchObject({ status: 'claimed', claimed_by: USER, token_hash: null, ip_hash: null });
    expect(autoTodos).toHaveBeenCalledWith(id, USER);
    // Same account again (the app retried): same answer. The guest GET is gone (token cleared).
    expect((await call('POST', `/api/guest/recordings/${id}/claim`, {}, h)).body.recording.user_id).toBe(USER);
    expect((await call('GET', `/api/guest/recordings/${id}`, undefined, h)).status).toBe(404);
    // Another account cannot take it.
    expect((await call('POST', `/api/guest/recordings/${id}/claim`, {}, { ...h, 'x-user': 'cccccccc-0000-4000-8000-000000000001' })).status).toBe(404);
  });

  it('after 24 h the claim answers 410 (the app then uploads its own copy as a normal recording)', async () => {
    const a = await start(dev(1));
    db.rows('guest_uploads')[0].expires_at = new Date(Date.now() - 1000).toISOString();
    const c = await call('POST', `/api/guest/recordings/${a.body.recording.id}/claim`, {}, { 'x-guest-token': a.body.guest_token, 'x-user': USER });
    expect(c.status).toBe(410);
  });
});

describe('24 h deletion', () => {
  it('deletes the recording, summary and audio of an unclaimed guest; keeps only the device hash', async () => {
    const a = await start(dev(1));
    const id = a.body.recording.id;
    files[`${HOLDER}/${id}.m4a`] = 1_000_000;
    files[`${HOLDER}/${id}.attempt2.m4a`] = 1_000_000;
    finish(id);
    expect((await guest.sweepExpiredGuests(Date.now())).deleted).toBe(0);
    const out = await guest.sweepExpiredGuests(Date.now() + 24 * 3600_000 + 1000);
    expect(out.deleted).toBe(1);
    expect(db.rows('recordings').some((r) => r.id === id)).toBe(false);
    expect(Object.keys(files)).toHaveLength(0);
    const row = db.rows('guest_uploads')[0];
    expect(row).toMatchObject({ status: 'deleted', outcome: 'summary', token_hash: null, ip_hash: null, recording_id: null });
    expect(row.device_hash).toBe(guest.sha256(dev(1)));
    // The device still had its one summary.
    expect((await start(dev(1))).body.error.code).toBe('GUEST_USED');
  });

  it('a claimed recording is never deleted by the sweep', async () => {
    const a = await start(dev(1));
    const id = a.body.recording.id;
    finish(id);
    await call('POST', `/api/guest/recordings/${id}/claim`, {}, { 'x-guest-token': a.body.guest_token, 'x-user': USER });
    await guest.sweepExpiredGuests(Date.now() + 48 * 3600_000);
    expect(db.rows('recordings').find((r) => r.id === id)?.user_id).toBe(USER);
  });

  it('backstop: a holder recording older than 25 h with no active row is deleted; device rows purged after 180 days', async () => {
    await guest.guestHolderId();
    db.seed('recordings', { id: 'orphan-1', user_id: HOLDER, file_path: `${HOLDER}/orphan-1.m4a`, status: 'completed', created_at: new Date(Date.now() - 26 * 3600_000).toISOString() });
    db.seed('guest_uploads', { device_hash: 'x', status: 'deleted', created_at: new Date(Date.now() - 181 * 86400_000).toISOString() });
    const out = await guest.sweepExpiredGuests();
    expect(out.orphans).toBe(1);
    expect(out.purged).toBe(1);
  });
});

describe('guest relay', () => {
  it('only the guest\'s own recording path is accepted', async () => {
    const a = await start(dev(1));
    const id = a.body.recording.id;
    const url = (p: string) => `https://proj.supabase.co/storage/v1/object/upload/sign/audio/${p}?token=t`;
    const put = (target: string, rec: string) => fetch(`${base}/api/uploads/relay`, {
      method: 'PUT',
      headers: { 'x-guest-token': a.body.guest_token, 'x-guest-recording': rec, 'x-storage-upload-url': target, 'content-type': 'audio/mp4' },
      body: 'abc',
    });
    expect((await put(url(`${HOLDER}/other-rec.m4a`), id)).status).toBe(400);
    expect((await put(url(`${USER}/${id}.m4a`), id)).status).toBe(400);
    expect((await put(url(`${HOLDER}/${id}.m4a`), 'not-mine')).status).toBe(404);
  });
});
