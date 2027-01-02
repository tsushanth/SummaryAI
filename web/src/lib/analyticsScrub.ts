// Product analytics (PostHog) must never receive a credential that sits in a URL. On meetingmind.org that is:
//   /share/<token>                     share link (the last path piece is the secret)
//   /auth/callback?code=...            OAuth / recovery code
//   ...#access_token=... , ?token=...  Supabase session or recovery tokens
// posthog-js puts the full URL on every event ($current_url, $pathname, $referrer, $initial_*), so before_send runs every string through
// scrubUrlSecrets first. Pure functions, no DOM.

const PRIVATE_PATH = /(\/(?:share)\/)[^/?#\s"']+/gi;
const SECRET_PARAM = /([?&#](?:access_token|refresh_token|id_token|token|token_hash|code|key|email)=)[^&#\s"']*/gi;
// An email address anywhere in a string (an exception message, say) is replaced too: PostHog must never hold one.
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

/** "https://meetingmind.org/share/abc?code=x" -> "https://meetingmind.org/share/<private>?code=<private>". Other strings pass through unchanged. */
export function scrubUrlSecrets(s: string): string {
  return s.replace(PRIVATE_PATH, '$1<private>').replace(SECRET_PARAM, '$1<private>').replace(EMAIL, '<email>');
}

function scrubValue(v: unknown, depth: number): unknown {
  if (typeof v === 'string') return scrubUrlSecrets(v);
  if (depth > 8 || v === null || typeof v !== 'object') return v;
  if (Array.isArray(v)) return v.map((x) => scrubValue(x, depth + 1));
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = scrubValue(x, depth + 1);
  return o;
}

/** Scrubs every string in an event's property bag (a few levels deep: $set and $set_once carry the first-seen URL). */
export function scrubProps<T extends Record<string, unknown> | undefined>(props: T): T {
  return (props ? scrubValue(props, 0) : props) as T;
}
