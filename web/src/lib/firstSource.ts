// First-touch source for the PostHog person property `first_source` (owner standard 2026-12-08: the only link between the public
// pages, counted by Gaugemint, and the signed-in app, counted by PostHog). Kept in this browser only (localStorage, first touch wins,
// no expiry), then sent once with posthog.identify as $set_once, so a later visit never overwrites it. Holds exactly three fields:
// utm_source, the referring site's host name (never a full URL) and the landing path (credentials scrubbed).

import { scrubUrlSecrets } from './analyticsScrub.ts';

export const FIRST_SOURCE_KEY = 'first_source';

export interface FirstSource {
  utm_source: string | null;
  referrer_host: string | null;
  landing_path: string;
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

const UTM_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

/** The first-touch fields for a landing: `search` and `pathname` of the page, `referrer` = document.referrer, `ownHost` = location.hostname. */
export function parseFirstSource(search: string, pathname: string, referrer: string, ownHost: string): FirstSource {
  let utm: string | null = null;
  try {
    const raw = (new URLSearchParams(search).get('utm_source') || '').trim().toLowerCase();
    utm = UTM_RE.test(raw) ? raw : null;
  } catch {
    utm = null;
  }
  let host: string | null = null;
  try {
    const h = referrer ? new URL(referrer).hostname.toLowerCase() : '';
    host = h && h !== ownHost.toLowerCase() ? h : null;
  } catch {
    host = null;
  }
  return { utm_source: utm, referrer_host: host, landing_path: scrubUrlSecrets(pathname || '/').slice(0, 200) };
}

/** Stores the first touch once. Returns true when something was stored. Never throws. */
export function captureFirstSource(search: string, pathname: string, referrer: string, ownHost: string, storage: StorageLike | null = defaultStorage()): boolean {
  try {
    if (!storage || storage.getItem(FIRST_SOURCE_KEY)) return false;
    storage.setItem(FIRST_SOURCE_KEY, JSON.stringify(parseFirstSource(search, pathname, referrer, ownHost)));
    return true;
  } catch {
    return false;
  }
}

/** The stored first touch, or undefined. Never throws. */
export function readFirstSource(storage: StorageLike | null = defaultStorage()): FirstSource | undefined {
  try {
    const raw = storage?.getItem(FIRST_SOURCE_KEY);
    if (!raw) return undefined;
    const v = JSON.parse(raw) as Partial<FirstSource>;
    if (!v || typeof v.landing_path !== 'string') return undefined;
    return { utm_source: typeof v.utm_source === 'string' ? v.utm_source : null, referrer_host: typeof v.referrer_host === 'string' ? v.referrer_host : null, landing_path: v.landing_path };
  } catch {
    return undefined;
  }
}
