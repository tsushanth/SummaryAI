/**
 * Records a coarse country (two-letter code plus where it came from) on the signed-in user's profile, so we can tell where
 * real users are. OFF unless USER_COUNTRY_ENABLED=true. Design and privacy: docs/USER_COUNTRY.md.
 *
 * What is stored: profiles.country (ISO 3166-1 alpha-2), profiles.country_source, profiles.country_updated_at. Never an IP
 * address, a city, a user agent or the raw header values. The IP address is read from the request, looked up in a local file
 * and dropped: it is not written to the database, to a log, to a cache key or to an error report.
 *
 * Where the country comes from, best first (a worse source never replaces a better one; a better one replaces a worse one):
 *   header   USER_COUNTRY_TRUSTED_HEADER, only when set: a header a CDN in front of us overwrites (for example CF-IPCountry).
 *            Fly adds no country header and nothing fronts the API today, so this is unset.
 *   sim      x-mm-sim-country, sent by the Android app on /api/phone requests (already disclosed in the privacy policy).
 *   network  x-mm-network-country, same request.
 *   ip       Fly-Client-IP looked up in the offline DB-IP country file (USER_COUNTRY_IP_DB). Never X-Forwarded-For: with
 *            'trust proxy' it is client-controlled.
 *   region   x-mm-device-region, the phone's language region; low confidence.
 *
 * Never breaks a request: observe() returns at once, does its work after the response path has moved on, and swallows
 * every error. At most one lookup and one database read per user, per source, per day, per process; a write only when the
 * stored value would change.
 */
import { tmpdir } from 'node:os';
import { isoCountry, loadCountryDb, type CountryDb } from '../lib/geoCountry.js';
import { ensureDbipFile } from '../lib/geoCountryDownload.js';

export type CountrySource = 'header' | 'sim' | 'network' | 'ip' | 'region';
export const SOURCE_RANK: Record<CountrySource, number> = { header: 0, sim: 1, network: 2, ip: 3, region: 4 };
export const SIM_HEADER = 'x-mm-sim-country';
export const NETWORK_HEADER = 'x-mm-network-country';
export const REGION_HEADER = 'x-mm-device-region';
export const CLIENT_IP_HEADER = 'fly-client-ip';

type Env = Record<string, string | undefined>;
type Headers = Record<string, string | string[] | undefined>;

export interface CountryCandidate { country: string; source: CountrySource }
export interface StoredCountry { country: string | null; source: string | null }

export const countryEnabled = (env: Env = process.env): boolean => env.USER_COUNTRY_ENABLED === 'true';

/** Lower-case header name from USER_COUNTRY_TRUSTED_HEADER, or null when unset or not a plain header name. */
export function trustedHeaderName(env: Env = process.env): string | null {
  const v = (env.USER_COUNTRY_TRUSTED_HEADER ?? '').trim().toLowerCase();
  return /^[a-z0-9-]{1,40}$/.test(v) ? v : null;
}

const one = (h: Headers, name: string): string | undefined => {
  const v = h[name];
  return typeof v === 'string' ? v : undefined;
};

/** The raw values this module looks at, copied out of the request. Held only until the lookup finishes. */
export interface Observed { trusted?: string; sim?: string; network?: string; region?: string; ip?: string }

export function readObserved(h: Headers, trustedName: string | null): Observed {
  return {
    trusted: trustedName ? one(h, trustedName) : undefined,
    sim: one(h, SIM_HEADER),
    network: one(h, NETWORK_HEADER),
    region: one(h, REGION_HEADER),
    ip: one(h, CLIENT_IP_HEADER),
  };
}

/** The best source this request could give, decided without any lookup (used to throttle before doing work). */
export function topSource(o: Observed, ipAvailable: boolean): CountrySource | null {
  if (isoCountry(o.trusted)) return 'header';
  if (isoCountry(o.sim)) return 'sim';
  if (isoCountry(o.network)) return 'network';
  if (ipAvailable && o.ip) return 'ip';
  if (isoCountry(o.region)) return 'region';
  return null;
}

/** Every country this request supports, best source first. Does the IP lookup (microseconds, in memory). */
export function candidatesOf(o: Observed, ipDb: CountryDb | null): CountryCandidate[] {
  const out: CountryCandidate[] = [];
  const add = (country: string | null, source: CountrySource) => { if (country) out.push({ country, source }); };
  add(isoCountry(o.trusted), 'header');
  add(isoCountry(o.sim), 'sim');
  add(isoCountry(o.network), 'network');
  if (ipDb && o.ip) add(ipDb.lookup(o.ip), 'ip');
  add(isoCountry(o.region), 'region');
  return out;
}

const rankOf = (source: string | null): number => (source && source in SOURCE_RANK ? SOURCE_RANK[source as CountrySource] : 99);

/** A better source always replaces a worse one; the same source replaces its own value when the country changed; nothing else writes. */
export function shouldWrite(current: StoredCountry | null, cand: CountryCandidate): boolean {
  if (!current || !current.country) return true;
  const have = rankOf(current.source);
  const want = SOURCE_RANK[cand.source];
  if (want < have) return true;
  return want === have && cand.country !== current.country;
}

export class ColumnMissingError extends Error {}

export interface CountryStore {
  /** undefined: no profile row for this user. */
  read(userId: string): Promise<StoredCountry | undefined>;
  write(userId: string, c: CountryCandidate, nowIso: string): Promise<void>;
}

export interface RecorderDeps {
  enabled(): boolean;
  trustedHeader(): string | null;
  ipDb(): CountryDb | null;
  store: CountryStore;
  now(): number;
  /** Runs the work after the current request's code path (setImmediate in production). */
  schedule(fn: () => void): void;
  warn(message: string): void;
}

const dayOf = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const MAX_TRACKED = 100_000;
const FAILURES_BEFORE_PAUSE = 5;
const PAUSE_MS = 10 * 60_000;

export function createCountryRecorder(deps: RecorderDeps) {
  const done = new Map<string, string>(); // `${user}|${source}` -> day it was handled
  let failures = 0;
  let pausedUntil = 0;

  const fail = (key: string, e: unknown): void => {
    done.delete(key); // try again on the next request
    if (e instanceof ColumnMissingError) {
      pausedUntil = deps.now() + 15 * 60_000;
      deps.warn('[Country] profiles.country columns are missing (migration 041 not applied); paused 15 minutes');
      return;
    }
    failures += 1;
    if (failures >= FAILURES_BEFORE_PAUSE) {
      failures = 0;
      pausedUntil = deps.now() + PAUSE_MS;
      deps.warn('[Country] repeated failures; paused 10 minutes');
    }
  };

  async function run(userId: string, key: string, o: Observed): Promise<void> {
    try {
      const cands = candidatesOf(o, deps.ipDb());
      const best = cands[0];
      if (!best) return;
      const current = await deps.store.read(userId);
      if (current === undefined) return;
      if (shouldWrite(current, best)) await deps.store.write(userId, best, new Date(deps.now()).toISOString());
      failures = 0;
    } catch (e) {
      fail(key, e);
    }
  }

  return {
    /** Fire and forget. Returns immediately; never throws. */
    observe(headers: Headers, userId: string | undefined): void {
      try {
        if (!deps.enabled() || !userId) return;
        const now = deps.now();
        if (now < pausedUntil) return;
        const o = readObserved(headers, deps.trustedHeader());
        const top = topSource(o, deps.ipDb() !== null);
        if (!top) return;
        const key = `${userId}|${top}`;
        const today = dayOf(now);
        if (done.get(key) === today) return;
        if (done.size >= MAX_TRACKED) done.clear();
        done.set(key, today);
        deps.schedule(() => { void run(userId, key, o); });
      } catch { /* never affects the request */ }
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// Production wiring

const missingColumn = (error: { code?: string } | null): boolean => !!error && (error.code === '42703' || error.code === 'PGRST204');

/** Supabase is imported on first use so that modules which only call observe() (the auth middleware) load nothing heavy. */
export const supabaseStore: CountryStore = {
  async read(userId) {
    const { supabaseAdmin } = await import('../lib/supabase.js');
    const { data, error } = await supabaseAdmin.from('profiles').select('country, country_source').eq('id', userId).maybeSingle();
    if (error) {
      if (missingColumn(error)) throw new ColumnMissingError();
      throw new Error(error.code ?? 'db');
    }
    if (!data) return undefined;
    return { country: (data as { country: string | null }).country ?? null, source: (data as { country_source: string | null }).country_source ?? null };
  },
  async write(userId, c, nowIso) {
    const { supabaseAdmin } = await import('../lib/supabase.js');
    const { error } = await supabaseAdmin.from('profiles')
      .update({ country: c.country, country_source: c.source, country_updated_at: nowIso })
      .eq('id', userId);
    if (error) {
      if (missingColumn(error)) throw new ColumnMissingError();
      throw new Error(error.code ?? 'db');
    }
  },
};

let ipDb: CountryDb | null = null;
export const currentIpDb = (): CountryDb | null => ipDb;
/** Test hook: install or clear the lookup used by the shared recorder. */
export function setIpDbForTests(db: CountryDb | null): void { ipDb = db; }

const recorder = createCountryRecorder({
  enabled: () => countryEnabled(),
  trustedHeader: () => trustedHeaderName(),
  ipDb: () => ipDb,
  store: supabaseStore,
  now: () => Date.now(),
  schedule: (fn) => { setImmediate(fn); },
  warn: (m) => console.warn(m),
});

/** Called by the auth middleware after a token was accepted. Costs one environment read when the feature is off. */
export function observeUserCountry(headers: Headers, userId: string | undefined): void {
  recorder.observe(headers, userId);
}

export interface IpDbDeps {
  ensureFile: (dir: string) => Promise<string>;
  load: (path: string) => Promise<CountryDb>;
  tmp: () => string;
}

/** The range file named by USER_COUNTRY_IP_DB: a path, or "auto" (the free DB-IP download, this month's or last month's). Null when unset. */
export async function resolveIpDbPath(env: Env = process.env, deps?: Partial<IpDbDeps>): Promise<string | null> {
  const spec = (env.USER_COUNTRY_IP_DB ?? '').trim();
  if (!spec) return null;
  if (spec !== 'auto') return spec;
  const ensure = deps?.ensureFile ?? ((dir: string) => ensureDbipFile({ fetchImpl: fetch, now: () => new Date(), dir }));
  return ensure(deps?.tmp ? deps.tmp() : env.USER_COUNTRY_DB_DIR || tmpdir());
}

/**
 * Startup hook (index.ts). Loads the IP file in the background when configured; until it is loaded (or if it never loads)
 * the other sources still work. A failed load is retried every 30 minutes; with "auto" the download is re-checked daily
 * and only a new file (a new month) is parsed again. Never throws.
 */
export function startUserCountry(env: Env = process.env): void {
  if (!countryEnabled(env) || !(env.USER_COUNTRY_IP_DB ?? '').trim()) return;
  let loadedPath: string | null = null;
  const refresh = (retry: boolean): void => {
    resolveIpDbPath(env).then(async (path) => {
      if (!path || path === loadedPath) return;
      const db = await loadCountryDb(path);
      ipDb = db;
      loadedPath = path;
      console.log(`[Country] range file loaded (${db.sizes.v4} IPv4, ${db.sizes.v6} IPv6 ranges)`);
    }).catch((e) => {
      console.error(`[Country] range file not loaded: ${e instanceof Error ? e.message : 'error'}`);
      if (retry) setTimeout(() => refresh(true), 30 * 60_000).unref();
    });
  };
  refresh(true);
  if ((env.USER_COUNTRY_IP_DB ?? '').trim() === 'auto') setInterval(() => refresh(false), 24 * 3600_000).unref();
}
