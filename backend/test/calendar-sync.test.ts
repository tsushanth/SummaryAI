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
const scheduler = vi.hoisted(() => ({ scheduleBotJoin: vi.fn(), cancelScheduledBot: vi.fn(), hasBotBeenSent: vi.fn(async () => false) }));
vi.mock('../src/services/botSchedulerService.js', () => scheduler);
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
  app.use(express.json());
  app.use('/api/calendar', router);
  app.use(errorHandler);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/calendar`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  h.db = db = new FakeDb();
  alerts.reportAlert.mockClear();
  scheduler.scheduleBotJoin.mockReset().mockResolvedValue('job');
  scheduler.cancelScheduledBot.mockReset().mockResolvedValue(undefined);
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
    expect(alerts.reportAlert).toHaveBeenCalledWith('calendar_sync_failed', 'SYNC_ERROR', { provider: 'google', trigger: 'app_open' });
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

describe('calendar auto-join (10 of 11 people who connected a calendar never got a bot)', () => {
  const steps = (step: string) => db.rows('activation_events').filter((r) => r.name === 'calendar_step' && r.props.step === step);
  it('a connection with auto-join queues the bot for each upcoming video meeting and says which one is next', async () => {
    const c = connect({ auto_join: true });
    const [shown] = await open();
    expect(db.rows('meetings')).toMatchObject([{ auto_join: true, status: 'bot_queued' }]);
    const m = db.rows('meetings')[0]!;
    expect(scheduler.scheduleBotJoin).toHaveBeenCalledWith(m.id, 'u1', m.scheduled_start, 1);
    expect(shown).toMatchObject({ id: c.id, auto_join: true, upcoming_meetings: 1, next_recorded_meeting: { id: m.id, platform: 'google_meet' } });
    expect(steps('bot_scheduled')).toHaveLength(1);
    expect(steps('sync_ok')[0]!.props).toMatchObject({ trigger: 'app_open', created: 1, scheduled: 1 });
  });
  it('without auto-join nothing is queued, and the app still shows the meeting count', async () => {
    connect();
    const [shown] = await open();
    expect(scheduler.scheduleBotJoin).not.toHaveBeenCalled();
    expect(shown).toMatchObject({ auto_join: false, upcoming_meetings: 1, next_recorded_meeting: null });
  });
  it('the off switch cancels the queued bots; the on switch queues them again', async () => {
    connect({ auto_join: true });
    await open();
    const offRes = await fetch(`${base}/connections/google`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ auto_join: false }) });
    const off = await offRes.json() as any;
    expect({ status: offRes.status, off }).toMatchObject({ status: 200 });
    expect(off.connections).toMatchObject([{ auto_join: false, next_recorded_meeting: null }]);
    expect(scheduler.cancelScheduledBot).toHaveBeenCalledTimes(1);
    expect(db.rows('meetings')).toMatchObject([{ auto_join: false, status: 'scheduled' }]);
    expect(steps('auto_join_off')).toHaveLength(1);
    const on = await (await fetch(`${base}/connections/google`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ auto_join: true }) })).json() as any;
    expect(on.connections[0].next_recorded_meeting).not.toBeNull();
    expect(scheduler.scheduleBotJoin).toHaveBeenCalledTimes(2);
  });
  it('a meeting someone turned off is not turned back on by the next read', async () => {
    connect({ auto_join: true });
    await open();
    const m = db.rows('meetings')[0]!;
    Object.assign(m, { auto_join: false, status: 'scheduled' });
    provider['calendar/v3'] = () => [200, { items: [{ ...event('abc'), etag: '2' }] }];
    await fetch(`${base}/sync`, { method: 'POST' });
    expect(db.rows('meetings')[0]!.calendar_event_etag).toBe('2');
    expect(db.rows('meetings')).toMatchObject([{ auto_join: false, status: 'scheduled' }]);
    expect(scheduler.scheduleBotJoin).toHaveBeenCalledTimes(1);
  });
  it('a meeting moved in the calendar moves its queued bot to the new start', async () => {
    connect({ auto_join: true });
    await open();
    const newStart = ago(-3 * HOUR);
    provider['calendar/v3'] = () => [200, { items: [{ ...event('abc'), etag: '2', start: { dateTime: newStart }, end: { dateTime: ago(-4 * HOUR) } }] }];
    await fetch(`${base}/sync`, { method: 'POST' });
    const m = db.rows('meetings')[0]!;
    expect(scheduler.cancelScheduledBot).toHaveBeenCalledWith(m.id);
    expect(scheduler.scheduleBotJoin).toHaveBeenLastCalledWith(m.id, 'u1', newStart, 1);
    expect(scheduler.scheduleBotJoin).toHaveBeenCalledTimes(2);
  });
  it('a moved meeting whose bot was already sent to Recall gets no second bot', async () => {
    connect({ auto_join: true });
    await open();
    scheduler.hasBotBeenSent.mockResolvedValueOnce(true);
    provider['calendar/v3'] = () => [200, { items: [{ ...event('abc'), etag: '2', start: { dateTime: ago(-3 * HOUR) } }] }];
    await fetch(`${base}/sync`, { method: 'POST' });
    expect(scheduler.cancelScheduledBot).not.toHaveBeenCalled();
    expect(scheduler.scheduleBotJoin).toHaveBeenCalledTimes(1);
  });
  it('a meeting removed from the calendar loses its bot and its row', async () => {
    connect({ auto_join: true });
    await open();
    provider['calendar/v3'] = () => [200, { items: [] }];
    await fetch(`${base}/sync`, { method: 'POST' });
    expect(db.rows('meetings')).toEqual([]);
    expect(scheduler.cancelScheduledBot).toHaveBeenCalledTimes(1);
  });
  it('a full page of events (may be cut short) removes nothing', async () => {
    connect();
    await open();
    provider['calendar/v3'] = () => [200, { items: Array.from({ length: 100 }, (_, i) => ({ id: `x${i}`, etag: '1', start: { dateTime: ago(-HOUR) } })) }];
    await fetch(`${base}/sync`, { method: 'POST' });
    expect(db.rows('meetings').map((r) => r.calendar_event_id)).toContain('abc');
  });
  it('the background pass reads calendars without the app and skips ones read lately', async () => {
    const { runCalendarSyncPass } = await import('../src/routes/calendar.js');
    connect({ auto_join: true });
    connect({ user_id: 'u2', last_synced_at: ago(60_000) });
    expect(await runCalendarSyncPass()).toEqual({ synced: 1, failed: 0 });
    expect(db.rows('meetings')).toMatchObject([{ user_id: 'u1', status: 'bot_queued' }]);
  });
});
