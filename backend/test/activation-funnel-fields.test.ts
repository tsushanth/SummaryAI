import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';

vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: {} }));
vi.mock('../src/config/index.js', () => ({ config: {} }));

const { createActivationRouter } = await import('../src/routes/activation.js');
const {
  INSTALL_LABELS, CAMPAIGN_TAGS, UI_LANGUAGES, REFERRER_MEDIUM, funnelFieldsEnabled, closeFunnelProps, normalizeUiLanguage,
  validateEvent, validateAttribution, createLimiter,
} = await import('../src/services/activationEvents.js');
const { TRANSCRIPTION_LANGUAGES } = await import('../src/lib/transcriptionLanguage.js');

const ANON = 'a1b2c3d4-e5f6-4a7b-8c9d-0123456789ab';
const UID = '11111111-1111-4111-8111-111111111111';
const here = (p: string) => path.join(__dirname, p);
const fixture = JSON.parse(fs.readFileSync(here('fixtures/install-referrer-labels.json'), 'utf8'));

describe('the closed lists', () => {
  it('labels and campaign tags equal the shared fixture (the Android parser test reads the same file)', () => {
    expect([...INSTALL_LABELS]).toEqual(fixture.labels);
    expect([...CAMPAIGN_TAGS]).toEqual(fixture.campaign_tags);
  });
  it('UI languages are exactly the base tags of the app locale list', () => {
    const xml = fs.readFileSync(here('../../android/app/src/main/res/xml/locales_config.xml'), 'utf8');
    const tags = [...xml.matchAll(/<locale android:name="([^"]+)"/g)].map((m) => m[1].split('-')[0].toLowerCase());
    expect([...new Set(tags)].sort()).toEqual([...UI_LANGUAGES].sort());
  });
  it('every UI language that can be picked as a transcription language is in the catalog spelling', () => {
    const catalog = new Set(TRANSCRIPTION_LANGUAGES.map((l) => l.code));
    expect(catalog.has('ru') && catalog.has('id') && catalog.has('hi')).toBe(true);
  });
  it('the flag is on only for exactly "true"', () => {
    expect(funnelFieldsEnabled({})).toBe(false);
    for (const v of ['1', 'TRUE', 'yes', ' true', 'false', '']) expect(funnelFieldsEnabled({ ACTIVATION_FUNNEL_FIELDS_ENABLED: v }), v).toBe(false);
    expect(funnelFieldsEnabled({ ACTIVATION_FUNNEL_FIELDS_ENABLED: 'true' })).toBe(true);
  });
});

describe('flag off: identical to the behaviour before this change', () => {
  const body = (props: Record<string, unknown>) => ({ anon_id: ANON, name: 'landed', platform: 'android', app_version: '1.7.20', props });
  // What the unchanged sanitizer stores for these inputs: any short enum string passes, country included.
  const corpus: Array<[Record<string, unknown>, Record<string, unknown>]> = [
    [{ ref: 'weird_label', camp: 'spring', ui_lang: 'xx', rec_lang: 'klingon', country: 'RU', kind: 'maybe' }, { ref: 'weird_label', camp: 'spring', ui_lang: 'xx', rec_lang: 'klingon', country: 'RU', kind: 'maybe' }],
    [{ ref: 'ADS', ui_lang: 'ru-RU' }, { ref: 'ADS', ui_lang: 'ru-RU' }],
    [{ ref: 'has space', ui_lang: 'a'.repeat(41), step: 'tap', n: 3, ok: true, obj: { a: 1 } }, { step: 'tap', n: 3, ok: true }],
  ];
  it.each(corpus)('validateEvent keeps %j as it was', (input, expected) => {
    expect(validateEvent(body(input), null)!.props).toEqual(expected);
    expect(validateEvent(body(input), null, { funnelFields: false })!.props).toEqual(expected);
  });
  it('validateAttribution leaves an android row as it was (host and path kept, any source kept)', () => {
    const b = { anon_id: ANON, platform: 'android', utm_source: 'Partner', utm_medium: 'x', utm_campaign: 'Spring', referrer_host: 'Example.com', landing_path: '/a/b' };
    const expected = { user_id: UID, anon_id: ANON, utm_source: 'partner', utm_medium: 'x', utm_campaign: 'spring', referrer_host: 'example.com', landing_path: '/a/b', platform: 'android' };
    expect(validateAttribution(b, UID)).toEqual(expected);
    expect(validateAttribution(b, UID, { funnelFields: false })).toEqual(expected);
  });
});

describe('flag on: closed fields', () => {
  const ev = (props: Record<string, unknown>) => validateEvent({ anon_id: ANON, name: 'landed', platform: 'android', props }, null, { funnelFields: true })!.props;

  it('keeps every allowed value as is', () => {
    expect(ev({ ref: 'ads', camp: 'exp100_m', ui_lang: 'ru', rec_lang: 'auto', kind: 'fresh' })).toEqual({ ref: 'ads', camp: 'exp100_m', ui_lang: 'ru', rec_lang: 'auto', kind: 'fresh' });
    for (const l of INSTALL_LABELS) expect(ev({ ref: l }).ref).toBe(l);
    for (const l of UI_LANGUAGES) expect(ev({ ui_lang: l }).ui_lang).toBe(l);
    for (const l of TRANSCRIPTION_LANGUAGES) expect(ev({ rec_lang: l.code }).rec_lang).toBe(l.code);
  });
  it('an unknown value becomes other (campaign: none) and the event still counts', () => {
    expect(ev({ ref: 'telegram', camp: 'spring_sale', ui_lang: 'xx', rec_lang: 'klingon' })).toEqual({ ref: 'other', camp: 'none', ui_lang: 'other', rec_lang: 'other' });
    expect(ev({ ref: 7, ui_lang: true })).toEqual({ ref: 'other', ui_lang: 'other' });
  });
  it('regions, case and old codes are folded to the base tag', () => {
    expect(ev({ ui_lang: 'PT-br' }).ui_lang).toBe('pt');
    expect(ev({ ui_lang: 'zh_TW' }).ui_lang).toBe('zh');
    expect(ev({ ui_lang: 'in' }).ui_lang).toBe('id');
    expect(ev({ rec_lang: 'zh-TW' }).rec_lang).toBe('zh');
    expect(ev({ rec_lang: 'iw' }).rec_lang).toBe('he');
    expect(ev({ ref: 'ADS', camp: 'EXP100_M' })).toEqual({ ref: 'ads', camp: 'exp100_m' });
    expect(normalizeUiLanguage(undefined)).toBe('other');
  });
  it('a client can never set country; it is dropped, everything else stays', () => {
    expect(ev({ country: 'RU', ref: 'ads', step: 'tap' })).toEqual({ ref: 'ads', step: 'tap' });
    expect(closeFunnelProps({ country: 'NG' })).toEqual({});
  });
  it('kind outside fresh/update is dropped', () => {
    expect(ev({ kind: 'weird' })).toEqual({});
    expect(ev({ kind: 'UPDATE' })).toEqual({ kind: 'update' });
  });
  it('the sender test mark survives, other props are untouched, and the 8-key limit still holds', () => {
    expect(ev({ test: true, ref: 'none' })).toEqual({ test: true, ref: 'none' });
    expect(ev({ step: 'stop_ok', seconds: 12, peak: 3 })).toEqual({ step: 'stop_ok', seconds: 12, peak: 3 });
    const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(ev(many)).length).toBe(8);
  });
});

describe('flag on: android install label on the attribution row', () => {
  const att = (b: Record<string, unknown>) => validateAttribution({ anon_id: ANON, platform: 'android', ...b }, UID, { funnelFields: true });
  it('keeps label, the fixed medium and a listed tag', () => {
    expect(att({ utm_source: 'ads', utm_medium: REFERRER_MEDIUM, utm_campaign: 'exp100_m' })).toMatchObject({ utm_source: 'ads', utm_medium: 'play_referrer', utm_campaign: 'exp100_m', platform: 'android' });
  });
  it('closes everything else and drops host and path', () => {
    expect(att({ utm_source: 'partner-x', utm_medium: 'cpc', utm_campaign: 'spring', referrer_host: 'a.com', landing_path: '/x' })).toMatchObject({
      utm_source: 'other', utm_medium: null, utm_campaign: null, referrer_host: null, landing_path: null,
    });
  });
  it('web rows are not touched by the flag', () => {
    const w = validateAttribution({ anon_id: ANON, platform: 'web', utm_source: 'outreach', utm_campaign: 'x', referrer_host: 'a.com', landing_path: '/p' }, UID, { funnelFields: true });
    expect(w).toMatchObject({ utm_source: 'outreach', utm_campaign: 'x', referrer_host: 'a.com', landing_path: '/p', platform: 'web' });
  });
});

describe('route wiring', () => {
  let funnel = false;
  let events: any[] = [];
  let attributions: any[] = [];
  function build() {
    const app = express();
    app.use(express.json());
    app.use('/api/activation', createActivationRouter({
      enabled: () => true, funnelFields: () => funnel, outreachEnabled: () => false,
      insertEvent: async (r) => { events.push(r); }, insertAttribution: async (r) => { attributions.push(r); return true; },
      resolveUser: async () => null, limiter: createLimiter(),
    }, (req: any, _res: any, next: any) => { req.user = { id: UID, email: 'a@example.com' }; next(); }));
    return app;
  }
  async function post(p: string, body: unknown) {
    const server = build().listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}/api/activation${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' }, body: JSON.stringify(body) });
      return res.status;
    } finally { server.close(); }
  }
  beforeEach(() => { funnel = false; events = []; attributions = []; });

  const event = { anon_id: ANON, name: 'landed', platform: 'android', props: { ref: 'telegram', ui_lang: 'xx', country: 'RU' } };
  it('flag off stores the props as sent', async () => {
    expect(await post('/events', event)).toBe(204);
    expect(events[0].props).toEqual({ ref: 'telegram', ui_lang: 'xx', country: 'RU' });
  });
  it('flag on stores the closed props', async () => {
    funnel = true;
    expect(await post('/events', event)).toBe(204);
    expect(events[0].props).toEqual({ ref: 'other', ui_lang: 'other' });
  });
  it('flag on closes the attribution row too', async () => {
    funnel = true;
    expect(await post('/attribution', { anon_id: ANON, platform: 'android', utm_source: 'zzz', utm_medium: 'play_referrer' })).toBe(204);
    expect(attributions[0]).toMatchObject({ utm_source: 'other', utm_medium: 'play_referrer', platform: 'android' });
  });
  it('flag off keeps the attribution row as before', async () => {
    expect(await post('/attribution', { anon_id: ANON, platform: 'android', utm_source: 'zzz', referrer_host: 'a.com' })).toBe(204);
    expect(attributions[0]).toMatchObject({ utm_source: 'zzz', referrer_host: 'a.com' });
  });
});

describe('the real default reads the environment', () => {
  const sent = { anon_id: ANON, name: 'landed', platform: 'android', props: { ref: 'telegram' } };
  async function viaDefault(env: string | undefined) {
    const saved = process.env.ACTIVATION_FUNNEL_FIELDS_ENABLED;
    if (env === undefined) delete process.env.ACTIVATION_FUNNEL_FIELDS_ENABLED; else process.env.ACTIVATION_FUNNEL_FIELDS_ENABLED = env;
    const stored: any[] = [];
    const app = express();
    app.use(express.json());
    app.use('/api/activation', createActivationRouter({ enabled: () => true, insertEvent: async (r) => { stored.push(r); }, limiter: createLimiter() }));
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      await fetch(`http://127.0.0.1:${port}/api/activation/events`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (Linux; Android 14)' }, body: JSON.stringify(sent) });
    } finally {
      server.close();
      if (saved === undefined) delete process.env.ACTIVATION_FUNNEL_FIELDS_ENABLED; else process.env.ACTIVATION_FUNNEL_FIELDS_ENABLED = saved;
    }
    return stored[0]?.props;
  }
  it('unset: stored as sent', async () => { expect(await viaDefault(undefined)).toEqual({ ref: 'telegram' }); });
  it('true: closed', async () => { expect(await viaDefault('true')).toEqual({ ref: 'other' }); });
});

describe('no new storage and no personal data', () => {
  it('the event names did not change (no database constraint change is needed)', async () => {
    const { ACTIVATION_EVENT_NAMES } = await import('../src/services/activationEvents.js');
    expect([...ACTIVATION_EVENT_NAMES].sort()).toEqual(['ask_all_used', 'first_recording_done', 'first_recording_started', 'landed', 'live_caption_result', 'live_caption_started', 'purchase_step', 'record_clicked', 'sample_viewed', 'search_used', 'signup_done', 'signup_started', 'summary_viewed', 'todo_opened', 'upload_chosen']);
  });
  it('the module reads no address, user agent or header of its own', () => {
    const src = fs.readFileSync(here('../src/services/activationEvents.ts'), 'utf8');
    expect(src).not.toMatch(/req\.ip|x-forwarded|fly-client-ip|user-agent|geoip|country_source/i);
  });
});
