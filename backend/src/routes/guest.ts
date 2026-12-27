/**
 * Guest first summary: one recording per device summarized before sign-up (services/guestSummary.ts has the rules).
 *
 *   GET  /api/guest/eligibility?device=<64 hex>        { eligible, reason? }
 *   POST /api/guest/recordings                         start (or resume) the device's guest upload; signed upload URL
 *   POST /api/guest/recordings/:id/complete-upload     X-Guest-Token; starts processing
 *   GET  /api/guest/recordings/:id                     X-Guest-Token; same shape as GET /api/recordings/:id?include=summary
 *   POST /api/guest/recordings/:id/claim               signed in + X-Guest-Token; moves the recording to the account
 *
 * No account for the first four: the guest token (32 random bytes, only its hash is stored) is the proof of ownership.
 * Every route is rate limited per IP on top of the database limits.
 */
import { Router, type Request, type Response, type NextFunction } from 'express';
import { z } from 'zod';
import { authenticate } from '../middleware/auth.js';
import { asyncHandler } from '../middleware/errorHandler.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { clientKey, createRateLimiter } from '../lib/shareToken.js';
import { completeUpload } from '../services/uploadAttempts.js';
import { triggerProcessing } from '../services/processingService.js';
import { normalizeActionItems } from '../services/summaryService.js';
import { summaryStateFor } from '../services/shortRecordingGuard.js';
import { getRecordingLimits } from '../config/recordingLimits.js';
import { autoCreateTodosFromActionItems } from '../services/actionItemTodos.js';
import { noteRecordingCompleted } from '../services/outreachActivation.js';
import {
  DEVICE_ID_RE,
  GuestError,
  claimGuestRecording,
  createGuestUpload,
  guestByToken,
  guestEligibility,
  guestHolderId,
  noteGuestOutcome,
} from '../services/guestSummary.js';

export const GUEST_TOKEN_HEADER = 'x-guest-token';

const createSchema = z.object({
  device_id: z.string().regex(DEVICE_ID_RE),
  title: z.string().min(1).max(255),
  duration_seconds: z.number().int().nonnegative(),
  file_size_bytes: z.number().int().positive(),
  content_type: z.string().max(64).optional().default('audio/mp4'),
  output_language: z.string().min(2).max(16).optional(),
  client_recording_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
});

function sendGuestError(res: Response, e: unknown): boolean {
  if (!(e instanceof GuestError)) return false;
  res.status(e.status).json({ error: { code: e.code, message: e.message } });
  return true;
}

const guarded = (fn: (req: Request, res: Response) => Promise<void>) =>
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    try { await fn(req, res); } catch (e) { if (!sendGuestError(res, e)) next(e); }
  });

export function createGuestRouter(): Router {
  const router = Router();
  // Per-IP request cap on top of the per-device / per-IP / daily limits kept in the database.
  const readLimiter = createRateLimiter({ windowMs: 60_000, max: 60 });
  const writeLimiter = createRateLimiter({ windowMs: 3600_000, max: 20 });

  router.get('/eligibility', readLimiter, guarded(async (req, res) => {
    const device = String(req.query.device ?? '');
    if (!DEVICE_ID_RE.test(device)) { res.status(400).json({ error: { code: 'INVALID_DEVICE', message: 'Invalid device' } }); return; }
    const out = await guestEligibility(device);
    res.status(200).json({ ...out, min_seconds: getRecordingLimits().minSummarySeconds });
  }));

  router.post('/recordings', writeLimiter, guarded(async (req, res) => {
    const body = createSchema.parse(req.body);
    const result = await createGuestUpload({
      deviceId: body.device_id,
      ip: clientKey(req),
      token: req.header(GUEST_TOKEN_HEADER) ?? null,
      title: body.title,
      durationSeconds: body.duration_seconds,
      fileSizeBytes: body.file_size_bytes,
      contentType: body.content_type,
      outputLanguage: body.output_language ?? null,
      clientRecordingId: body.client_recording_id ?? null,
    });
    const { data: upload, error } = await supabaseAdmin.storage.from(config.STORAGE_BUCKET_AUDIO).createSignedUploadUrl(result.filePath, { upsert: true });
    if (error || !upload) throw new GuestError(500, 'GUEST_CREATE_FAILED', 'Failed to create upload URL');
    res.status(result.created ? 201 : 200).json({
      guest_token: result.token,
      guest_expires_at: result.expiresAt,
      recording: result.recording,
      upload: {
        url: upload.signedUrl,
        method: 'PUT',
        headers: { 'Content-Type': body.content_type, 'x-upsert': 'true' },
        expires_at: new Date(Date.now() + config.UPLOAD_URL_EXPIRY_SECONDS * 1000).toISOString(),
      },
    });
  }));

  router.post('/recordings/:id/complete-upload', writeLimiter, guarded(async (req, res) => {
    const row = await guestByToken(req.header(GUEST_TOKEN_HEADER), req.params.id);
    const { data: rec } = await supabaseAdmin.from('recordings').select('*').eq('id', row.recording_id!).single();
    if (!rec) throw new GuestError(410, 'GUEST_EXPIRED', 'This guest recording was deleted');
    const body = z.object({ file_size_bytes: z.number().int().positive().optional() }).parse(req.body ?? {});
    const { recording, toProcess } = await completeUpload(rec, body.file_size_bytes);
    const holder = await guestHolderId();
    for (const id of toProcess) await triggerProcessing(id, holder);
    res.status(200).json({ recording, guest_expires_at: row.expires_at });
  }));

  router.get('/recordings/:id', readLimiter, guarded(async (req, res) => {
    const row = await guestByToken(req.header(GUEST_TOKEN_HEADER), req.params.id);
    const { data: recording } = await supabaseAdmin.from('recordings').select('*').eq('id', row.recording_id!).single();
    if (!recording) throw new GuestError(410, 'GUEST_EXPIRED', 'This guest recording was deleted');
    const response: Record<string, unknown> = { recording, guest_expires_at: row.expires_at };
    let hasSummary = false;
    if (recording.status === 'completed') {
      const { data: summary } = await supabaseAdmin.from('summaries').select('*').eq('recording_id', recording.id).maybeSingle();
      if (summary) {
        response.summary = { ...summary, action_items: normalizeActionItems(summary.action_items) };
        hasSummary = true;
      }
    }
    Object.assign(response, summaryStateFor(recording, hasSummary, getRecordingLimits()));
    void noteGuestOutcome(row, recording, hasSummary);
    res.status(200).json(response);
  }));

  router.post('/recordings/:id/claim', authenticate, writeLimiter, guarded(async (req, res) => {
    const userId = req.user!.id;
    const recording = await claimGuestRecording(req.header(GUEST_TOKEN_HEADER), req.params.id, userId);
    // The per-account steps processing skipped while the holder owned it: to-dos from action items, activation.
    if (recording.status === 'completed') {
      void autoCreateTodosFromActionItems(recording.id, userId);
      noteRecordingCompleted(userId);
    }
    res.status(200).json({ recording });
  }));

  return router;
}

export default createGuestRouter();
