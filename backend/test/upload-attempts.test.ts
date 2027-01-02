// A retried upload reuses the row of the first attempt; two different recordings always end up as two rows with their own audio.
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { FakeDb, type Row } from './helpers-fakeDb.js';

const ME = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const h = vi.hoisted(() => ({ db: null as any, files: new Map<string, string>(), user: '', listFails: false }));

vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: {
    from: (t: string) => h.db.from(t),
    storage: {
      from: () => ({
        createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://storage.test/${path}` }, error: null }),
        list: async (dir: string, o: { search?: string }) => h.listFails ? { data: null, error: { message: 'down' } } : {
          data: [...h.files].filter(([p]) => p.startsWith(`${dir}/`) && p.slice(dir.length + 1).includes(o.search ?? ''))
            .map(([p, body]) => ({ name: p.slice(dir.length + 1), metadata: { size: Buffer.byteLength(body), eTag: `"${createHash('md5').update(body).digest('hex')}"` } })),
          error: null,
        },
        remove: async (paths: string[]) => { paths.forEach((p) => h.files.delete(p)); return { error: null }; },
      }),
    },
  },
}));
vi.mock('../src/middleware/auth.js', () => {
  const as = (req: any, _res: any, next: any) => { req.user = { id: h.user }; next(); };
  return { authenticate: as, optionalAuth: as };
});
const trigger = vi.hoisted(() => vi.fn(async (id: string) => ({ id: `job-${id}` })));
vi.mock('../src/services/processingService.js', () => ({ triggerProcessing: trigger }));
vi.mock('../src/routes/questions.js', async () => ({ default: (await import('express')).Router() }));
vi.mock('../src/lib/failureReporter.js', () => ({ reportFailure: vi.fn(), reportBackendError: vi.fn() }));
vi.mock('../src/config/index.js', () => ({ config: { MAX_RECORDING_DURATION_SECONDS: 14400, MAX_AUDIO_FILE_SIZE_MB: 500, STORAGE_BUCKET_AUDIO: 'recordings-audio', UPLOAD_URL_EXPIRY_SECONDS: 3600 } }));
vi.mock('../src/services/freeTier.js', () => ({ FREE_TIER_RECORDING_LIMIT: 3, CREATE_RECORDING_WINDOW_MS: 1000, CREATE_RECORDING_MAX_PER_WINDOW: 10_000, isBlockedByLegacyRecordingLimit: async () => false }));

const { default: router } = await import('../src/routes/recordings.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { recoverLandedUploads } = await import('../src/services/abandonedUploadRecovery.js');

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use('/r', router);
  app.use(errorHandler);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/r`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb();
  db.unique = [['recordings', 'id'], ['recordings', 'user_id', 'client_recording_id']];
  h.db = db; h.files.clear(); h.user = ME; h.listFails = false;
  trigger.mockClear();
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

const AUDIO = 'the-first-recording!';
const TWIN = 'another-one-same-len';
const rows = () => db.rows('recordings');
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};
const create = async (over: Row = {}) => {
  const r = await call('POST', '', { title: 'Recording', duration_seconds: 31, file_size_bytes: AUDIO.length, content_type: 'audio/mp4', ...over });
  const row = rows().find((x) => x.id === r.body.recording?.id);
  if (row) { row.source ??= 'upload'; row.created_at = new Date().toISOString(); row.meeting_id ??= null; }
  return { ...r, id: r.body.recording?.id as string, path: String(r.body.upload?.url).replace('https://storage.test/', '') };
};
const put = (c: { path: string }, audio = AUDIO) => { h.files.set(c.path, audio); };
const complete = (id: string) => call('POST', `/${id}/complete-upload`, { file_size_bytes: AUDIO.length });
/** Which audio ended up in which row. */
const audioOfRows = () => rows().map((r) => h.files.get(r.file_path)).sort();

describe('installed apps (no client id)', () => {
  it('an attempt that never arrived is taken over by the next one: one row, completed once', async () => {
    const a = await create();
    const b = await create();
    const c = await create();
    expect(new Set([a.id, b.id, c.id]).size).toBe(1);
    expect(new Set([a.path, b.path, c.path]).size).toBe(3); // no attempt can write over another
    put(c);
    expect((await complete(c.id)).status).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'uploaded', file_path: c.path });
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it('the first file did arrive but was never completed (12 December): the retry ends in the same row, with one file', async () => {
    const a = await create();
    put(a);
    const b = await create();
    expect(b.id).toBe(a.id);
    put(b);
    expect((await complete(b.id)).status).toBe(200);
    expect(rows()).toHaveLength(1);
    expect([...h.files.keys()]).toEqual([a.path]);
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it('a retry while the first attempt is already being transcribed: same row, not processed again', async () => {
    const a = await create(); put(a); await complete(a.id);
    rows()[0].status = 'transcribing';
    const b = await create(); put(b);
    const done = await complete(b.id);
    expect(done).toMatchObject({ status: 200, body: { recording: { id: a.id, status: 'transcribing' } } });
    expect(rows()).toHaveLength(1);
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it('an attempt already marked FAILED_UPLOAD is revived; one that failed in processing is not', async () => {
    const a = await create();
    Object.assign(rows()[0], { status: 'failed', error_code: 'FAILED_UPLOAD', error_message: 'x' });
    expect((await create()).id).toBe(a.id);
    expect(rows()[0]).toMatchObject({ status: 'uploading', error_code: null, error_message: null });
    Object.assign(rows()[0], { status: 'failed', error_code: 'PROCESSING_ERROR' });
    expect((await create()).id).not.toBe(a.id);
  });

  it('is not matched: another length, title, size, type, language, template, person, a bot recording, a finished one, an old one', async () => {
    const a = await create();
    for (const over of [{ duration_seconds: 32 }, { title: 'Other' }, { file_size_bytes: AUDIO.length + 1 }, { content_type: 'audio/webm' }, { output_language: 'fr' }, { recording_type: 'lecture' }, { summary_template: 'general' }]) {
      expect((await create(over)).id, JSON.stringify(over)).not.toBe(a.id);
    }
    h.user = OTHER;
    expect((await create()).id).not.toBe(a.id);
    h.user = ME;
    for (const patch of [{ meeting_id: 'm' }, { status: 'completed' }, { created_at: new Date(Date.now() - 73 * 3600_000).toISOString() }]) {
      db.tables.recordings = [];
      const first = await create();
      Object.assign(rows()[0], patch);
      expect((await create()).id, JSON.stringify(patch)).not.toBe(first.id);
    }
  });
});

describe('two different recordings that look the same (seen in production: same title, length and byte size)', () => {
  // a and b are created back to back, so b is offered a's row. Every order of arrival must keep both.
  const orders: Array<[string, Array<'putA' | 'putB' | 'doneA' | 'doneB'>]> = [
    ['one after the other', ['putA', 'doneA', 'putB', 'doneB']],
    ['second first', ['putB', 'doneB', 'putA', 'doneA']],
    ['both arrive, then both complete', ['putA', 'putB', 'doneA', 'doneB']],
    ['both arrive, completed the other way round', ['putB', 'putA', 'doneB', 'doneA']],
    ['only the second completes', ['putA', 'putB', 'doneB']],
  ];
  for (const [name, steps] of orders) {
    it(name, async () => {
      const a = await create();
      const b = await create();
      expect(b.id).toBe(a.id);
      for (const s of steps) {
        if (s === 'putA') put(a);
        else if (s === 'putB') put(b, TWIN);
        else expect((await complete(a.id)).status).toBe(200);
      }
      expect(audioOfRows()).toEqual([AUDIO, TWIN].sort());
      expect(new Set(trigger.mock.calls.map((c) => c[0]))).toEqual(new Set(rows().map((r) => r.id)));
      expect(trigger).toHaveBeenCalledTimes(2);
    });
  }

  it('without a checksum from storage the two are kept apart', async () => {
    const a = await create(); const b = await create();
    put(a); put(b);
    const { supabaseAdmin } = await import('../src/lib/supabase.js');
    const bucket = supabaseAdmin.storage.from('x');
    const spy = vi.spyOn(supabaseAdmin.storage, 'from').mockReturnValue({ ...bucket, list: async (d: string, o: any) => { const r: any = await (bucket as any).list(d, o); r.data.forEach((f: any) => delete f.metadata.eTag); return r; } } as any);
    expect((await complete(a.id)).status).toBe(200);
    spy.mockRestore();
    expect(rows()).toHaveLength(2);
    expect(h.files.size).toBe(2);
  });
});

describe('apps that send client_recording_id', () => {
  const ID = 'aaaaaaaa-0000-4000-8000-000000000001';

  it('the same id is the same row, whatever its state, and an audio that arrived is not sent again', async () => {
    const a = await create({ client_recording_id: ID });
    expect(a.body.already_uploaded).toBe(false);
    const again = await create({ client_recording_id: ID, title: 'Renamed' });
    expect(again).toMatchObject({ id: a.id, body: { already_uploaded: false, recording: { title: 'Renamed' } } });
    put(a);
    const third = await create({ client_recording_id: ID });
    expect(third).toMatchObject({ id: a.id, body: { already_uploaded: true } });
    expect((await complete(a.id)).status).toBe(200);
    rows()[0].status = 'completed';
    expect(await create({ client_recording_id: ID })).toMatchObject({ id: a.id, body: { already_uploaded: true } });
    expect((await complete(a.id)).body.recording.status).toBe('completed');
    expect(rows()).toHaveLength(1);
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it('a different id is a different recording, however alike the two are', async () => {
    const a = await create({ client_recording_id: ID });
    const b = await create({ client_recording_id: 'aaaaaaaa-0000-4000-8000-000000000002' });
    const old = await create();
    expect(new Set([a.id, b.id, old.id]).size).toBe(3);
  });

  it("another person's id never matches", async () => {
    const a = await create({ client_recording_id: ID });
    h.user = OTHER;
    expect((await create({ client_recording_id: ID })).id).not.toBe(a.id);
  });

  it('an app updated between two attempts still finds the row it made before the update', async () => {
    const a = await create();
    expect((await create({ client_recording_id: ID })).id).toBe(a.id);
  });

  it('two attempts at the same moment: the unique index refuses the second insert and the row is reused', async () => {
    const [a, b] = await Promise.all([create({ client_recording_id: ID }), create({ client_recording_id: ID })]);
    expect(a.id).toBe(b.id);
    expect(rows()).toHaveLength(1);
  });

  it('works before migration 043 is applied', async () => {
    db.missing.add('recordings.client_recording_id');
    const a = await create({ client_recording_id: ID });
    expect(a.status).toBe(201);
    expect('client_recording_id' in rows()[0]).toBe(false);
    expect((await create({ client_recording_id: ID })).id).toBe(a.id);
  });
});

describe('around it', () => {
  it('complete-upload: nothing arrived is 422, a wrong size is 422, repeated is 200 without a second job', async () => {
    const a = await create();
    expect((await complete(a.id)).status).toBe(422);
    put(a, 'short');
    expect((await complete(a.id)).status).toBe(422);
    put(a);
    expect((await complete(a.id)).status).toBe(200);
    expect((await complete(a.id)).status).toBe(200);
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  it('a retry whose file arrived without complete-upload is recovered by the sweeper', async () => {
    await create();
    const b = await create();
    put(b);
    Object.assign(rows()[0], { updated_at: new Date(Date.now() - 2 * 3600_000).toISOString() });
    expect(await recoverLandedUploads()).toBe(1);
    expect(rows()[0]).toMatchObject({ status: 'uploaded', file_path: b.path });
  });

  it('deleting a recording removes the files of its other attempts, but not one that has its own row', async () => {
    const a = await create(); const b = await create(); const c = await create();
    put(a); put(b, TWIN);
    await complete(a.id);
    put(c);
    expect((await call('DELETE', `/${a.id}`)).status).toBe(204);
    expect([...h.files.values()]).toEqual([TWIN]);
    expect(rows()).toHaveLength(1);
  });
});
