import express from 'express';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sent: any[] = [];
vi.mock('../src/config/index.js', () => ({ config: { NODE_ENV: 'test' } }));
vi.mock('../src/lib/failureReporter.js', () => ({ reportUserFailure: (r: any) => { sent.push(r); }, reportBackendError: () => {}, reportFailure: () => {} }));
const { personalFailures, noteRecordingResult, RECORDING_RESULT } = await import('../src/lib/personalFailures.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { z } = await import('zod');

const A = 'fe6a0000-1111-4222-8333-444444444444';
let server: any; let base = '';

beforeEach(async () => {
  sent.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const app = express();
  app.use(express.json());
  app.use(personalFailures.express());
  const r = express.Router();
  r.use((req: any, _res, next) => { if (req.headers.authorization) req.user = { id: A, email: 'person@example.com' }; next(); });
  // As the real create route: the zod limit throws and the global error handler answers.
  r.post('/', (req, res, next) => { try { z.object({ duration_seconds: z.number().max(14400) }).parse(req.body); res.status(201).json({ id: 'x' }); } catch (e) { next(e); } });
  r.post('/:id/complete', (_req, res) => { res.json({ ok: true }); });
  app.use('/api/recordings', r);
  app.use(errorHandler);
  server = app.listen(0); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => { server.close(); vi.restoreAllMocks(); });
const post = (path: string, body: object, auth = true) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(auth ? { authorization: 'x' } : {}) }, body: JSON.stringify(body) });

describe('a refused recording', () => {
  it('over the length limit names the route, the status and the field, with the account id and nothing else about the person', async () => {
    expect((await post('/api/recordings', { duration_seconds: 20000, title: 'Secret' })).status).toBe(400);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ kind: 'refusal', flow: 'POST /api/recordings', message: 'HTTP 400 VALIDATION_ERROR', context: { status: '400', code: 'VALIDATION_ERROR', field: 'duration_seconds' }, userRef: A });
  });
  it('then accepted: told once; a finished upload also ends the failure the app reports itself', async () => {
    await post('/api/recordings', { duration_seconds: 20000 });
    await post('/api/recordings', { duration_seconds: 60 });
    await post('/api/recordings/abc/complete', {});
    await vi.waitFor(() => expect(sent.map((s) => `${s.kind} ${s.flow}`)).toEqual(['refusal POST /api/recordings', 'recovered POST /api/recordings', 'recovered recording_upload']));
  });
  it('says nothing about someone who is not signed in', async () => {
    expect((await post('/api/recordings', { duration_seconds: 20000 }, false)).status).toBe(400);
    await new Promise((r) => setTimeout(r, 30));
    expect(sent).toEqual([]);
  });
});

it('an empty result is recorded, a full one ends it', () => {
  noteRecordingResult(A, 'NO_SPEECH', 'upload'); noteRecordingResult(A, null);
  expect(sent.map((s) => [s.kind, s.flow, s.message])).toEqual([['refusal', RECORDING_RESULT, 'NO_SPEECH'], ['recovered', RECORDING_RESULT, 'worked after failing'], ['recovered', 'recording_failed', 'worked after failing']]);
});
