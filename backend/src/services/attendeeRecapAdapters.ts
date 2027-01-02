/**
 * Real dependencies for services/attendeeRecap.ts (Supabase, the calendar providers, Resend). Tests use fakes instead.
 * PENDING OWNER APPROVAL (2026-12-28): only reached when the attendee recap switch is on.
 *
 * The attendee list is read from Google (events.get) or Microsoft Graph (/me/events/{id}) with the read-only scopes the
 * calendar connection already has, and is never written to the database.
 */
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { hasAttendeeRecap } from '../config/featureFlags.js';
import { sendEmail } from '../lib/email.js';
import { reportAlert } from '../lib/alerts.js';
import { actionItemLine } from '../lib/summaryEmail.js';
import { displaySummary } from '../lib/speakers.js';
import { attendeeRecapSubject, renderAttendeeRecapEmail } from '../lib/attendeeRecapEmail.js';
import { generateShareToken, hashShareToken } from '../lib/shareToken.js';
import { encryptToken, decryptToken } from './encryptionService.js';
import { GoogleCalendarService } from './googleCalendarService.js';
import { MicrosoftCalendarService } from './microsoftCalendarService.js';
import type { CalendarConnection } from '../types/meetings.js';
import { runAttendeeRecap, type AttendeeRecapDeps, type CalendarAttendee, type RecapOutcome } from './attendeeRecap.js';

const FETCH_TIMEOUT_MS = 10_000;

async function accessTokenFor(connection: CalendarConnection): Promise<string> {
  const token = decryptToken(connection.access_token);
  if (new Date(connection.token_expires_at).getTime() - 60_000 > Date.now()) return token;
  if (!connection.refresh_token) throw new Error('calendar token expired');
  const refresh = connection.provider === 'microsoft'
    ? (r: string) => MicrosoftCalendarService.refreshToken(r)
    : (r: string) => GoogleCalendarService.refreshToken(r);
  const t = await refresh(decryptToken(connection.refresh_token));
  const updates: Record<string, string> = {
    access_token: encryptToken(t.access_token),
    token_expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
  };
  if (t.refresh_token) updates.refresh_token = encryptToken(t.refresh_token);
  await supabaseAdmin.from('calendar_connections').update(updates).eq('id', connection.id);
  return t.access_token;
}

async function getJson(url: string, accessToken: string): Promise<Record<string, unknown>> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`calendar event read failed: ${res.status}`);
  return (await res.json()) as Record<string, unknown>;
}

type GoogleAttendee = { email?: string; resource?: boolean; self?: boolean; responseStatus?: string };
type GraphAttendee = { type?: string; emailAddress?: { address?: string }; status?: { response?: string } };

export function googleAttendees(event: Record<string, unknown>): CalendarAttendee[] {
  const list = (Array.isArray(event.attendees) ? event.attendees : []) as GoogleAttendee[];
  const out: CalendarAttendee[] = list.map((a) => ({ email: a.email ?? '', resource: a.resource === true, self: a.self === true, response: a.responseStatus }));
  const org = event.organizer as { email?: string; self?: boolean } | undefined;
  if (org?.email) out.push({ email: org.email, self: org.self === true, response: 'accepted' });
  return out;
}

export function graphAttendees(event: Record<string, unknown>): CalendarAttendee[] {
  const list = (Array.isArray(event.attendees) ? event.attendees : []) as GraphAttendee[];
  const out: CalendarAttendee[] = list.map((a) => ({
    email: a.emailAddress?.address ?? '',
    resource: a.type === 'resource',
    response: a.status?.response === 'declined' ? 'declined' : a.status?.response,
  }));
  const org = (event.organizer as { emailAddress?: { address?: string } } | undefined)?.emailAddress?.address;
  if (org) out.push({ email: org, response: 'accepted' });
  return out;
}

const deps: AttendeeRecapDeps = {
  env: process.env,
  hasFeature: (userId) => hasAttendeeRecap(userId),

  async loadContext(recordingId) {
    const { data: rec } = await supabaseAdmin
      .from('recordings')
      .select('id, user_id, status, title, created_at, duration_seconds, meeting_id')
      .eq('id', recordingId)
      .maybeSingle();
    if (!rec || !rec.meeting_id) return null;
    const { data: meeting } = await supabaseAdmin
      .from('meetings')
      .select('id, user_id, source, calendar_connection_id, calendar_event_id, scheduled_start, timezone')
      .eq('id', rec.meeting_id)
      .maybeSingle();
    if (!meeting || meeting.user_id !== rec.user_id) return null;
    const { data: profile } = await supabaseAdmin.from('profiles').select('email, display_name, preferences').eq('id', rec.user_id).maybeSingle();
    let calendarEmail: string | null = null;
    if (meeting.calendar_connection_id) {
      const { data: conn } = await supabaseAdmin.from('calendar_connections').select('provider_email').eq('id', meeting.calendar_connection_id).maybeSingle();
      calendarEmail = conn?.provider_email ?? null;
    }
    const prefs = (profile?.preferences ?? {}) as Record<string, unknown>;
    const ownerEmails = [profile?.email, calendarEmail].filter((e): e is string => typeof e === 'string' && !!e);
    return {
      recordingId,
      userId: rec.user_id,
      meetingId: meeting.id,
      recordingStatus: rec.status,
      title: rec.title || 'Meeting',
      startedAt: meeting.scheduled_start || rec.created_at,
      timezone: meeting.timezone ?? null,
      durationSeconds: rec.duration_seconds ?? null,
      calendar: meeting.source === 'calendar' && meeting.calendar_connection_id && meeting.calendar_event_id
        ? { connectionId: meeting.calendar_connection_id, eventId: meeting.calendar_event_id }
        : null,
      ownerEmails,
      ownerName: (typeof profile?.display_name === 'string' && profile.display_name.trim()) || ownerEmails[0] || 'A MeetingMind user',
      preferenceOn: prefs.attendee_recap === true,
    };
  },

  async loadSummary(recordingId) {
    const { data: summary } = await supabaseAdmin.from('summaries').select('summary, key_points, action_items').eq('recording_id', recordingId).maybeSingle();
    if (!summary) return null;
    const { data: transcript } = await supabaseAdmin.from('transcripts').select('speaker_names').eq('recording_id', recordingId).maybeSingle();
    const shown = displaySummary(summary, transcript?.speaker_names);
    return {
      summary: shown.summary || '',
      keyPoints: Array.isArray(shown.key_points) ? shown.key_points.filter((k: unknown): k is string => typeof k === 'string') : [],
      actionItems: (Array.isArray(shown.action_items) ? shown.action_items : []).map(actionItemLine).filter((a: string | null): a is string => !!a),
    };
  },

  async fetchAttendees(calendar, userId) {
    const { data: conn } = await supabaseAdmin.from('calendar_connections').select('*').eq('id', calendar.connectionId).eq('user_id', userId).maybeSingle();
    if (!conn) return null;
    const connection = conn as CalendarConnection;
    const token = await accessTokenFor(connection);
    const id = encodeURIComponent(calendar.eventId);
    if (connection.provider === 'microsoft') {
      return graphAttendees(await getJson(`https://graph.microsoft.com/v1.0/me/events/${id}?$select=attendees,organizer`, token));
    }
    const fields = encodeURIComponent('attendees(email,resource,self,responseStatus),organizer(email,self)');
    return googleAttendees(await getJson(`https://www.googleapis.com/calendar/v3/calendars/primary/events/${id}?fields=${fields}`, token));
  },

  async optedOutHashes(hashes) {
    if (hashes.length === 0) return new Set();
    const { data, error } = await supabaseAdmin.from('attendee_recap_optouts').select('email_hash').in('email_hash', hashes);
    // Cannot tell who opted out: treat everyone as opted out rather than mail someone who said no.
    if (error) return new Set(hashes);
    return new Set((data ?? []).map((r: { email_hash: string }) => r.email_hash));
  },

  async sendsInLastDay(userId) {
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { count, error } = await supabaseAdmin.from('attendee_recap_sends').select('id', { count: 'exact', head: true }).eq('user_id', userId).gte('created_at', since);
    // Unknown count: fail closed (the cap must not silently switch off).
    return error ? Number.MAX_SAFE_INTEGER : count ?? 0;
  },

  async claimRun(ctx) {
    const { error } = await supabaseAdmin
      .from('attendee_recap_runs')
      .insert({ recording_id: ctx.recordingId, user_id: ctx.userId, meeting_id: ctx.meetingId, status: 'running' });
    return !error;
  },

  async finishRun(recordingId, status, recipientCount) {
    await supabaseAdmin.from('attendee_recap_runs').update({ status, recipient_count: recipientCount, finished_at: new Date().toISOString() }).eq('recording_id', recordingId);
  },

  async createNotesLink(ctx, days) {
    const token = generateShareToken();
    const { error } = await supabaseAdmin.from('recording_shares').insert({
      recording_id: ctx.recordingId,
      user_id: ctx.userId,
      token_hash: hashShareToken(token),
      include_transcript: false,
      expires_at: new Date(Date.now() + days * 86_400_000).toISOString(),
    });
    if (error) return null;
    return `${config.WEB_APP_URL.replace(/\/+$/, '')}/share/${token}`;
  },

  async logSend(row) {
    const { error } = await supabaseAdmin.from('attendee_recap_sends').insert({
      recording_id: row.recordingId, user_id: row.userId, meeting_id: row.meetingId, recipient_hash: row.recipientHash, status: row.status,
    });
    if (error) reportAlert('summary_email', 'RECAP_SEND_LOG_WRITE_FAILED');
  },

  async sendEmail(email) {
    await sendEmail({ app: 'meetingmind', to: email.to, subject: email.subject, html: email.html, text: email.text, replyTo: email.replyTo, headers: email.headers });
  },

  render: renderAttendeeRecapEmail,
  subject: attendeeRecapSubject,
  webAppUrl: config.WEB_APP_URL,
  serviceUrl: config.SERVICE_URL,
  log: (m) => console.log(m),
};

/** Called by the processing pipeline after a summary is stored. Never throws. */
export async function sendAttendeeRecapIfEnabled(recordingId: string, userId: string): Promise<RecapOutcome | null> {
  try {
    return await runAttendeeRecap(recordingId, userId, deps);
  } catch (err) {
    console.error(`[AttendeeRecap] recording ${recordingId}:`, err instanceof Error ? err.message : err);
    return null;
  }
}
