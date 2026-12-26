/**
 * Push notifications to the Android app through Firebase Cloud Messaging (HTTP v1).
 *
 * Credential: FCM_SERVICE_ACCOUNT_JSON, a service-account key of the Firebase project the app is registered in
 * (meetingmind-kk; its firebase-adminsdk account can send). Without it every send is skipped and logged once, so the
 * feature is off until the secret exists. Device tokens live in push_tokens (migration 047, routes/pushTokens.ts).
 *
 * Messages are data-only and high priority: the app builds the notification itself, in the user's language, with a tap
 * that opens the recording (android/.../push/MeetingMindMessagingService.kt). Keep the data keys in step with it.
 *
 * Nothing here throws: a push is a courtesy, and the Recall webhook that triggers it must never fail because of it.
 */
import { createHash } from 'node:crypto';
import { GoogleAuth } from 'google-auth-library';
import { supabaseAdmin } from '../lib/supabase.js';

export type PushResult = 'sent' | 'invalid_token' | 'failed';

/** Sends one data message to one device token. Swapped for a fake in tests. */
export interface PushClient {
  send(token: string, data: Record<string, string>): Promise<PushResult>;
}

/** The type the app switches on. */
export const BOT_WAITING_ROOM_PUSH = 'bot_waiting_room';

const SEND_TIMEOUT_MS = 5_000;
const TAG = '[Push]';

class FcmClient implements PushClient {
  private auth: GoogleAuth;
  private projectId: string;

  constructor(serviceAccount: { project_id: string; client_email: string; private_key: string }) {
    this.projectId = serviceAccount.project_id;
    this.auth = new GoogleAuth({
      credentials: { client_email: serviceAccount.client_email, private_key: serviceAccount.private_key },
      projectId: serviceAccount.project_id,
      scopes: ['https://www.googleapis.com/auth/firebase.messaging'],
    });
  }

  async send(token: string, data: Record<string, string>): Promise<PushResult> {
    const accessToken = await this.auth.getAccessToken();
    const res = await fetch(`https://fcm.googleapis.com/v1/projects/${this.projectId}/messages:send`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: { token, data, android: { priority: 'high', ttl: '600s' } } }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    });
    if (res.ok) return 'sent';
    const body = await res.text().catch(() => '');
    return isDeadToken(res.status, body) ? 'invalid_token' : (console.error(`${TAG} FCM ${res.status}: ${body.slice(0, 300)}`), 'failed');
  }
}

/** FCM's answers for a token that will never work again: the app was uninstalled, or the token is malformed or stale. */
export function isDeadToken(status: number, body: string): boolean {
  if (status === 404) return true; // UNREGISTERED
  return status === 400 && /UNREGISTERED|registration[- ]token|INVALID_ARGUMENT.*token/i.test(body);
}

let client: PushClient | null | undefined;
let warnedMissing = false;

function defaultClient(): PushClient | null {
  const raw = process.env.FCM_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try {
    const sa = JSON.parse(raw);
    if (!sa.project_id || !sa.client_email || !sa.private_key) throw new Error('missing project_id, client_email or private_key');
    return new FcmClient(sa);
  } catch (e) {
    console.error(`${TAG} FCM_SERVICE_ACCOUNT_JSON is not a usable service-account key: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}

function pushClient(): PushClient | null {
  if (client === undefined) client = defaultClient();
  return client;
}

/** Tests: a fake client, or null for "no credential". Pass undefined to go back to the environment. */
export function setPushClient(c: PushClient | null | undefined): void {
  client = c;
  warnedMissing = false;
}

/**
 * Why a notice reached no device, for notif_failed: no token on file (no_token), the token lookup failed (token_lookup),
 * FCM said the token is dead (invalid_token, the token is then deleted), FCM refused it (fcm_error), the request threw or
 * timed out (send_error), the server has no FCM key (disabled), or there was no name for the approved text (no_label).
 */
export type NotifFailReason = 'no_token' | 'token_lookup' | 'invalid_token' | 'fcm_error' | 'send_error' | 'disabled' | 'no_label';

/**
 * One row per device per notice in activation_events (names notif_sent / notif_failed, migration 053): the notice's type
 * and, for a failure, the reason. No token, title or text. Never throws and never holds up the caller's result.
 */
export async function recordNotif(
  name: 'notif_sent' | 'notif_failed',
  userId: string,
  kind: string,
  reason?: NotifFailReason
): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from('activation_events').insert({
      anon_id: `push-${createHash('sha256').update(userId).digest('hex').slice(0, 32)}`,
      user_id: userId,
      name,
      platform: 'server',
      props: { kind: /^[a-z_]{1,40}$/.test(kind) ? kind : 'other', ...(reason ? { reason } : {}) },
    });
    if (error) console.error(`${TAG} ${name} not stored: ${error.code ?? 'error'}`);
  } catch {
    console.error(`${TAG} ${name} not stored`);
  }
}

/** Send to every device of the user. Dead tokens are deleted. Returns the number of devices reached. */
export async function sendToUser(userId: string, data: Record<string, string>): Promise<number> {
  const kind = data.type || 'other';
  const c = pushClient();
  if (!c) {
    await recordNotif('notif_failed', userId, kind, 'disabled');
    return 0;
  }
  const { data: rows, error } = await supabaseAdmin.from('push_tokens').select('token').eq('user_id', userId);
  if (error) {
    console.error(`${TAG} token lookup failed: ${error.message}`);
    await recordNotif('notif_failed', userId, kind, 'token_lookup');
    return 0;
  }
  const tokens = (rows ?? []) as Array<{ token: string }>;
  if (!tokens.length) await recordNotif('notif_failed', userId, kind, 'no_token');
  let reached = 0;
  for (const { token } of tokens) {
    let result: PushResult;
    let threw = false;
    try {
      result = await c.send(token, data);
    } catch (e) {
      console.error(`${TAG} send failed: ${e instanceof Error ? e.message : e}`);
      result = 'failed';
      threw = true;
    }
    if (result === 'sent') await recordNotif('notif_sent', userId, kind);
    else await recordNotif('notif_failed', userId, kind, result === 'invalid_token' ? 'invalid_token' : threw ? 'send_error' : 'fcm_error');
    if (result === 'sent') reached++;
    if (result === 'invalid_token') {
      const { error: delError } = await supabaseAdmin.from('push_tokens').delete().eq('token', token);
      if (delError) console.error(`${TAG} could not delete a dead token: ${delError.message}`);
      else console.log(`${TAG} deleted a dead token of user ${userId.slice(0, 8)}`);
    }
  }
  return reached;
}

const PLATFORM_NAMES: Record<string, string> = {
  zoom: 'Zoom',
  google_meet: 'Google Meet',
  microsoft_teams: 'Microsoft Teams',
  teams: 'Microsoft Teams',
  webex: 'Webex',
  goto_meeting: 'GoTo Meeting',
};

/** What the notification calls the meeting: its title, else the platform, else nothing (the app has a generic line). */
export function meetingLabel(meeting: { title?: string | null; platform?: string | null }): string {
  const title = meeting.title?.trim();
  if (title) return title.slice(0, 120);
  return (meeting.platform && PLATFORM_NAMES[meeting.platform]) || '';
}

/**
 * The bot reached the meeting's waiting room: tell the user to admit it, once per bot run. The run is claimed first
 * (bot_runs.waiting_room_push_at), so a repeated or replayed webhook sends nothing. Never throws.
 */
export async function notifyBotWaiting(
  botRun: { id: string; user_id: string; meeting_id: string },
  meeting: { id: string; title?: string | null; platform?: string | null; recording_id?: string | null }
): Promise<'sent' | 'no_devices' | 'already_sent' | 'disabled' | 'failed'> {
  try {
    if (!pushClient()) {
      if (!warnedMissing) console.warn(`${TAG} FCM_SERVICE_ACCOUNT_JSON is not set: waiting-room pushes are off`);
      warnedMissing = true;
      return 'disabled';
    }
    const { data: claimed, error } = await supabaseAdmin
      .from('bot_runs')
      .update({ waiting_room_push_at: new Date().toISOString() })
      .eq('id', botRun.id)
      .is('waiting_room_push_at', null)
      .select('id');
    if (error) {
      console.error(`${TAG} could not claim bot_run=${botRun.id.slice(0, 8)}: ${error.message}`);
      return 'failed';
    }
    if (!claimed?.length) return 'already_sent';

    const reached = await sendToUser(botRun.user_id, {
      type: BOT_WAITING_ROOM_PUSH,
      meeting_id: meeting.id,
      bot_run_id: botRun.id,
      recording_id: meeting.recording_id ?? '',
      meeting_label: meetingLabel(meeting),
    });
    console.log(`${TAG} waiting-room push for bot_run=${botRun.id.slice(0, 8)} reached ${reached} device(s)`);
    return reached > 0 ? 'sent' : 'no_devices';
  } catch (e) {
    console.error(`${TAG} waiting-room push failed: ${e instanceof Error ? e.message : e}`);
    return 'failed';
  }
}

/**
 * Many bots pass through the waiting room in a few seconds (the host admits everyone, or the meeting lets them straight in).
 * So the push waits this long and is sent only if the run is still in the waiting room then.
 * Seen on real bots: 4-20 s for a waiting room that opened by itself, minutes when someone had to admit the bot.
 */
export const WAITING_ROOM_PUSH_DELAY_MS = 15_000;

/** Re-reads the run: still in the waiting room and not failed means the push is sent (once). Never throws. */
export async function notifyIfStillWaiting(
  botRunId: string,
  meeting: { id: string; title?: string | null; platform?: string | null; recording_id?: string | null }
): Promise<'sent' | 'no_devices' | 'already_sent' | 'disabled' | 'failed' | 'not_waiting'> {
  try {
    const { data: run, error } = await supabaseAdmin
      .from('bot_runs')
      .select('id, user_id, meeting_id, status, recall_status')
      .eq('id', botRunId)
      .maybeSingle();
    if (error || !run) return 'not_waiting';
    const r = run as { id: string; user_id: string; meeting_id: string; status: string; recall_status: string | null };
    if (r.recall_status !== 'in_waiting_room' || r.status === 'failed') return 'not_waiting';
    return await notifyBotWaiting(r, meeting);
  } catch (e) {
    console.error(`${TAG} waiting-room check failed: ${e instanceof Error ? e.message : e}`);
    return 'failed';
  }
}

/** From the webhook: check again after WAITING_ROOM_PUSH_DELAY_MS, without holding up the response. */
export function scheduleWaitingRoomPush(
  botRunId: string,
  meeting: { id: string; title?: string | null; platform?: string | null; recording_id?: string | null },
  delayMs: number = WAITING_ROOM_PUSH_DELAY_MS
): void {
  const timer = setTimeout(() => { void notifyIfStillWaiting(botRunId, meeting); }, delayMs);
  timer.unref?.();
}

/** The type the app switches on for "Your meeting summary is ready" (app 1.7.40+; older apps ignore unknown types). */
export const SUMMARY_READY_PUSH = 'summary_ready';

/**
 * A recording's summary was stored and the recording marked completed: tell the user, with the meeting's name. The app
 * builds the notice ("Your meeting summary is ready" / "\"{meeting title}\": summary and action items are in. Tap to
 * read.") and skips it while that recording is open. No name at all (no meeting title, platform or recording title):
 * nothing is sent, because the approved text needs a name. Never throws.
 */
export async function notifySummaryReady(
  recordingId: string,
  userId: string
): Promise<'sent' | 'no_devices' | 'no_label' | 'disabled' | 'failed'> {
  try {
    if (!pushClient()) {
      await recordNotif('notif_failed', userId, SUMMARY_READY_PUSH, 'disabled');
      return 'disabled';
    }
    const { data: rec } = await supabaseAdmin.from('recordings').select('id, title').eq('id', recordingId).maybeSingle();
    const { data: meeting } = await supabaseAdmin
      .from('meetings').select('id, title, platform').eq('recording_id', recordingId).maybeSingle();
    const label = summaryLabel(meeting as { title?: string | null; platform?: string | null } | null, (rec as { title?: string | null } | null)?.title);
    if (!label) {
      await recordNotif('notif_failed', userId, SUMMARY_READY_PUSH, 'no_label');
      return 'no_label';
    }
    const reached = await sendToUser(userId, {
      type: SUMMARY_READY_PUSH,
      recording_id: recordingId,
      meeting_id: (meeting as { id?: string } | null)?.id ?? '',
      meeting_label: label,
    });
    console.log(`${TAG} summary-ready push for recording=${recordingId.slice(0, 8)} reached ${reached} device(s)`);
    return reached > 0 ? 'sent' : 'no_devices';
  } catch (e) {
    console.error(`${TAG} summary-ready push failed: ${e instanceof Error ? e.message : e}`);
    return 'failed';
  }
}

/** The name the summary notice uses: the meeting's title, else the recording's title, else the platform; '' when none. */
export function summaryLabel(meeting: { title?: string | null; platform?: string | null } | null, recordingTitle?: string | null): string {
  const t = meeting?.title?.trim() || recordingTitle?.trim();
  if (t) return t.slice(0, 120);
  return (meeting?.platform && PLATFORM_NAMES[meeting.platform]) || '';
}
