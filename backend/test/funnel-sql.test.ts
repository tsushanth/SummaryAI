/** docs/funnel-by-label-language-country.sql on a throwaway local Postgres (stand-in profiles, recordings and test_accounts). Skipped where there is none. */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pgAvailable, startTestDb, type TestDb } from './helpers-pg.js';

const SQL_RAW = readFileSync(join(__dirname, '..', '..', 'docs', 'funnel-by-label-language-country.sql'), 'utf8');
const SINCE_LITERAL = "timestamptz '2026-12-01 00:00:00+00'";
// The window start moves to the year 2000 so that the fixed 2020 rows below are inside it.
const SQL = SQL_RAW.replace(SINCE_LITERAL, "timestamptz '2000-01-01 00:00:00+00'");

const SETUP = `
CREATE TABLE public.profiles (id uuid PRIMARY KEY, country text);
ALTER TABLE public.recordings ADD COLUMN user_id uuid, ADD COLUMN status text, ADD COLUMN language text, ADD COLUMN created_at timestamptz DEFAULT now();
CREATE TABLE public.fake_test_users (user_id uuid);
CREATE FUNCTION public.test_accounts() RETURNS TABLE (user_id uuid, reason text) LANGUAGE sql STABLE AS $$ SELECT user_id, 'test'::text FROM public.fake_test_users $$;
`;

let db: TestDb;
const run = pgAvailable ? describe : describe.skip;
const anon = () => randomUUID();
const D0 = '2020-03-10 12:00:00+00'; // the first launch, long ago: d1 and d7 are measurable

run('funnel by label x language x country (SQL)', () => {
  beforeAll(() => { db = startTestDb(['migrations/027_activation_events.sql']); db.sql(SETUP); }, 60_000);
  afterAll(() => db?.stop());
  beforeEach(() => { db.sql('truncate activation_events, signup_attribution, recordings, profiles, fake_test_users'); });

  const q = (s: string) => db.sql(s);
  const rows = () => q(SQL).split('\n').filter(Boolean).map((l) => l.split('|'));

  interface Opt { label?: string | null; camp?: string; ui?: string; country?: string | null; link?: boolean; action?: 'record' | 'join' | null; rec?: Array<{ lang: string; status?: string; at: string }>; at?: string; kind?: string; platform?: string; test?: boolean; testUser?: boolean }
  /** One install and, where asked, its account, profile, events and recordings. */
  function install(o: Opt = {}) {
    const a = anon();
    const user = randomUUID();
    const at = o.at ?? D0;
    const props: Record<string, unknown> = { kind: o.kind ?? 'fresh' };
    if (o.label !== null) props.ref = o.label ?? 'ads';
    props.camp = o.camp ?? 'exp100_m';
    props.ui_lang = o.ui ?? 'ru';
    if (o.test) props.test = true;
    q(`insert into activation_events (anon_id, name, platform, props, created_at) values ('${a}', 'landed', '${o.platform ?? 'android'}', '${JSON.stringify(props)}', '${at}')`);
    if (o.link !== false) {
      q(`insert into auth.users (id) values ('${user}'); insert into profiles (id, country) values ('${user}', ${o.country === null ? 'null' : `'${o.country ?? 'UZ'}'`})`);
      q(`insert into signup_attribution (user_id, anon_id, utm_source, platform) values ('${user}', '${a}', 'ads', 'android')`);
      if (o.testUser) q(`insert into fake_test_users values ('${user}')`);
    }
    if (o.action === 'record') q(`insert into activation_events (anon_id, name, platform, props, created_at) values ('${a}', 'first_recording_started', 'android', '{}', '${at}')`);
    if (o.action === 'join') q(`insert into activation_events (anon_id, name, platform, props, created_at) values ('${a}', 'record_clicked', 'android', '{"step":"join_meeting","rec_lang":"ru"}', '${at}')`);
    for (const r of o.rec ?? []) q(`insert into recordings (id, user_id, status, language, created_at) values ('${randomUUID()}', '${user}', '${r.status ?? 'completed'}', '${r.lang}', '${r.at}')`);
    return { a, user };
  }
  const many = (n: number, o: Opt = {}) => Array.from({ length: n }, () => install(o));

  it('puts a cell, its steps and an unlinked install in the right place', () => {
    many(3, { action: null });
    install({ action: 'record' });
    install({ action: 'join', rec: [{ lang: 'ru', at: '2020-03-11 09:00:00+00' }] });
    install({ action: 'record', rec: [{ lang: 'en-US', at: '2020-03-15 09:00:00+00' }] });
    many(5, { link: false, label: 'organic', camp: 'none', ui: 'en' });
    const byKey = Object.fromEntries(rows().map((x) => [x.slice(0, 4).join('/'), x.slice(4).map(Number)]));
    // launched, signed_in, first_action, non_en, d1_base, d1, d7_base, d7
    expect(byKey['ads/exp100_m/ru/UZ']).toEqual([6, 6, 3, 1, 6, 1, 6, 2]);
    expect(byKey['organic/none/en/unknown']).toEqual([5, 0, 0, 0, 5, 0, 5, 0]);
    expect(Object.keys(byKey).length).toBe(2);
  });

  it('an English recording (en, en-US) is not a non-English transcript; failed and earlier recordings do not count', () => {
    many(4, { action: null });
    install({ rec: [{ lang: 'en', at: '2020-03-11 10:00:00+00' }, { lang: 'EN-gb', at: '2020-03-11 11:00:00+00' }, { lang: 'ru', status: 'failed', at: '2020-03-11 12:00:00+00' }, { lang: 'ru', at: '2020-03-09 10:00:00+00' }] });
    const row = rows().find((x) => x[0] === 'ads')!;
    expect(Number(row[7])).toBe(0);
    expect(Number(row[9])).toBe(1); // the day +1 recording still counts as activity
  });

  it('d1 is day +1 and completed only; d7 is days +1 to +7 (not the launch day, not day +8)', () => {
    install({ rec: [{ lang: 'en', at: '2020-03-10 20:00:00+00' }] });                                   // launch day: neither
    install({ rec: [{ lang: 'en', at: '2020-03-18 01:00:00+00' }] });                                   // day +8: neither
    install({ rec: [{ lang: 'en', at: '2020-03-17 23:00:00+00' }] });                                   // day +7: d7 only
    install({ rec: [{ lang: 'en', status: 'failed', at: '2020-03-11 09:00:00+00' }] });                 // failed on day +1: neither
    install({ rec: [{ lang: 'en', at: '2020-03-11 09:00:00+00' }] });                                   // day +1: both
    const r = rows()[0];
    expect(r.slice(4)).toEqual(['5', '5', '0', '0', '5', '1', '5', '2']);
  });

  it('only an android attribution row links an install to an account', () => {
    const { a } = install({ link: false });
    const user = randomUUID();
    q(`insert into auth.users (id) values ('${user}'); insert into profiles (id, country) values ('${user}', 'RU'); insert into signup_attribution (user_id, anon_id, platform) values ('${user}', '${a}', 'web')`);
    many(4, { link: false });
    const r = rows()[0];
    expect(r.slice(3, 6)).toEqual(['unknown', '5', '0']);
  });

  it('an install whose first launch carried no label is shown as unlabelled', () => {
    many(5, { label: null });
    expect(rows().map((x) => x[0])).toEqual(['unlabelled']);
  });

  it('a cell under 5 is folded; the folded row appears only with at least 5 installs in it', () => {
    many(4, { label: 'ads', ui: 'id', country: 'ID' });
    many(2, { label: 'organic', camp: 'none', ui: 'ru', country: 'RU' });
    expect(rows().filter((x) => x[0] === 'other (under 5 each)')[0]?.[4]).toBe('6');
    expect(rows().length).toBe(1);
    db.sql('truncate activation_events, signup_attribution, recordings, profiles');
    many(4, { label: 'ads', ui: 'id', country: 'ID' });
    many(0);
    expect(rows()).toEqual([]);
  });

  it('exactly 5 is shown, 4 is not', () => {
    many(5, { ui: 'ru' });
    many(4, { ui: 'hi', country: 'IN' });
    expect(rows().map((x) => `${x[2]}:${x[4]}`)).toEqual(['ru:5']);
  });

  it('leaves out test traffic, update installs, other platforms and unlabelled-by-test rows', () => {
    many(5, { action: null });
    many(3, { testUser: true });                 // accounts listed by test_accounts()
    many(3, { platform: 'android_test' });       // the trigger's name for test installs
    many(3, { test: true });                     // the sender's own test mark
    many(3, { kind: 'update' });                 // an old install that updated: not a new-install cohort
    many(3, { platform: 'web' });
    const r = rows();
    expect(r.length).toBe(1);
    expect(r[0].slice(4, 6)).toEqual(['5', '5']);
  });

  it('country comes from the profile only; a profile without one is unknown', () => {
    many(5, { country: null });
    expect(rows()[0][3]).toBe('unknown');
    q('truncate activation_events, signup_attribution, recordings, profiles');
    many(5, { country: 'RU' });
    expect(rows()[0][3]).toBe('RU');
  });

  it('a new install has no d1/d7 base yet and is not counted against those rates', () => {
    const recent = new Date().toISOString();
    many(5, { at: recent, action: 'record' });
    const r = rows()[0];
    expect(r.slice(4)).toEqual(['5', '5', '5', '0', '0', '0', '0', '0']);
  });

  it('the file is one read-only statement', () => {
    const code = SQL_RAW.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n');
    expect(code).not.toMatch(/\b(insert|update|delete|drop|alter|create|truncate|grant|revoke)\b/i);
    expect(code.match(/;/g)!.length).toBe(1);
    expect(SQL_RAW).toContain(SINCE_LITERAL); // the replace above really changed something
    expect(SQL).not.toBe(SQL_RAW);
  });
});
