/**
 * Central server-error reporting (middleware/serverErrorReporter.ts): a real Express app, the real failure reporter, and a
 * stubbed fetch. Nothing is posted to the live reporter.
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../src/config/index.js', () => ({ config: { NODE_ENV: 'production' } }));

const REPORTER = 'https://app-failure-reporter.t-sushanth.workers.dev/v1/report';
let reports: any[] = [];

vi.stubEnv('NODE_ENV', 'production');
vi.stubEnv('FAILURE_REPORTER_DISABLED', '0');
vi.stubEnv('FAILURE_REPORTER_FORCE', '1'); // the reporter is off under vitest; this file stubs fetch itself
const realFetch = globalThis.fetch;
vi.stubGlobal('fetch', async (url: any, init: any) => {
  if (String(url) === REPORTER) { reports.push(JSON.parse(init.body)); return new Response('{}', { status: 202 }); }
  throw new Error(`unexpected fetch ${url}`);
});

const express = (await import('express')).default;
const { serverErrorReporter, installRouteTemplateCapture, REPORTED } = await import('../src/middleware/serverErrorReporter.js');
const { errorHandler, asyncHandler, Errors } = await import('../src/middleware/errorHandler.js');

let server: http.Server;
let base: string;

beforeAll(async () => {
  installRouteTemplateCapture();
  const app = express();
  app.use(serverErrorReporter);
  app.use(express.json());
  const api = express.Router();
  api.post('/recordings/:id/retry', asyncHandler(async () => { throw new TypeError('cannot read properties of undefined\nsecond line'); }));
  api.get('/busy', (_req, res) => { res.status(503).json({ error: 'busy' }); });
  api.get('/missing/:id', () => { throw Errors.notFound('Recording'); });
  api.get('/app-error', () => { throw Errors.internal('db down'); });
  api.get('/self-reported', (_req, res) => { (res.locals as any)[REPORTED] = true; res.status(500).json({}); });
  api.get('/ok', (_req, res) => { res.json({ ok: true }); });
  app.use('/v1', api);
  app.use(errorHandler);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  server = await new Promise<http.Server>(r => { const s = app.listen(0, () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => { server?.close(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
beforeEach(() => { reports = []; });

async function call(method: string, path: string, body?: unknown): Promise<number> {
  const res = await realFetch(`${base}${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json', Authorization: 'Bearer secret-token-123' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  await res.text();
  await new Promise(r => setTimeout(r, 20)); // the report is fire-and-forget after 'finish'
  return res.status;
}

describe('central server-error reporting', () => {
  it('a throwing route sends one backend_error with the route template, status, class and stack, and nothing from the request', async () => {
    const status = await call('POST', '/v1/recordings/rec_abcDEF/retry?email=a@b.co&token=xyz', { transcript: 'private words' });
    expect(status).toBe(500);
    expect(reports).toHaveLength(1);
    const r = reports[0];
    expect(r.kind).toBe('backend_error');
    expect(r.platform).toBe('backend');
    expect(r.flow).toBe('POST /v1/recordings/:id/retry');
    expect(r.message).toBe('HTTP 500: TypeError: cannot read properties of undefined');
    expect(r.context).toEqual({ status: '500' });
    expect(r.stack).toContain('TypeError');
    const raw = JSON.stringify(r);
    for (const leaked of ['private words', 'a@b.co', 'token=', 'secret-token-123', 'rec_abcDEF']) expect(raw).not.toContain(leaked);
    expect(r.flow).not.toContain('?');
  });

  it('a deliberate 503 sent by a handler is one report', async () => {
    expect(await call('GET', '/v1/busy')).toBe(503);
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ kind: 'backend_error', flow: 'GET /v1/busy', context: { status: '503' } });
    expect(reports[0].message).toBe('HTTP 503: ServerErrorResponse: route answered 503');
  });

  it('an AppError 5xx answered by errorHandler is reported once, not twice', async () => {
    expect(await call('GET', '/v1/app-error')).toBe(500);
    expect(reports).toHaveLength(1);
    expect(reports[0].message).toBe('HTTP 500: AppError: db down');
  });

  it('4xx and 2xx are not reported', async () => {
    expect(await call('GET', '/v1/missing/12345')).toBe(404);
    expect(await call('GET', '/v1/nowhere')).toBe(404);
    expect(await call('GET', '/v1/ok')).toBe(200);
    expect(reports).toHaveLength(0);
  });

  it('a 5xx the handler already reported is not reported again', async () => {
    expect(await call('GET', '/v1/self-reported')).toBe(500);
    expect(reports).toHaveLength(0);
  });
});
