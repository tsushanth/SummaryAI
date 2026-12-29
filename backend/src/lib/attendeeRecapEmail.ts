/**
 * Attendee recap email: the message each calendar invitee gets after a recorded meeting's summary is ready.
 *
 * PENDING OWNER APPROVAL (2026-12-28). The subject, the body and the opt-out wording below are a proposal. Nothing
 * sends it while ATTENDEE_RECAP_ENABLED / ATTENDEE_RECAP_TESTER_IDS are unset (config/featureFlags.ts).
 *
 * One email per recipient, never a shared To/Cc line. Everything interpolated into the HTML is escaped. The transcript
 * is never included. Calendar event titles/descriptions are never used (DATA_SEGREGATION.md): the title is the
 * recording's own title.
 */

export interface AttendeeRecapEmailInput {
  /** The recording's title (generic or AI-written), never the calendar event title. */
  title: string;
  /** ISO start of the meeting. */
  startedAt: string;
  /** IANA zone of the calendar event; falls back to UTC. */
  timezone?: string | null;
  durationSeconds?: number | null;
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  /** Who recorded the meeting: their display name, or their email when they have none. */
  ownerName: string;
  /** Read-only share page for the full notes (no transcript); omitted when no link is made. */
  notesUrl?: string | null;
  /** Per-recipient opt-out link. Required: a recap is never rendered without one. */
  unsubscribeUrl: string;
  webAppUrl: string;
}

/** Longest lists we put in the email; the full notes link has the rest. */
export const RECAP_MAX_KEY_POINTS = 6;
export const RECAP_MAX_ACTION_ITEMS = 10;

/**
 * Sender postal address for the footer (US CAN-SPAM). This is the business address already published on
 * kreativekoala.llc (contact.html and the About page) and used by backend/scripts/lib/unsubscribe.mjs. Do not change it
 * here without changing the published one.
 */
export const RECAP_POSTAL_ADDRESS = 'KreativeKoalaSolutions LLC, 5900 Balcones Drive STE 100, Austin, TX 78731, United States';

const esc = (s: string) =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

const oneLine = (s: string) => s.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();

/** PROPOSED SUBJECT: "Meeting recap: {title}". Single line, capped at 150 characters. */
export function attendeeRecapSubject(title: string): string {
  return `Meeting recap: ${oneLine(title) || 'Meeting'}`.slice(0, 150);
}

export function formatRecapWhen(iso: string, timezone?: string | null): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const opts = (timeZone: string): Intl.DateTimeFormatOptions => ({
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone, timeZoneName: 'short',
  });
  try {
    return d.toLocaleString('en-US', opts(timezone || 'UTC'));
  } catch {
    return d.toLocaleString('en-US', opts('UTC'));
  }
}

function formatDuration(sec?: number | null): string {
  if (!sec || sec <= 0) return '';
  const m = Math.round(sec / 60);
  if (m < 60) return `${Math.max(m, 1)} min`;
  return `${Math.floor(m / 60)} h ${m % 60} min`;
}

const paragraphs = (text: string) => text.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);

export function renderAttendeeRecapEmail(input: AttendeeRecapEmailInput): { html: string; text: string } {
  if (!input.unsubscribeUrl) throw new Error('attendee recap needs an unsubscribe link');
  const base = input.webAppUrl.replace(/\/+$/, '');
  const owner = oneLine(input.ownerName) || 'A MeetingMind user';
  const meta = [formatRecapWhen(input.startedAt, input.timezone), formatDuration(input.durationSeconds)].filter(Boolean).join(' · ');
  const keyPoints = input.keyPoints.filter((k) => typeof k === 'string' && k.trim()).slice(0, RECAP_MAX_KEY_POINTS);
  const actions = input.actionItems.filter(Boolean).slice(0, RECAP_MAX_ACTION_ITEMS);

  // PROPOSED BODY TEXT (pending approval)
  const intro = `${owner} recorded this meeting with MeetingMind and shared the notes with the people invited.`;
  const why = `You got this email because you were invited to this meeting. Reply to reach ${owner}.`;
  const optOut = "Don't want meeting recaps from MeetingMind?";
  const optOutLink = 'Unsubscribe';
  const notesLabel = 'View the full notes';

  const section = (heading: string, inner: string) =>
    `<tr><td style="padding:20px 0 0 0;"><div style="font-size:13px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;color:#6b7280;margin-bottom:8px;">${heading}</div>${inner}</td></tr>`;
  const list = (items: string[]) =>
    `<ul style="margin:0;padding-left:20px;color:#111827;font-size:15px;line-height:1.55;">${items
      .map((i) => `<li style="margin-bottom:6px;">${esc(i)}</li>`)
      .join('')}</ul>`;

  const html = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f3f4f6;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f3f4f6;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:10px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
<tr><td style="padding:28px 28px 8px 28px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0">
<tr><td style="font-size:22px;font-weight:700;line-height:1.3;color:#111827;">${esc(input.title)}</td></tr>
${meta ? `<tr><td style="padding-top:4px;font-size:13px;color:#6b7280;">${esc(meta)}</td></tr>` : ''}
<tr><td style="padding-top:14px;font-size:14px;line-height:1.55;color:#374151;">${esc(intro)}</td></tr>
${section('Summary', paragraphs(input.summary).map((p) => `<p style="margin:0 0 10px 0;font-size:15px;line-height:1.6;color:#111827;">${esc(p)}</p>`).join('') || '<p style="margin:0;font-size:15px;color:#6b7280;">No summary available.</p>')}
${keyPoints.length ? section('Key points', list(keyPoints)) : ''}
${actions.length ? section('Action items', list(actions)) : ''}
${input.notesUrl ? `<tr><td style="padding:24px 0 0 0;"><a href="${esc(input.notesUrl)}" style="display:inline-block;background:#4f46e5;color:#ffffff;text-decoration:none;font-size:15px;font-weight:600;padding:10px 18px;border-radius:8px;">${esc(notesLabel)}</a></td></tr>` : ''}
</table></td></tr>
<tr><td style="padding:24px 28px 28px 28px;">
<div style="border-top:1px solid #e5e7eb;padding-top:16px;font-size:12px;line-height:1.6;color:#6b7280;">
${esc(why)}<br>
${esc(optOut)} <a href="${esc(input.unsubscribeUrl)}" style="color:#4f46e5;text-decoration:underline;">${esc(optOutLink)}</a><br>
<a href="${esc(base)}" style="color:#4f46e5;text-decoration:underline;">MeetingMind</a> &middot; ${esc(base.replace(/^https?:\/\//, ''))}<br>
${esc(RECAP_POSTAL_ADDRESS)}
</div></td></tr>
</table></td></tr></table>
</body></html>`;

  const lines = [
    input.title,
    meta,
    '',
    intro,
    '',
    'SUMMARY',
    ...paragraphs(input.summary).flatMap((p) => [p, '']),
    ...(keyPoints.length ? ['KEY POINTS', ...keyPoints.map((k) => `- ${k}`), ''] : []),
    ...(actions.length ? ['ACTION ITEMS', ...actions.map((a) => `- ${a}`), ''] : []),
    ...(input.notesUrl ? [`${notesLabel}: ${input.notesUrl}`, ''] : []),
    '--',
    why,
    `${optOut} ${optOutLink}: ${input.unsubscribeUrl}`,
    `MeetingMind, ${base}`,
    RECAP_POSTAL_ADDRESS,
  ];
  return { html, text: lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n' };
}
