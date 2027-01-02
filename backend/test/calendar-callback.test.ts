import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import helmet from 'helmet';
import type { AddressInfo } from 'node:net';
import { OAuthExchangeError, oauthProviderCode, callbackProviderCode } from '../src/lib/oauthError.js';
import { findBadRedirectUris } from '../src/lib/startupConfig.js';

const alerts: Array<{ flow: string; code: string; ctx: Record<string, unknown>; throttle?: number }> = [];
vi.mock('../src/lib/alerts.js', () => ({
  reportAlert: (flow: string, code: string, ctx: any = {}, throttle?: number) => { alerts.push({ flow, code, ctx, throttle }); return true; },
}));

const db = {
  state: null as null | Record<string, unknown>,
  upsertError: null as null | { code: string },
  meetingError: null as null | { code: string },
  inserted: [] as any[],
  upserted: [] as any[],
  existingAutoJoin: undefined as undefined | boolean,
  connectionUpdates: [] as Array<{ id: unknown; values: any }>,
};
vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: {
    from: (table: string) => {
      const q: any = {};
      let update: any = null;
      q.select = () => q;
      q.eq = (_c: string, v: unknown) => {
        if (update) { db.connectionUpdates.push({ id: v, values: update }); return Promise.resolve({ error: null }); }
        return q;
      };
      // delete().eq() is awaited as is, or followed by .select() which returns the row removed (once).
      q.delete = () => ({
        eq: () => Object.assign(Promise.resolve({ error: null }), {
          select: async () => { const data = db.state ? [db.state] : []; db.state = null; return { data, error: null }; },
        }),
      });
      q.limit = () => q;
      q.in = () => q; q.gte = () => q; q.lte = () => q;
      q.single = async () => {
        if (table === 'oauth_states') return db.state ? { data: db.state, error: null } : { data: null, error: { code: 'PGRST116' } };
        return { data: null, error: { code: 'PGRST116' } };
      };
      q.maybeSingle = async () => {
        if (table === 'oauth_states') return { data: db.state, error: null };
        if (table === 'calendar_connections') return { data: db.existingAutoJoin === undefined ? null : { auto_join: db.existingAutoJoin }, error: null };
        return { data: null, error: null };
      };
      q.upsert = (row: any) => { db.upserted.push(row); return { select: () => ({ single: async () => (db.upsertError ? { data: null, error: db.upsertError } : { data: { id: 'conn-1' }, error: null }) }) }; };
      q.insert = (row: any) => {
        if (!db.meetingError) db.inserted.push(row);
        const result = db.meetingError ? { data: null, error: db.meetingError } : { data: { id: `m${db.inserted.length}`, join_offset_minutes: 1 }, error: null };
        return Object.assign(Promise.resolve({ error: db.meetingError }), { select: () => ({ single: async () => result }) });
      };
      q.update = (v: any) => { update = v; return q; };
      return q;
    },
  },
}));
vi.mock('../src/middleware/auth.js', () => ({ authenticate: (_r: any, _s: any, n: any) => n(), optionalAuth: (_r: any, _s: any, n: any) => n() }));
const google = {
  exchangeCode: vi.fn(),
  getUserInfo: vi.fn(),
  getUpcomingEvents: vi.fn(),
};
vi.mock('../src/services/googleCalendarService.js', async (orig) => ({
  calendarWasGranted: ((await orig()) as any).calendarWasGranted,
  GoogleCalendarService: google,
  generateOAuthState: () => 's',
  parseOAuthState: (s: string) => (s === 'garbage' ? null : { userId: 'u', client: s.match(/^(web|app)-/)?.[1] }),
  extractMeetingUrl: () => 'https://meet.google.com/abc-defg-hij',
  detectPlatformFromUrl: () => 'google_meet',
}));
vi.mock('../src/services/microsoftCalendarService.js', () => ({
  MicrosoftCalendarService: { exchangeCode: vi.fn(), getUserInfo: vi.fn() },
  extractMicrosoftMeetingUrl: () => null,
  detectMicrosoftPlatformFromUrl: () => 'teams',
}));
const scheduler = { scheduleBotJoin: vi.fn(), cancelScheduledBot: vi.fn(), hasBotBeenSent: vi.fn(async () => false) };
vi.mock('../src/services/botSchedulerService.js', () => scheduler);
const steps: Array<{ name: string; step: string; props: any }> = [];
vi.mock('../src/services/botEvents.js', () => ({ trackBotStep: async (name: string, step: string, _u: string, props: any = {}) => { steps.push({ name, step, props }); } }));
vi.mock('../src/services/encryptionService.js', () => ({ encryptToken: (v: string) => `enc:${v}`, decryptToken: (v: string) => v }));
vi.mock('../src/config/index.js', () => ({ config: { NODE_ENV: 'test' } }));

const { calendarCallbackRouter } = await import('../src/routes/calendar.js');

const DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/130 Safari/537.36';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15) Chrome/130 Mobile Safari/537.36';
async function callback(query: string, provider = 'google', ua = ANDROID) {
  const app = express();
  app.use(helmet());
  app.use('/api/calendar', calendarCallbackRouter);
  const server = app.listen(0);
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/calendar/callback/${provider}?${query}`, { redirect: 'manual', headers: { 'user-agent': ua } });
    const out = { status: res.status, location: res.headers.get('location'), csp: res.headers.get('content-security-policy'), body: await res.text() };
    await new Promise((r) => setTimeout(r, 10)); // initial sync runs after the response
    return out;
  } finally { server.close(); }
}
const only = () => { expect(alerts).toHaveLength(1); return alerts[0]!; };
const validState = () => { db.state = { user_id: 'u', expires_at: new Date(Date.now() + 60_000).toISOString() }; };

beforeEach(() => {
  alerts.length = 0;
  Object.assign(db, { state: null, upsertError: null, meetingError: null, existingAutoJoin: undefined });
  db.upserted.length = 0; steps.length = 0;
  scheduler.scheduleBotJoin.mockReset().mockResolvedValue('job');
  scheduler.cancelScheduledBot.mockReset().mockResolvedValue(undefined);
  db.inserted.length = 0; db.connectionUpdates.length = 0;
  google.exchangeCode.mockReset().mockResolvedValue({ access_token: 'a', refresh_token: 'r', expires_in: 3600 });
  google.getUserInfo.mockReset().mockResolvedValue({ id: 'g', email: 'person@example.com' });
  google.getUpcomingEvents.mockReset().mockResolvedValue([{ id: 'e1', etag: '1', start: { dateTime: '2027-01-01T10:00:00Z' } }]);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('every calendar callback failure is reported with a reason', () => {
  for (const provider of ['google', 'microsoft']) {
    const P = provider.toUpperCase();
    it(`${provider}: the provider refused (known sign-in: never throttled)`, async () => {
      validState();
      const r = await callback('error=access_denied&error_description=AADSTS65004%3A+User+declined+for+someone%40x.com&state=abc', provider);
      expect(r.location).toContain('summaryai://calendar/error');
      expect(only()).toMatchObject({ flow: 'calendar_connect_failed', code: `${P}_PROVIDER_ERROR`, throttle: 0 });
      expect(only().ctx.provider_error).toMatch(/^access_denied( AADSTS65004)?$/);
      expect(JSON.stringify(only().ctx)).not.toContain('@');
    });
    it(`${provider}: a bare visit cannot signal a failed sign-in to the app or opener`, async () => {
      for (const ua of [ANDROID, DESKTOP]) {
        const r = await callback('', provider, ua);
        expect(r.location).toBeNull();
        expect(r.body).toContain('Start a new calendar connection');
        expect(r.body).not.toContain('postMessage');
      }
      expect(alerts).toHaveLength(0);
    });
    it(`${provider}: incomplete returns still report which parameter is missing without its value`, async () => {
      for (const [query, reason] of [['state=abc', 'MISSING_CODE'], ['code=c', 'MISSING_STATE'], ['code=&state=', 'MISSING_PARAMS']] as const) {
        alerts.length = 0;
        const r = await callback(query, provider, DESKTOP);
        expect(r.body).toContain('connect your calendar again');
        expect(only()).toMatchObject({ code: `${P}_${reason}`, throttle: undefined });
        expect(only().ctx).toEqual({ provider, reason });
      }
    });
    it(`${provider}: junk requests are reported but throttled`, async () => {
      await callback('code=c&state=garbage', provider);
      expect(only()).toMatchObject({ code: `${P}_STATE_UNREADABLE`, throttle: undefined });
      alerts.length = 0;
      await callback('code=c&state=unknown', provider);
      expect(only()).toMatchObject({ code: `${P}_STATE_NOT_FOUND`, throttle: undefined });
      alerts.length = 0;
      await callback('error=x&state=unknown', provider);
      expect(only()).toMatchObject({ code: `${P}_PROVIDER_ERROR`, throttle: undefined });
    });
  }
  it('a refusal uses the sign-in up: opening the same URL again is throttled', async () => {
    validState();
    await callback('error=access_denied&state=abc');
    await callback('error=access_denied&state=abc');
    expect(alerts.map((a) => a.throttle)).toEqual([0, undefined]);
  });
  it('expired sign-in', async () => {
    db.state = { user_id: 'u', expires_at: new Date(Date.now() - 1000).toISOString() };
    await callback('code=c&state=abc');
    expect(only()).toMatchObject({ code: 'GOOGLE_STATE_EXPIRED', throttle: 0 });
  });
  it('token exchange refused: carries the provider code', async () => {
    validState();
    google.exchangeCode.mockRejectedValue(new OAuthExchangeError('x', 400, '{"error":"redirect_uri_mismatch","error_description":"secret stuff"}'));
    const r = await callback('code=c&state=abc');
    expect(r.location).toContain('callback_failed');
    expect(only()).toMatchObject({ code: 'GOOGLE_TOKEN_EXCHANGE_FAILED', throttle: 0, ctx: { provider_error: 'redirect_uri_mismatch' } });
  });
  it('profile lookup failed', async () => {
    validState();
    google.getUserInfo.mockRejectedValue(new Error('Failed to get user info'));
    await callback('code=c&state=abc');
    expect(only()).toMatchObject({ code: 'GOOGLE_USERINFO_FAILED', throttle: 0 });
  });
  it('save failed', async () => {
    validState(); db.upsertError = { code: '23505' };
    const r = await callback('code=c&state=abc');
    expect(r.location).toContain('save_failed');
    expect(only()).toMatchObject({ code: 'GOOGLE_SAVE_FAILED', ctx: { code: '23505' } });
  });
});

describe('consent without the calendar box', () => {
  const PROFILE = 'openid https://www.googleapis.com/auth/userinfo.email';
  it('is not saved as connected: the person is told that access was not given', async () => {
    validState();
    google.exchangeCode.mockResolvedValue({ access_token: 'a', expires_in: 3600, scope: PROFILE });
    const r = await callback('code=c&state=abc');
    expect(r.location).toBe('summaryai://calendar/error?message=access_denied');
    expect(only()).toMatchObject({ code: 'GOOGLE_CALENDAR_NOT_GRANTED' });
    expect(google.getUpcomingEvents).not.toHaveBeenCalled();
  });
  it('either calendar permission is enough', async () => {
    validState();
    google.exchangeCode.mockResolvedValue({ access_token: 'a', expires_in: 3600, scope: `${PROFILE} https://www.googleapis.com/auth/calendar.events.readonly` });
    expect((await callback('code=c&state=abc')).location).toContain('calendar/connected');
  });
});

describe('a successful connection', () => {
  it('imports meetings under the saved connection id (it used an empty id, so nothing was imported)', async () => {
    validState();
    const r = await callback('code=c&state=abc');
    expect(r.location).toContain('summaryai://calendar/connected?provider=google');
    expect(db.inserted).toMatchObject([{ calendar_connection_id: 'conn-1', source: 'calendar' }]);
    expect(db.connectionUpdates.map((u) => u.id)).toEqual(['conn-1']);
    expect(alerts).toEqual([]);
  });
  it('a NEW connection records every upcoming meeting: auto-join saved on, the meeting queued for the bot', async () => {
    validState();
    await callback('code=c&state=abc');
    expect(db.upserted[0]).toMatchObject({ auto_join: true });
    expect(db.inserted).toMatchObject([{ auto_join: true, status: 'bot_queued' }]);
    expect(scheduler.scheduleBotJoin).toHaveBeenCalledWith('m1', 'u', '2027-01-01T10:00:00Z', 1);
    expect(steps.map((s) => s.step)).toEqual(expect.arrayContaining(['connected', 'bot_scheduled', 'sync_ok']));
    expect(steps.find((s) => s.step === 'sync_ok')!.props).toMatchObject({ trigger: 'initial', created: 1, scheduled: 1 });
  });
  it('connecting AGAIN keeps an earlier "off": no bot is queued', async () => {
    db.existingAutoJoin = false;
    validState();
    await callback('code=c&state=abc');
    expect(db.upserted[0]).toMatchObject({ auto_join: false });
    expect(db.inserted).toMatchObject([{ auto_join: false, status: 'scheduled' }]);
    expect(scheduler.scheduleBotJoin).not.toHaveBeenCalled();
  });
  it('a meeting that already ended is imported but never gets a bot', async () => {
    google.getUpcomingEvents.mockResolvedValue([{ id: 'e1', etag: '1', start: { dateTime: '2020-01-01T10:00:00Z' }, end: { dateTime: '2020-01-01T11:00:00Z' } }]);
    validState();
    await callback('code=c&state=abc');
    expect(db.inserted).toMatchObject([{ auto_join: false, status: 'scheduled' }]);
    expect(scheduler.scheduleBotJoin).not.toHaveBeenCalled();
  });
  it('runs one sync per connection at a time, so an event is not imported twice', async () => {
    let release!: (events: unknown[]) => void;
    google.getUpcomingEvents.mockReturnValue(new Promise((r) => { release = r; }));
    validState();
    await callback('code=c&state=abc');
    validState();
    await callback('code=c&state=abc'); // the second sync of conn-1 starts while the first is still fetching
    release([{ id: 'e1', etag: '1', start: { dateTime: '2027-01-01T10:00:00Z' } }]);
    await new Promise((r) => setTimeout(r, 10));
    expect(google.getUpcomingEvents).toHaveBeenCalledTimes(1);
    expect(db.inserted).toHaveLength(1);
  });
  it('reports an initial sync that fails and meetings that cannot be saved', async () => {
    validState();
    google.getUpcomingEvents.mockRejectedValueOnce(new Error('403'));
    await callback('code=c&state=abc');
    expect(only()).toMatchObject({ flow: 'calendar_sync_failed', code: 'INITIAL_SYNC_FAILED' });
    alerts.length = 0; validState(); db.meetingError = { code: '22P02' };
    await callback('code=c&state=abc');
    expect(only()).toMatchObject({ flow: 'calendar_sync_failed', code: 'MEETING_WRITE_FAILED', ctx: { code: '22P02' } });
  });
});

describe('web popup pages', () => {
  it('may run their own script under the site security policy, and only that one', async () => {
    validState();
    const r = await callback('code=c&state=abc', 'google', DESKTOP);
    const nonce = r.body.match(/<script nonce="([^"]+)">/)?.[1];
    expect(nonce).toBeTruthy();
    expect(r.csp).toContain(`script-src 'nonce-${nonce}'`);
    expect(r.body).not.toContain('onclick=');
    const script = r.body.split(/<script[^>]*>/)[1]!.split('</script>')[0]!;
    expect(() => new Function(script)).not.toThrow();
  });
  it('do not reflect markup from the query string', async () => {
    const attack = "</script><img src=x onerror=alert(1)>'";
    const r = await callback(`error=${encodeURIComponent(attack)}`, 'google', DESKTOP);
    expect(r.body).not.toContain('<img');
    expect(r.body.match(/<\/script>/g)).toHaveLength(1);
    const script = r.body.split(/<script[^>]*>/)[1]!.split('</script>')[0]!;
    expect(() => new Function(script)).not.toThrow();
  });
});

describe('where the result is sent', () => {
  for (const provider of ['google', 'microsoft']) {
    it(`${provider}: the website used on a phone gets a page, not an app link`, async () => {
      validState();
      const r = await callback('error=access_denied&state=web-1', provider, ANDROID);
      expect(r.location).toBeNull();
      expect(r.body).toContain('Access to your calendar was not given');
    });
    it(`${provider}: a sign-in started in the app returns to the app even with a desktop user agent`, async () => {
      validState();
      const r = await callback('error=access_denied&state=app-1', provider, DESKTOP);
      expect(r.location).toBe('summaryai://calendar/error?message=access_denied');
    });
    it(`${provider}: an organisation that needs an administrator is told so`, async () => {
      validState();
      const r = await callback('error=access_denied&error_description=AADSTS90094%3A+admin+needed&state=app-1', provider);
      expect(r.location).toBe('summaryai://calendar/error?message=admin_consent_required');
      validState();
      const page = await callback('error=consent_required&state=web-1', provider);
      expect(page.body).toContain('needs an administrator');
    });
  }
  it('a user saying no is not mistaken for an administrator block', async () => {
    validState();
    const r = await callback('error=access_denied&error_description=AADSTS65004%3A+declined&state=app-1', 'microsoft');
    expect(r.location).toBe('summaryai://calendar/error?message=access_denied');
  });
});

describe('the web error page', () => {
  it('says what happened in words and stays open so it can be read', async () => {
    const r = await callback('code=c&state=unknown', 'google', DESKTOP);
    expect(r.body).toContain('This sign-in took too long or was already used');
    expect(r.body).not.toContain('>invalid_state<');
    expect(r.body).not.toContain('Closing window');
    const script = r.body.split(/<script[^>]*>/)[1]!.split('</script>')[0]!;
    const closes: string[] = [];
    const button = { addEventListener: () => {} };
    new Function('window', 'document', script)({ close: () => closes.push('closed'), opener: null }, { getElementById: () => button });
    expect(closes).toEqual([]);
  });
  it('never shows an unknown code from the query string', async () => {
    const r = await callback('error=Call+this+number&state=web-1', 'google', DESKTOP);
    expect(r.body.split('<script')[0]).not.toContain('Call this number');
    expect(r.body).toContain('Something went wrong while connecting your calendar');
  });
});

describe('provider error codes', () => {
  it('keeps only codes', () => {
    expect(oauthProviderCode(401, '{"error":"invalid_client","error_codes":[7000222],"error_description":"secret"}')).toBe('invalid_client AADSTS7000222');
    expect(oauthProviderCode(502, '<html>')).toBe('HTTP_502');
    expect(callbackProviderCode(['a b<>', 'c'])).toBe('ab');
  });
});

describe('startup check for the redirect URIs', () => {
  const env = (google: string) => ({
    SERVICE_URL: 'https://summary-ai-backend.fly.dev', GOOGLE_REDIRECT_URI: google,
    MICROSOFT_REDIRECT_URI: 'https://summary-ai-backend.fly.dev/api/calendar/callback/microsoft',
  } as NodeJS.ProcessEnv);
  it('flags a stale Cloud Run address left over from the move to Fly', () => {
    expect(findBadRedirectUris(env('https://summary-ai-backend-000000000000.us-central1.run.app/v1/api/calendar/callback/google')))
      .toEqual([{ name: 'GOOGLE_REDIRECT_URI', host: 'summary-ai-backend-000000000000.us-central1.run.app' }]);
  });
  it('accepts both mounted callback paths and rejects a wrong one', () => {
    expect(findBadRedirectUris(env('https://summary-ai-backend.fly.dev/api/calendar/callback/google'))).toEqual([]);
    expect(findBadRedirectUris(env('https://summary-ai-backend.fly.dev/v1/api/calendar/callback/google'))).toEqual([]);
    expect(findBadRedirectUris(env('https://summary-ai-backend.fly.dev/callback'))).toHaveLength(1);
    expect(findBadRedirectUris(env('not a url'))).toEqual([{ name: 'GOOGLE_REDIRECT_URI', host: 'unparseable' }]);
  });
});
