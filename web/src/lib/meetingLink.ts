/** Helpers for the "add a meeting by link" form. Pure (node loads it in scripts/meetingLink.test.mjs). */

export const ZOOM_BROWSER_LINK_WARNING =
  'This is the link from the Zoom web page, and the bot often cannot join with it. In Zoom, choose "Copy invite link" and paste that instead.';
// Owner's wording (2026-12-18). Keep in step with Android R.string.zoom_no_passcode_warning.
export const ZOOM_NO_PASSCODE_WARNING =
  "This Zoom link has no passcode. If the meeting needs one, the bot can't join. Copy the invite link that includes the passcode.";

const ZOOM_HOSTS = ['zoom.us', 'zoom.com', 'zoomgov.com'];

/** A warning for a Zoom link the bot is likely to be refused with, else null. Advice only, never a block: the form still submits. */
export function zoomLinkWarning(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  const host = parsed.hostname.toLowerCase();
  if (!ZOOM_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) return null;
  if (parsed.pathname.startsWith('/wc/')) return ZOOM_BROWSER_LINK_WARNING;
  // Only meeting links (/j/<id>) and personal rooms (/my/<name>). Webinar and other links can rightly have no passcode.
  if (!/^\/(j|my)\//i.test(parsed.pathname)) return null;
  return parsed.searchParams.get('pwd') ? null : ZOOM_NO_PASSCODE_WARNING;
}

/**
 * Now (to the minute), as local date and time input values (toISOString() is UTC and gave tomorrow's date in the evening).
 * Not the next quarter hour: a user adding the meeting they are in got 9:15 at 9:03 and the bot waited until then (12-26).
 * The backend sends the bot immediately for a start that is past or at most 5 minutes away.
 */
export function getDefaultDateTime(now: Date = new Date()): { date: string; time: string } {
  const pad = (n: number) => String(n).padStart(2, '0');
  return {
    date: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`,
    time: `${pad(now.getHours())}:${pad(now.getMinutes())}`,
  };
}
