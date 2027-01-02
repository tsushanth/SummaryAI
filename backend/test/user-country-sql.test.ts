/** Migration 041 (profile country), its rollback and docs/user-country-counts.sql, on a throwaway local Postgres. Skipped where there is none. */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pgAvailable, startTestDb, type TestDb } from './helpers-pg.js';

const read = (p: string) => readFileSync(join(__dirname, '..', p), 'utf8');
const UP = read('supabase/migrations/041_profile_country.sql');
const DOWN = read('supabase/rollbacks/041_profile_country_down.sql');
const COUNTS = readFileSync(join(__dirname, '..', '..', 'docs', 'user-country-counts.sql'), 'utf8');

// A minimal profiles table with the client write grant of migration 031, a stand-in for public.test_accounts() (039) and
// the columns of recordings the counts read.
const SETUP = `
CREATE TABLE public.profiles (id uuid PRIMARY KEY REFERENCES auth.users(id), email text, display_name text, created_at timestamptz DEFAULT now());
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON public.profiles FOR ALL TO authenticated USING (true) WITH CHECK (true);
REVOKE ALL ON public.profiles FROM anon;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON public.profiles FROM authenticated;
GRANT UPDATE (display_name) ON public.profiles TO authenticated;
ALTER TABLE public.recordings ADD COLUMN user_id uuid, ADD COLUMN created_at timestamptz DEFAULT now();
CREATE TABLE public.fake_test_users (user_id uuid);
CREATE FUNCTION public.test_accounts() RETURNS TABLE (user_id uuid, reason text) LANGUAGE sql STABLE AS $$ SELECT user_id, 'test'::text FROM public.fake_test_users $$;
`;

let db: TestDb;
const run = pgAvailable ? describe : describe.skip;

run('profile country (SQL, migration 041)', () => {
  beforeAll(() => { db = startTestDb([]); db.sql(SETUP); }, 60_000);
  afterAll(() => db?.stop());

  const q = (s: string) => db.sql(s);
  const cols = () => q(`select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema='public' and table_name='profiles' and column_name like 'country%'`);

  it('adds the three columns, can be applied twice, and keeps existing rows', () => {
    const id = randomUUID();
    q(`insert into auth.users (id) values ('${id}'); insert into public.profiles (id, email) values ('${id}', 'a@example.com')`);
    q(UP); q(UP);
    expect(cols()).toBe('country,country_source,country_updated_at');
    expect(q(`select country is null and country_source is null from public.profiles where id='${id}'`)).toBe('t');
  });

  it('accepts a code and a source from the list and nothing else', () => {
    const id = randomUUID();
    q(`insert into auth.users (id) values ('${id}'); insert into public.profiles (id) values ('${id}')`);
    q(`update public.profiles set country='RU', country_source='ip', country_updated_at=now() where id='${id}'`);
    for (const bad of ["country='ru'", "country='RUS'", "country='R'", "country='1A'", "country='192.0.2.1'", "country_source='guess'"]) {
      expect(() => q(`update public.profiles set ${bad} where id='${id}'`), bad).toThrow();
    }
    q(`update public.profiles set country=null, country_source=null where id='${id}'`);
  });

  it('a signed-in user can still edit their name but cannot set their own country', () => {
    const id = randomUUID();
    q(`insert into auth.users (id) values ('${id}'); insert into public.profiles (id) values ('${id}')`);
    q(`set role authenticated; update public.profiles set display_name='x' where id='${id}'`);
    expect(() => q(`set role authenticated; update public.profiles set country='NG' where id='${id}'`)).toThrow(/permission denied/);
    expect(() => q(`set role authenticated; update public.profiles set country_source='ip' where id='${id}'`)).toThrow(/permission denied/);
    q(`set role service_role; update public.profiles set country='NG', country_source='ip' where id='${id}'`);
  });

  it('rolls back to the original columns, twice over, and applies again', () => {
    q(DOWN); q(DOWN);
    expect(cols()).toBe('');
    q(UP);
    expect(cols()).toBe('country,country_source,country_updated_at');
  });

  describe('docs/user-country-counts.sql', () => {
    const queries = COUNTS.split('\n').filter((l) => !l.trim().startsWith('--')).join('\n').split(';').map((s) => s.trim()).filter(Boolean);
    const seed = (country: string | null, n: number, opts: { test?: boolean; source?: string; weeksAgo?: number; records?: boolean } = {}) => {
      for (let i = 0; i < n; i++) {
        const id = randomUUID();
        const at = `now() - interval '${(opts.weeksAgo ?? 0) * 7} days'`;
        q(`insert into auth.users (id) values ('${id}'); insert into public.profiles (id, email, country, country_source, created_at) values ('${id}', 'u${i}@example.com', ${country ? `'${country}'` : 'null'}, ${country ? `'${opts.source ?? 'ip'}'` : 'null'}, ${at})`);
        if (opts.test) q(`insert into public.fake_test_users values ('${id}')`);
        if (opts.records) q(`insert into public.recordings (id, user_id, created_at) values ('${randomUUID()}', '${id}', ${at}), ('${randomUUID()}', '${id}', ${at})`);
      }
    };
    beforeEach(() => { q('truncate public.fake_test_users, public.recordings, public.profiles cascade; delete from auth.users'); });
    const rows = (i: number) => q(queries[i]).split('\n').filter(Boolean).map((l) => l.split('|'));

    it('has the four queries, none of which writes', () => {
      expect(queries).toHaveLength(4);
      for (const s of queries) expect(s).not.toMatch(/\b(insert|update|delete|drop|alter|truncate|grant)\b/i);
    });

    it('shows cells of 5 or more, folds the rest into one row, and hides that row when it is under 5', () => {
      seed('RU', 7); seed('UZ', 3); seed('NG', 2); seed(null, 6);
      const got = rows(0);
      expect(got).toContainEqual(['RU', '7']);
      expect(got).toContainEqual(['unknown', '6']);
      expect(got).toContainEqual(['other (under 5 each)', '5']);
      expect(got.find((r) => r[0] === 'UZ' || r[0] === 'NG')).toBeUndefined();
      q('truncate public.profiles cascade; delete from auth.users');
      seed('RU', 7); seed('UZ', 3); seed('NG', 1);
      expect(rows(0).map((r) => r[0])).toEqual(['RU']); // 3 + 1 = 4: not shown at all
    });

    it('leaves out accounts that test_accounts() lists, and never returns an id or an email', () => {
      seed('RU', 6); seed('US', 9, { test: true });
      const got = rows(0);
      expect(got).toEqual([['RU', '6']]);
      for (let i = 0; i < 4; i++) for (const r of rows(i)) for (const cell of r) expect(cell).not.toMatch(/@|[0-9a-f]{8}-[0-9a-f]{4}-/);
    });

    it('counts new accounts per week and people (not recordings) who recorded', () => {
      seed('RU', 5, { weeksAgo: 0, records: true }); seed('RU', 5, { weeksAgo: 3, records: true }); seed('UZ', 2, { weeksAgo: 0, records: true });
      const created = rows(1);
      expect(created.filter((r) => r[1] === 'RU').map((r) => r[2])).toEqual(['5', '5']);
      expect(created.filter((r) => r[1] === 'other (under 5 each)')).toEqual([]); // 2 UZ is under 5
      const recorded = rows(2);
      expect(recorded.filter((r) => r[1] === 'RU').map((r) => r[2])).toEqual(['5', '5']); // 10 recordings per week would be 10, people are 5
    });

    it('lists the source split only when each source has 5 accounts', () => {
      seed('RU', 5, { source: 'sim' }); seed('RU', 5, { source: 'ip' }); seed('UZ', 4, { source: 'region' });
      const got = rows(3);
      expect(got).toContainEqual(['sim', '5']);
      expect(got).toContainEqual(['ip', '5']);
      expect(got.find((r) => r[0] === 'region')).toBeUndefined();
    });
  });
});
