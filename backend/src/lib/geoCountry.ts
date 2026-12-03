/**
 * Country-level lookup of an IP address from a local, offline range file. Nothing here talks to a geolocation service and
 * nothing is stored or logged: an address goes in, a two-letter country code (or null) comes out.
 *
 * File format: the DB-IP "IP to Country Lite" CSV, one range per line: `first_ip,last_ip,CC` (IPv4 and IPv6 mixed, gzip or
 * plain). Licence: Creative Commons Attribution 4.0 International, free, no account or key; attribution to DB-IP.com is
 * required (docs/USER_COUNTRY.md). The pure parts (parseIp, buildCountryDb) take no file or network so tests use fake ranges.
 * Memory for the November 2026 file (732,796 ranges): about 12 MB.
 */
import { isIP } from 'node:net';
import { createReadStream } from 'node:fs';
import { createGunzip } from 'node:zlib';
import { createInterface } from 'node:readline';

/** ISO 3166-1 alpha-2 codes (officially assigned) plus XK (Kosovo), which DB-IP and Google use. */
const ISO_CODES = new Set(
  ('AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ ' +
    'DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT ' +
    'JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ ' +
    'NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ ' +
    'TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS XK YE YT ZA ZM ZW').split(' '),
);

/** Upper-cased code when `value` is an assigned ISO 3166-1 alpha-2 code, else null. "ZZ", "XX", "T1" and the like are not countries. */
export function isoCountry(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const c = value.trim().toUpperCase();
  return c.length === 2 && ISO_CODES.has(c) ? c : null;
}

export type ParsedIp = { v: 4; n: number } | { v: 6; hi: bigint };

function v4ToNumber(s: string): number | null {
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null;
    const x = Number(p);
    if (x > 255) return null;
    n = n * 256 + x;
  }
  return n;
}

/** Eight 16-bit groups of an IPv6 address, or null. Accepts "::" compression and a dotted IPv4 tail. */
function v6Groups(s: string): number[] | null {
  let head = s;
  let tail4: number[] = [];
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.')) {
    const n = v4ToNumber(s.slice(lastColon + 1));
    if (n === null) return null;
    tail4 = [Math.floor(n / 65536), n % 65536];
    head = s.slice(0, lastColon + 1) + '0:0'; // placeholder for the two groups, replaced below
  }
  const halves = head.split('::');
  if (halves.length > 2) return null;
  const toGroups = (h: string): number[] | null => {
    if (h === '') return [];
    const out: number[] = [];
    for (const g of h.split(':')) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(g)) return null;
      out.push(parseInt(g, 16));
    }
    return out;
  };
  const left = toGroups(halves[0]);
  const right = halves.length === 2 ? toGroups(halves[1]) : [];
  if (!left || !right) return null;
  let groups: number[];
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    groups = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    groups = left;
  }
  if (groups.length !== 8) return null;
  if (tail4.length) { groups[6] = tail4[0]; groups[7] = tail4[1]; }
  return groups;
}

/** IPv4 as a number; IPv6 as its first 64 bits (no range is smaller than a /64 in the country files). IPv4-mapped IPv6 counts as IPv4. */
export function parseIp(raw: unknown): ParsedIp | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!s || s.length > 45 || s.includes('%')) return null;
  const kind = isIP(s);
  if (kind === 4) {
    const n = v4ToNumber(s);
    return n === null ? null : { v: 4, n };
  }
  if (kind === 6) {
    const g = v6Groups(s);
    if (!g) return null;
    if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return { v: 4, n: g[6] * 65536 + g[7] };
    let hi = 0n;
    for (let i = 0; i < 4; i++) hi = (hi << 16n) | BigInt(g[i]);
    return { v: 6, hi };
  }
  return null;
}

export interface CountryDb {
  /** Two-letter country, or null when the address is unknown, not an address, or in a range the file marks unknown. */
  lookup(ip: unknown): string | null;
  /** Number of IPv4 and IPv6 ranges held. */
  readonly sizes: { v4: number; v6: number };
}

function search(starts: ArrayLike<number | bigint>, ends: ArrayLike<number | bigint>, key: number | bigint): number {
  let lo = 0;
  let hi = starts.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (starts[mid] <= key) { found = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return found >= 0 && ends[found] >= key ? found : -1;
}

export interface CountryDbBuilder {
  /** One `first_ip,last_ip,CC` line. Anything else (a header, a blank, an unknown "ZZ" range) is skipped. */
  add(line: string): void;
  finish(): CountryDb;
}

export function createCountryDbBuilder(): CountryDbBuilder {
  const codes: string[] = [];
  const codeIdx = new Map<string, number>();
  const idxOf = (c: string): number => {
    let i = codeIdx.get(c);
    if (i === undefined) { i = codes.length; codes.push(c); codeIdx.set(c, i); }
    return i;
  };
  const a4: Array<[number, number, number]> = [];
  const a6: Array<[bigint, bigint, number]> = [];
  return {
    add(line: string): void {
      const f = line.split(',');
      if (f.length < 3) return;
      const cc = isoCountry(f[2].replace(/"/g, ''));
      if (!cc) return;
      const s = parseIp(f[0].replace(/"/g, ''));
      const e = parseIp(f[1].replace(/"/g, ''));
      if (!s || !e || s.v !== e.v) return;
      if (s.v === 4 && e.v === 4) { if (e.n >= s.n) a4.push([s.n, e.n, idxOf(cc)]); }
      else if (s.v === 6 && e.v === 6) { if (e.hi >= s.hi) a6.push([s.hi, e.hi, idxOf(cc)]); }
    },
    finish(): CountryDb {
      // The files are sorted already; sort only when they are not.
      if (a4.some((r, i) => i > 0 && r[0] < a4[i - 1][0])) a4.sort((x, y) => x[0] - y[0]);
      if (a6.some((r, i) => i > 0 && r[0] < a6[i - 1][0])) a6.sort((x, y) => (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0));
      const s4 = Uint32Array.from(a4, (r) => r[0]);
      const e4 = Uint32Array.from(a4, (r) => r[1]);
      const c4 = Uint16Array.from(a4, (r) => r[2]);
      const s6 = BigUint64Array.from(a6, (r) => r[0]);
      const e6 = BigUint64Array.from(a6, (r) => r[1]);
      const c6 = Uint16Array.from(a6, (r) => r[2]);
      a4.length = 0;
      a6.length = 0;
      return {
        sizes: { v4: s4.length, v6: s6.length },
        lookup(ip: unknown): string | null {
          try {
            const p = parseIp(ip);
            if (!p) return null;
            if (p.v === 4) { const i = search(s4, e4, p.n); return i < 0 ? null : codes[c4[i]]; }
            const i = search(s6, e6, p.hi);
            return i < 0 ? null : codes[c6[i]];
          } catch { return null; }
        },
      };
    },
  };
}

/** Builds a lookup from range lines (see createCountryDbBuilder). */
export function buildCountryDb(lines: Iterable<string>): CountryDb {
  const b = createCountryDbBuilder();
  for (const line of lines) b.add(line);
  return b.finish();
}

export const MAX_RANGE_FILE_BYTES = 256 * 1024 * 1024;

/**
 * Reads a range file (`.gz` is decompressed) into a lookup. Rejects a file that is too large or that holds fewer than
 * `minV4` IPv4 ranges (a truncated download must not replace a good database).
 */
export async function loadCountryDb(path: string, opts: { minV4?: number; maxBytes?: number } = {}): Promise<CountryDb> {
  const minV4 = opts.minV4 ?? 50_000;
  const maxBytes = opts.maxBytes ?? MAX_RANGE_FILE_BYTES;
  const raw = createReadStream(path);
  const input = path.endsWith('.gz') ? raw.pipe(createGunzip()) : raw;
  raw.on('error', (e) => input.destroy(e));
  const rl = createInterface({ input, crlfDelay: Infinity });
  const builder = createCountryDbBuilder();
  let bytes = 0;
  try {
    for await (const line of rl) {
      bytes += line.length + 1;
      if (bytes > maxBytes) throw new Error('range file too large');
      builder.add(line);
    }
  } finally {
    rl.close();
    input.destroy();
  }
  const db = builder.finish();
  if (db.sizes.v4 < minV4) throw new Error(`range file too small (${db.sizes.v4} IPv4 ranges)`);
  return db;
}

export const DBIP_FREE_BASE = 'https://download.db-ip.com/free/';
export const MAX_DOWNLOAD_BYTES = 40 * 1024 * 1024;

/** File names to try, newest first: this month's release (published on the 1st), then last month's. */
export function dbipFileNames(now: Date): string[] {
  const name = (d: Date) => `dbip-country-lite-${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}.csv.gz`;
  const prev = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  return [name(now), name(prev)];
}
