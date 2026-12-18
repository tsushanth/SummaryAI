// Web analytics for meetingmind.org, split by surface (owner standard 2026-12-08):
//
//   public page            -> Gaugemint, our own cookieless counter (https://guagemint.com; the spelling is deliberate). Only the pages in
//                             COUNTED_PATHS are counted, by the tag's `data-include` allowlist.
//   signed-in app page     -> PostHog (components/analytics/AppAnalytics.tsx), only when NEXT_PUBLIC_POSTHOG_KEY is set.
//   private-token link     -> neither tool counts it (Gaugemint: not in the allowlist; PostHog: never mounted there, and the scrubber in
//                             analyticsScrub.ts strips tokens from every event anyway).
//   admin                  -> neither.
//
// Who Gaugemint does not count: Do Not Track, Global Privacy Control, localhost, automated browsers, and any browser carrying the
// opt-out flag. Internal traffic uses that flag: open any page once with `?meetingmind_ignore=1` (`=0` turns it back on); the parameter is
// removed from the address bar once applied. The flag is localStorage `plausible_ignore=true`, the key the Gaugemint script itself checks.
// PostHog reads the same flag to set its `internal` property. Everything here is best effort and may never break a page.

export const ANALYTICS_DOMAIN = 'meetingmind.org';
/** The tag variant that honours `data-include` / exclusions. */
export const GAUGEMINT_SCRIPT_URL = 'https://guagemint.com/js/script.exclusions.js';

/** Public pages that are counted (exact paths, no secret in the URL). Everything else, signed-in and token routes included, sends nothing. */
export const COUNTED_PATHS = ['/', '/auth', '/privacy', '/terms', '/delete-account'] as const;

/** Signed-in app routes (PostHog surface). A path is in the app when it equals one of these or sits below it. */
export const APP_PREFIXES = ['/recordings', '/meetings', '/chat', '/search', '/todos', '/phone', '/settings', '/subscription'] as const;
/** Routes whose URL carries a credential (a share token, an OAuth code, a password-reset session). */
export const TOKEN_PREFIXES = ['/share', '/auth/callback', '/auth/reset'] as const;

export type Surface = 'public' | 'app' | 'token' | 'admin' | 'other';

function under(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(prefix + '/');
}

/** Which surface a URL path belongs to. Unknown paths are 'other' (counted by nobody). */
export function surfaceOf(pathname: string | null | undefined): Surface {
  const p = (pathname || '/').split(/[?#]/)[0].replace(/(.)\/+$/, '$1');
  if (under(p, '/admin')) return 'admin';
  if (TOKEN_PREFIXES.some((t) => under(p, t))) return 'token';
  if (APP_PREFIXES.some((a) => under(p, a))) return 'app';
  if ((COUNTED_PATHS as readonly string[]).includes(p)) return 'public';
  return 'other';
}

/** True when Gaugemint counts this path. The same list is the tag's `data-include`. */
export function isCountedPath(pathname: string | null | undefined): boolean {
  return surfaceOf(pathname) === 'public';
}

/** True when PostHog may run on this path (signed-in app pages only; checked together with the key). */
export function isAppPath(pathname: string | null | undefined): boolean {
  return surfaceOf(pathname) === 'app';
}

/** PostHog is on only when the build has a key. The privacy page uses the same condition for its PostHog sentence. */
// Only a PostHog PROJECT key (public, write-only, "phc_...") may ship in the browser bundle. A personal API key ("phx_...") or any
// other value keeps PostHog off.
export function posthogKey(env: Record<string, string | undefined> = process.env): string | undefined {
  const k = env.NEXT_PUBLIC_POSTHOG_KEY?.trim();
  return k && /^phc_[A-Za-z0-9]{20,80}$/.test(k) ? k : undefined;
}

// --- the opt-out flag -------------------------------------------------------------------------------------------------

/** localStorage key the Gaugemint script reads; value "true" means this browser is not counted. */
export const OPT_OUT_KEY = 'plausible_ignore';
/** URL parameter that sets (1) or clears (0) the flag. */
export const OPT_OUT_PARAM = 'meetingmind_ignore';

type KV = Pick<Storage, 'getItem' | 'setItem'> & Partial<Pick<Storage, 'removeItem'>>;

export function isOptedOut(store: KV | null | undefined): boolean {
  try {
    return store?.getItem(OPT_OUT_KEY) === 'true';
  } catch {
    return false;
  }
}

/** Applies `?meetingmind_ignore=1` (set the flag) or `=0` (clear it) from a query string. Returns what it did. */
export function applyOptOutParam(search: string, store: KV | null | undefined): 'set' | 'cleared' | null {
  try {
    const v = new URLSearchParams(search).get(OPT_OUT_PARAM);
    if (v === null || !store) return null;
    if (/^(1|true|on|yes)$/i.test(v.trim())) { store.setItem(OPT_OUT_KEY, 'true'); return 'set'; }
    if (/^(0|false|off|no)$/i.test(v.trim())) { store.removeItem?.(OPT_OUT_KEY); return 'cleared'; }
    return null;
  } catch {
    return null;
  }
}

/** The address with the opt-out parameter removed (path, other parameters and fragment kept). */
export function withoutOptOutParam(pathname: string, search: string, hash: string): string {
  const params = new URLSearchParams(search);
  params.delete(OPT_OUT_PARAM);
  const q = params.toString();
  return `${pathname}${q ? `?${q}` : ''}${hash}`;
}

/** Call once per page load: lets an internal browser switch itself off by visiting any page with the parameter. */
export function applyOptOutFromUrl(): 'set' | 'cleared' | null {
  try {
    if (typeof window === 'undefined') return null;
    const done = applyOptOutParam(window.location.search, window.localStorage);
    if (done) window.history.replaceState(window.history.state, '', withoutOptOutParam(window.location.pathname, window.location.search, window.location.hash));
    return done;
  } catch {
    return null;
  }
}

// --- when nothing may be sent -------------------------------------------------------------------------------------------

export interface NavLike {
  doNotTrack?: string | null;
  msDoNotTrack?: string | null;
  globalPrivacyControl?: boolean;
  webdriver?: boolean;
}

/** Window-level switches the Gaugemint script also honours. */
export interface WinLike {
  doNotTrack?: string | null;
  Cypress?: unknown;
  _phantom?: unknown;
  __nightmare?: unknown;
}

export interface Env {
  nav?: NavLike;
  win?: WinLike;
  hostname: string;
  protocol?: string;
  store?: KV | null;
}

/** Why this browser must not be counted by Gaugemint, or null when it may be. Same rules as the script, plus the opt-out flag. */
export function blockedReason(env: Env): string | null {
  const n = env.nav ?? {};
  const w = env.win ?? {};
  if (n.globalPrivacyControl === true) return 'global-privacy-control';
  if ([n.doNotTrack, n.msDoNotTrack, w.doNotTrack].some((v) => v === '1' || v === 'yes')) return 'do-not-track';
  if (/^localhost$|^127(\.\d+){3}$|^\[::1?\]$/.test(env.hostname) || env.protocol === 'file:') return 'localhost';
  if (n.webdriver === true || w.Cypress || w._phantom || w.__nightmare) return 'automated-browser';
  if (isOptedOut(env.store)) return 'opt-out-flag';
  return null;
}

// --- the tag ---------------------------------------------------------------------------------------------------------------

export function gaugemintAttributes(): Record<string, string> {
  return { 'data-domain': ANALYTICS_DOMAIN, 'data-include': COUNTED_PATHS.join(',') };
}

interface DocLike {
  getElementById(id: string): unknown;
  createElement(tag: string): { setAttribute(k: string, v: string): void; id: string; src: string; defer: boolean };
  head?: { appendChild(n: unknown): unknown } | null;
  body?: { appendChild(n: unknown): unknown } | null;
}

/** Adds the Gaugemint tag once unless this browser is excluded (then nothing loads at all). Returns whether a tag was added. */
export function loadGaugemintTag(doc: DocLike, env: Env): boolean {
  try {
    if (doc.getElementById('gaugemint')) return false;
    if (blockedReason(env)) return false;
    const el = doc.createElement('script');
    el.id = 'gaugemint';
    el.src = GAUGEMINT_SCRIPT_URL;
    el.defer = true;
    for (const [k, v] of Object.entries(gaugemintAttributes())) el.setAttribute(k, v);
    (doc.body ?? doc.head)?.appendChild(el);
    return true;
  } catch {
    return false;
  }
}

function safeStore(): Storage | null {
  try { return window.localStorage; } catch { return null; }
}

/** Browser entry point for [loadGaugemintTag]. */
export function loadGaugemintTagInBrowser(): boolean {
  try {
    if (typeof window === 'undefined') return false;
    return loadGaugemintTag(document as unknown as DocLike, {
      nav: window.navigator as unknown as NavLike,
      win: window as unknown as WinLike,
      hostname: window.location.hostname,
      protocol: window.location.protocol,
      store: safeStore(),
    });
  } catch {
    return false;
  }
}

/** localStorage key of the activation funnel's own-browser marker (?mm_test=1, see lib/activation.ts testBrowserReason). */
export const TEST_MARKER_KEY = 'mm_act_test';

/** True for our own browsers: the Gaugemint opt-out flag, the activation test marker, or an automated browser. PostHog sends it as `internal`. */
export function isInternalFlags(store: KV | null | undefined, webdriver: boolean | undefined): boolean {
  try {
    return isOptedOut(store) || store?.getItem(TEST_MARKER_KEY) === '1' || webdriver === true;
  } catch {
    return webdriver === true;
  }
}

export function isInternalBrowser(): boolean {
  try {
    return typeof window !== 'undefined' && isInternalFlags(window.localStorage, window.navigator.webdriver);
  } catch {
    return false;
  }
}
