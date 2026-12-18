import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { FakeDb, type Row } from './helpers-fakeDb.js';

const h = vi.hoisted(() => ({ db: null as any }));
vi.mock('../src/lib/supabase.js', () => ({ get supabaseAdmin() { return h.db; } }));
const alerts = vi.hoisted(() => ({ reportAlert: vi.fn() }));
vi.mock('../src/lib/alerts.js', () => alerts);
vi.mock('../src/middleware/auth.js', () => {
  const use = (req: any, _res: any, next: any) => { req.user = { id: 'u1' }; next(); };
  return { authenticate: use, optionalAuth: use };
});
vi.mock('../src/services/encryptionService.js', () => ({ encryptToken: (v: string) => v, decryptToken: (v: string) => v }));
vi.mock('../src/config/index.js', () => ({ config: { NODE_ENV: 'test', GOOGLE_CLIENT_ID: 'i', GOOGLE_CLIENT_SECRET: 's', MICROSOFT_CLIENT_ID: 'i', MICROSOFT_CLIENT_SECRET: 's' } }));

const { default: router } = await import('../src/routes/calendar.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');
const { extractMeetingUrl } = await import('../src/services/googleCalendarService.js');
const { extractMicrosoftMeetingUrl } = await import('../src/services/microsoftCalendarService.js');

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const event = (id: string) => ({ id, etag: '1', hangoutLink: `https://meet.google.com/${id}`, start: { dateTime: ago(-HOUR) }, end: { dateTime: ago(-2 * HOUR) } });

let db: FakeDb;
let server: Server; let base: string;
const realFetch = globalThis.fetch;
/** What the providers answer: [status, body] by part of the address. */
let provider: Record<string, () => [number, unknown]>;
let asked: string[];

beforeAll(async () => {
  const app = express();
  app.use('/api/calendar', router);
  app.use(errorHandler);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/calendar`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  h.db = db = new FakeDb();
  alerts.reportAlert.mockClear();
  asked = [];
  provider = { 'calendar/v3': () => [200, { items: [event('abc')] }], 'googleapis.com/token': () => [200, { access_token: 'new', expires_in: 3600 }] };
  vi.stubGlobal('fetch', vi.fn(async (url: any, init: any) => {
    if (String(url).startsWith(base)) return realFetch(url, init);
    const key = Object.keys(provider).find((k) => String(url).includes(k));
    if (!key) throw new Error(`unexpected request to ${url}`);
    asked.push(key);
    const [status, body] = provider[key]!();
    return new Response(JSON.stringify(body), { status });
  }));
  for (const m of ['log', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const connect = (over: Row = {}) => db.seed('calendar_connections', {
  id: `conn-${Math.random()}`, user_id: 'u1', provider: 'google', provider_email: 'p', access_token: 'a', refresh_token: 'r',
  token_expires_at: ago(HOUR), sync_enabled: true, last_synced_at: ago(24 * HOUR), ...over,
});
const open = async () => ((await (await fetch(`${base}/connections`)).json()) as any).connections;

describe('opening the app reads the calendar again', () => {
  it('a meeting added after connecting shows up, with the expired access renewed', async () => {
    const c = connect();
    const [shown] = await open();
    expect(db.rows('meetings')).toMatchObject([{ calendar_event_id: 'abc', auto_join: false, calendar_connection_id: c.id }]);
    expect(c.access_token).toBe('new');
    expect(Date.now() - Date.parse(shown.last_synced_at)).toBeLessThan(5000);
  });
  it('a connection whose first import never worked is read too', async () => {
    connect({ last_synced_at: null });
    await open();
    expect(db.rows('meetings')).toHaveLength(1);
  });
  it('not again within ten minutes', async () => {
    connect({ last_synced_at: ago(5 * 60_000) });
    await open();
    expect(asked).toEqual([]);
  });
  it('a failing provider is not asked on every request, and the list still answers', async () => {
    connect();
    provider['calendar/v3'] = () => [500, {}];
    expect(await open()).toMatchObject([{ sync_enabled: true }]);
    const first = asked.length;
    await open();
    expect(asked).toHaveLength(first);
    expect(alerts.reportAlert).toHaveBeenCalledWith('calendar_sync_failed', 'SYNC_ERROR', { provider: 'google' });
  });
  it('somebody else\'s calendar is left alone', async () => {
    connect({ user_id: 'u2' });
    expect(await open()).toEqual([]);
    expect(asked).toEqual([]);
  });
});

describe('a connection only the person can fix', () => {
  const dead: Array<[string, () => void, Row]> = [
    ['access taken back or expired', () => { provider['googleapis.com/token'] = () => [400, { error: 'invalid_grant' }]; }, {}],
    ['no way to renew', () => {}, { refresh_token: null }],
    ['calendar permission missing', () => { provider['calendar/v3'] = () => [403, { error: { errors: [{ reason: 'insufficientPermissions' }] } }]; }, {}],
    ['access refused', () => { provider['calendar/v3'] = () => [401, {}]; }, {}],
    ['Outlook: access taken back', () => { provider['login.microsoftonline.com'] = () => [400, { error: 'invalid_grant', error_codes: [50173] }]; }, { provider: 'microsoft' }],
  ];
  it.each(dead)('%s: marked at once and reported once', async (_n, arrange, over) => {
    arrange();
    connect(over);
    expect(await open()).toMatchObject([{ sync_enabled: false }]);
    await fetch(`${base}/sync`, { method: 'POST' });
    expect(alerts.reportAlert.mock.calls.map((c) => c[1])).toEqual(['RECONNECT_NEEDED']);
  });
  it.each([
    ['our own client refused', () => { provider['googleapis.com/token'] = () => [401, { error: 'invalid_client' }]; }],
    ['Google busy', () => { provider['calendar/v3'] = () => [403, { error: { errors: [{ reason: 'rateLimitExceeded' }] } }]; }],
  ])('%s: not blamed on the person', async (_n, arrange) => {
    arrange();
    connect();
    expect(await open()).toMatchObject([{ sync_enabled: true }]);
  });
  it('switches itself back on when the access works again', async () => {
    connect({ sync_enabled: false });
    expect(await open()).toMatchObject([{ sync_enabled: true }]);
  });
});

it.each([
  ['the short Teams link of newer invitations', 'https://teams.microsoft.com/meet/21234567890123?p=AbCdEf'],
  ['a personal Zoom room', 'https://us02web.zoom.us/my/some.one'],
])('finds %s', (_n, url) => {
  expect(extractMeetingUrl({ description: `Join: <a href="${url}">here</a>` } as any)).toBe(url);
  expect(extractMicrosoftMeetingUrl({ body: { content: `Join ${url}` } } as any)).toBe(url);
});
