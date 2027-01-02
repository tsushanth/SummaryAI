/**
 * PUT /api/uploads/relay: passes a recording's audio on to its signed Supabase Storage upload URL.
 *
 * The app normally PUTs the audio straight to Supabase Storage (a Cloudflare-fronted host). Some mobile networks
 * let small requests through to such hosts but stall large uploads (seen: every Russian user whose first upload
 * never arrived, Dec 2026, while sign-in and this API worked). For them the app sends the same bytes here instead,
 * and this server streams them to the same signed URL. Nothing is buffered or stored here.
 *
 * The signed URL comes in the X-Storage-Upload-Url header (never the query string, which is logged). It is only
 * followed when it points at our own project's audio bucket, under the signed-in person's own folder.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { supabaseAdmin } from '../lib/supabase.js';
import https from 'node:https';
import type { ClientRequest, IncomingMessage, RequestOptions } from 'node:http';
import { authenticate } from '../middleware/auth.js';
import { config } from '../config/index.js';
import { guestByToken, GuestError } from '../services/guestSummary.js';

export const RELAY_URL_HEADER = 'x-storage-upload-url';

/** The signed upload URL to send the audio to, or null when it is not one this person may upload to. */
export function parseRelayTarget(raw: string | undefined, userId: string, supabaseUrl: string, bucket: string, recordingId?: string): URL | null {
  if (!raw || !userId) return null;
  let target: URL;
  let base: URL;
  try {
    target = new URL(raw);
    base = new URL(supabaseUrl);
  } catch {
    return null;
  }
  if (target.protocol !== 'https:' || target.host !== base.host || target.username || target.password) return null;
  const prefix = `/storage/v1/object/upload/sign/${bucket}/`;
  if (!target.pathname.startsWith(prefix)) return null;
  let objectPath: string;
  try {
    objectPath = decodeURIComponent(target.pathname.slice(prefix.length));
  } catch {
    return null;
  }
  if (!objectPath.startsWith(`${userId}/`) || objectPath.split('/').some((p) => p === '..' || p === '.' || p === '')) return null;
  // A guest may only send its one recording's audio (`<holder>/<recording id>.<ext>` or an attempt path of it).
  if (recordingId && !objectPath.slice(userId.length + 1).startsWith(`${recordingId}.`)) return null;
  if (!target.searchParams.get('token')) return null;
  return target;
}

type Send = (url: URL, options: RequestOptions, onResponse: (res: IncomingMessage) => void) => ClientRequest;
const httpsSend: Send = (url, options, onResponse) => https.request(url, options, onResponse);

function refuse(res: Response, status: number, code: string, message: string) {
  res.status(status).json({ error: { code, message } });
}

export function createUploadRelayRouter(send: Send = httpsSend): Router {
  const router = Router();
  // Guests (no account yet, guest first summary) prove ownership with X-Guest-Token + X-Guest-Recording instead.
  const who = (req: Request, res: Response, next: NextFunction) => {
    const token = req.header('x-guest-token');
    if (!token || req.header('authorization')) return authenticate(req, res, next);
    const recordingId = req.header('x-guest-recording') ?? '';
    guestByToken(token, recordingId)
      .then(async (row) => {
        const { data } = await supabaseAdmin.from('recordings').select('user_id').eq('id', row.recording_id!).single();
        if (!data?.user_id) return refuse(res, 410, 'GUEST_EXPIRED', 'This guest recording was deleted');
        res.locals.guestOwner = data.user_id;
        res.locals.guestRecording = row.recording_id;
        next();
      })
      .catch((e) => (e instanceof GuestError ? refuse(res, e.status, e.code, e.message) : refuse(res, 500, 'INTERNAL', 'Relay unavailable')));
  };
  router.put('/', who, (req: Request, res: Response) => {
    const owner = (res.locals.guestOwner as string | undefined) ?? req.user?.id ?? '';
    const target = parseRelayTarget(req.header(RELAY_URL_HEADER), owner, config.SUPABASE_URL, config.STORAGE_BUCKET_AUDIO, res.locals.guestRecording as string | undefined);
    if (!target) return refuse(res, 400, 'INVALID_UPLOAD_URL', 'Not an upload URL for this account');

    const length = Number(req.header('content-length'));
    if (!Number.isInteger(length) || length <= 0) return refuse(res, 411, 'LENGTH_REQUIRED', 'Content-Length is required');
    if (length > config.MAX_AUDIO_FILE_SIZE_MB * 1024 * 1024) return refuse(res, 413, 'FILE_TOO_LARGE', 'File is too large');

    let finished = false;
    const upstream = send(target, {
      method: 'PUT',
      headers: {
        'content-type': req.header('content-type') || 'audio/mp4',
        'content-length': String(length),
        'x-upsert': 'true',
      },
    }, (up) => {
      finished = true;
      res.status(up.statusCode ?? 502);
      const type = up.headers['content-type'];
      if (type) res.setHeader('content-type', type);
      up.pipe(res);
    });
    upstream.on('error', (err) => {
      console.warn(`[upload-relay] upstream error: ${err.message}`);
      if (!res.headersSent) refuse(res, 502, 'STORAGE_UNREACHABLE', 'Storage did not accept the upload');
      else res.destroy();
    });
    // The phone went away part way: stop the upstream request so storage never keeps a partial object.
    req.on('close', () => {
      if (!req.complete && !finished) upstream.destroy(new Error('client closed'));
    });
    req.pipe(upstream);
  });
  return router;
}

export default createUploadRelayRouter();
