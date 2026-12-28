/**
 * Attendee recap: after a calendar meeting's summary is ready, email each invitee a recap (Fireflies-style).
 *
 * PENDING OWNER APPROVAL (2026-12-28). Off unless ATTENDEE_RECAP_ENABLED (or ATTENDEE_RECAP_TESTER_IDS) is set AND the
 * account turned the setting on (profiles.preferences.attendee_recap === true; default off). Proposed rules:
 *
 *  - Only meetings imported from a connected calendar (meetings.source = 'calendar', with a calendar event id). Meetings
 *    joined from a pasted link and phone/app recordings have no attendee list and get nothing.
 *  - Only after the summary row exists and the recording is 'completed'.
 *  - The attendee list is read from the calendar provider at send time and kept in memory only (never stored).
 *  - Left out: declined invitees, rooms/resources (Google resource flag, Microsoft type 'resource', *.calendar.google.com
 *    addresses), other notetaker bots and our own sending domains, malformed addresses, duplicates (case-insensitive),
 *    and anyone who unsubscribed. The account owner is matched on every address we know (profile email, the calendar
 *    account email, Google's self flag) and gets exactly one copy (RECAP_OWNER_COPY).
 *  - At most RECAP_MAX_RECIPIENTS people per meeting. A meeting with more eligible people sends to nobody (an arbitrary
 *    subset is worse than none; a meeting that big is usually a webinar or an all-hands). At most
 *    RECAP_MAX_SENDS_PER_USER_PER_DAY recap emails per account per 24 hours.
 *  - One email per person (no visible list of other addresses), Reply-To the owner, List-Unsubscribe one-click header.
 *  - Idempotent per recording: a run row is claimed first (primary key = recording id); a second call does nothing.
 *  - Each send is logged as a hash of the address plus a status. The summary text is not stored again.
 *
 * Nothing here throws to the caller: the processing pipeline calls it fire-and-forget.
 */
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

export const RECAP_MAX_RECIPIENTS = 15;
export const RECAP_MAX_SENDS_PER_USER_PER_DAY = 100;
export const RECAP_OWNER_COPY = true;
/** Days the "View the full notes" share link stays valid. 0 = no link in the email. */
export const RECAP_NOTES_LINK_DAYS = 30;

export interface CalendarAttendee {
  email: string;
  /** Google `resource: true`, Microsoft attendee type 'resource'. */
  resource?: boolean;
  /** Google `self: true`: this attendee is the calendar's own account. */
  self?: boolean;
  /** Normalised: 'accepted' | 'declined' | 'tentative' | 'needsAction' | other. */
  response?: string;
}

/** Addresses that are never people: other notetakers and our own senders. Matched on the domain. */
const NON_PERSON_DOMAINS = [
  'resource.calendar.google.com',
  'group.calendar.google.com',
  'group.v.calendar.google.com',
  'import.calendar.google.com',
  'meetingmind.org',
  'send.meetingmind.org',
  'fireflies.ai',
  'otter.ai',
  'read.ai',
  'fathom.video',
  'tldv.io',
  'recall.ai',
];

const EMAIL_RE = /^[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[^\s@<>()",;:]{2,}$/;

export const normalizeEmail = (e: unknown): string => (typeof e === 'string' ? e.trim().toLowerCase() : '');
export const emailHash = (email: string): string => createHash('sha256').update(normalizeEmail(email), 'utf8').digest('hex');

function nonPerson(email: string, extraExcluded: Set<string>): boolean {
  if (extraExcluded.has(email)) return true;
  const domain = email.slice(email.lastIndexOf('@') + 1);
  return NON_PERSON_DOMAINS.some((d) => domain === d || domain.endsWith(`.${d}`));
}

export type RecipientSkip = 'over_cap';

export interface RecipientSelection {
  /** Who gets an email, in calendar order, owner copy (if any) first. */
  recipients: string[];
  /** Set when the meeting sends to nobody on purpose. */
  skip?: RecipientSkip;
  counts: { attendees: number; declined: number; resource: number; nonPerson: number; owner: number; optedOut: number; invalid: number; duplicate: number };
}

/**
 * Pure recipient rule. `ownerEmails` are every address that belongs to the account; `optedOut` are hashes of addresses
 * that unsubscribed; `excluded` are extra addresses from ATTENDEE_RECAP_EXCLUDE_EMAILS.
 */
export function selectRecipients(args: {
  attendees: CalendarAttendee[];
  ownerEmails: string[];
  optedOut: Set<string>;
  excluded?: string[];
  cap?: number;
  ownerCopy?: boolean;
}): RecipientSelection {
  const cap = args.cap ?? RECAP_MAX_RECIPIENTS;
  const owners = new Set(args.ownerEmails.map(normalizeEmail).filter(Boolean));
  const excluded = new Set((args.excluded ?? []).map(normalizeEmail).filter(Boolean));
  const counts = { attendees: args.attendees.length, declined: 0, resource: 0, nonPerson: 0, owner: 0, optedOut: 0, invalid: 0, duplicate: 0 };
  const seen = new Set<string>();
  const others: string[] = [];

  for (const a of args.attendees) {
    const email = normalizeEmail(a?.email);
    if (!email || !EMAIL_RE.test(email) || email.length > 254) { counts.invalid++; continue; }
    if (a.self || owners.has(email)) { counts.owner++; owners.add(email); continue; }
    if (seen.has(email)) { counts.duplicate++; continue; }
    seen.add(email);
    if (a.resource) { counts.resource++; continue; }
    if (nonPerson(email, excluded)) { counts.nonPerson++; continue; }
    if (a.response === 'declined') { counts.declined++; continue; }
    if (args.optedOut.has(emailHash(email))) { counts.optedOut++; continue; }
    others.push(email);
  }

  // No other person: no recap (the owner alone already has the summary in the app).
  if (others.length === 0) return { recipients: [], counts };
  if (others.length > cap) return { recipients: [], skip: 'over_cap', counts };

  const ownerAddress = normalizeEmail(args.ownerEmails[0]);
  const ownerCopy = (args.ownerCopy ?? RECAP_OWNER_COPY) && ownerAddress && EMAIL_RE.test(ownerAddress) && !args.optedOut.has(emailHash(ownerAddress));
  return { recipients: ownerCopy ? [ownerAddress, ...others] : others, counts };
}

// ── Unsubscribe tokens ───────────────────────────────────────────────────────
// Token = <sha256 of address, hex>.<HMAC-SHA256(secret, hash), base64url, 32 chars>. The address itself is not in the link.

export function unsubscribeToken(email: string, secret: string): string {
  const h = emailHash(email);
  return `${h}.${createHmac('sha256', secret).update(h).digest('base64url').slice(0, 32)}`;
}

/** Returns the address hash when the token is genuine, otherwise null. */
export function verifyUnsubscribeToken(token: string, secret: string | undefined): string | null {
  if (!secret || typeof token !== 'string') return null;
  const m = /^([0-9a-f]{64})\.([A-Za-z0-9_-]{32})$/.exec(token);
  if (!m) return null;
  const want = Buffer.from(createHmac('sha256', secret).update(m[1]).digest('base64url').slice(0, 32));
  const got = Buffer.from(m[2]);
  return want.length === got.length && timingSafeEqual(want, got) ? m[1] : null;
}

// ── Orchestration ────────────────────────────────────────────────────────────

export interface RecapContext {
  recordingId: string;
  userId: string;
  meetingId: string;
  recordingStatus: string;
  title: string;
  startedAt: string;
  timezone: string | null;
  durationSeconds: number | null;
  calendar: { connectionId: string; eventId: string } | null;
  ownerEmails: string[];
  ownerName: string;
  preferenceOn: boolean;
}

export interface RecapSummary {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
}

export type RecapRunStatus =
  | 'sent' | 'no_recipients' | 'over_cap' | 'daily_cap' | 'no_attendees' | 'calendar_unavailable' | 'failed';

export interface RecapEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
  replyTo?: string;
  headers: Record<string, string>;
}

/** Everything with a side effect, so tests use fakes and nothing real is sent. */
export interface AttendeeRecapDeps {
  env: Record<string, string | undefined>;
  hasFeature(userId: string): boolean;
  loadContext(recordingId: string): Promise<RecapContext | null>;
  loadSummary(recordingId: string): Promise<RecapSummary | null>;
  fetchAttendees(calendar: { connectionId: string; eventId: string }, userId: string): Promise<CalendarAttendee[] | null>;
  optedOutHashes(hashes: string[]): Promise<Set<string>>;
  sendsInLastDay(userId: string): Promise<number>;
  /** Inserts the per-recording run row. False when one already exists (another call got there first). */
  claimRun(ctx: RecapContext): Promise<boolean>;
  finishRun(recordingId: string, status: RecapRunStatus, recipientCount: number): Promise<void>;
  createNotesLink(ctx: RecapContext, days: number): Promise<string | null>;
  logSend(row: { recordingId: string; userId: string; meetingId: string; recipientHash: string; status: 'sent' | 'failed' }): Promise<void>;
  sendEmail(email: RecapEmail): Promise<void>;
  render(input: import('../lib/attendeeRecapEmail.js').AttendeeRecapEmailInput): { html: string; text: string };
  subject(title: string): string;
  webAppUrl: string;
  serviceUrl: string | undefined;
  log(msg: string): void;
}

export type RecapOutcome =
  | { done: false; reason: 'switch_off' | 'preference_off' | 'not_found' | 'not_calendar' | 'not_ready' | 'no_summary' | 'no_unsubscribe_secret' | 'already_ran' }
  | { done: true; status: RecapRunStatus; sent: number; failed: number };

export async function runAttendeeRecap(recordingId: string, userId: string, deps: AttendeeRecapDeps): Promise<RecapOutcome> {
  // The switch is checked before any read, so with it off this costs nothing.
  if (!deps.hasFeature(userId)) return { done: false, reason: 'switch_off' };
  const secret = deps.env.ATTENDEE_RECAP_UNSUBSCRIBE_SECRET;
  if (!secret || !deps.serviceUrl) return { done: false, reason: 'no_unsubscribe_secret' };

  const ctx = await deps.loadContext(recordingId);
  if (!ctx || ctx.userId !== userId) return { done: false, reason: 'not_found' };
  if (!ctx.preferenceOn) return { done: false, reason: 'preference_off' };
  if (!ctx.calendar) return { done: false, reason: 'not_calendar' };
  if (ctx.recordingStatus !== 'completed') return { done: false, reason: 'not_ready' };
  const summary = await deps.loadSummary(recordingId);
  if (!summary) return { done: false, reason: 'no_summary' };

  if (!(await deps.claimRun(ctx))) return { done: false, reason: 'already_ran' };

  const finish = async (status: RecapRunStatus, sent = 0, failed = 0): Promise<RecapOutcome> => {
    await deps.finishRun(recordingId, status, sent);
    deps.log(`[AttendeeRecap] recording ${recordingId}: ${status} (sent ${sent}, failed ${failed})`);
    return { done: true, status, sent, failed };
  };

  let attendees: CalendarAttendee[] | null;
  try {
    attendees = await deps.fetchAttendees(ctx.calendar, userId);
  } catch {
    return finish('calendar_unavailable');
  }
  if (!attendees || attendees.length === 0) return finish('no_attendees');

  const candidates = attendees.map((a) => normalizeEmail(a.email)).filter(Boolean);
  const optedOut = await deps.optedOutHashes([...new Set([...candidates, ...ctx.ownerEmails.map(normalizeEmail)])].map(emailHash));
  const excluded = String(deps.env.ATTENDEE_RECAP_EXCLUDE_EMAILS ?? '').split(',');
  const sel = selectRecipients({ attendees, ownerEmails: ctx.ownerEmails, optedOut, excluded });
  if (sel.skip === 'over_cap') return finish('over_cap');
  if (sel.recipients.length === 0) return finish('no_recipients');
  if ((await deps.sendsInLastDay(userId)) + sel.recipients.length > RECAP_MAX_SENDS_PER_USER_PER_DAY) return finish('daily_cap');

  const notesUrl = RECAP_NOTES_LINK_DAYS > 0 ? await deps.createNotesLink(ctx, RECAP_NOTES_LINK_DAYS).catch(() => null) : null;
  const subject = deps.subject(ctx.title);
  const base = deps.serviceUrl.replace(/\/+$/, '');
  const replyTo = normalizeEmail(ctx.ownerEmails[0]) || undefined;

  let sent = 0;
  let failed = 0;
  // One at a time: a handful of emails, and a provider error on one must not race the log rows of the others.
  for (const to of sel.recipients) {
    const unsubscribeUrl = `${base}/api/public/recap-unsubscribe/${unsubscribeToken(to, secret)}`;
    const { html, text } = deps.render({
      title: ctx.title,
      startedAt: ctx.startedAt,
      timezone: ctx.timezone,
      durationSeconds: ctx.durationSeconds,
      summary: summary.summary,
      keyPoints: summary.keyPoints,
      actionItems: summary.actionItems,
      ownerName: ctx.ownerName,
      notesUrl,
      unsubscribeUrl,
      webAppUrl: deps.webAppUrl,
    });
    let status: 'sent' | 'failed' = 'sent';
    try {
      await deps.sendEmail({
        to, subject, html, text, replyTo: to === replyTo ? undefined : replyTo,
        headers: { 'List-Unsubscribe': `<${unsubscribeUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
      });
      sent++;
    } catch {
      status = 'failed';
      failed++;
    }
    await deps.logSend({ recordingId, userId, meetingId: ctx.meetingId, recipientHash: emailHash(to), status }).catch(() => undefined);
  }
  return finish(sent > 0 ? 'sent' : 'failed', sent, failed);
}
