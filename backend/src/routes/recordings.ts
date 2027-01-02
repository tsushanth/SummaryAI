/**
 * Recordings API routes
 */

import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { v4 as uuidv4 } from 'uuid';

import { authenticate, optionalAuth } from '../middleware/auth.js';
import { asyncHandler, Errors } from '../middleware/errorHandler.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { triggerProcessing } from '../services/processingService.js';
import {
  attemptPath,
  completeUpload,
  findRowToReuse,
  removeLeftoverAttempts,
  reopenForAttempt,
  type NewUpload,
  type UploadRow,
} from '../services/uploadAttempts.js';
import { isMissingColumn } from '../services/meetingLanguage.js';
import { botRunsOfRecording, deleteLiveText, closeRunsOfDeletedRecording, queueMediaDeletion, startMediaDeletion } from '../services/recallMediaDeletion.js';
import { SUMMARY_TEMPLATE_IDS } from '../services/summaryTemplates.js';
import { normalizeActionItems } from '../services/summaryService.js';
import { computeMeetingAnalytics } from '../services/meetingAnalytics.js';
import { summaryStateFor, TOO_SHORT_CODE, NO_SPEECH_CODE } from '../services/shortRecordingGuard.js';
import { getRecordingLimits } from '../config/recordingLimits.js';
import questionsRouter from './questions.js';
import { normalizeTags, createRateLimiter } from '../lib/shareToken.js';
import {
  FREE_TIER_RECORDING_LIMIT,
  CREATE_RECORDING_WINDOW_MS,
  CREATE_RECORDING_MAX_PER_WINDOW,
  isBlockedByLegacyRecordingLimit,
} from '../services/freeTier.js';

import type {
  CreateRecordingRequest,
  CreateRecordingResponse,
  CompleteUploadRequest,
  CompleteUploadResponse,
  ListRecordingsQuery,
  ListRecordingsResponse,
  GetRecordingResponse,
  ErrorResponse,
} from '../types/api.js';

const router = Router();

// Mount Q&A routes as nested router (requires auth)
router.use('/:id/questions', authenticate, questionsRouter);

// ============================================================================
// Validation Schemas
// ============================================================================

const RECORDING_TYPES = ['general', 'meeting', 'lecture', 'interview', 'voice_memo', 'imported'] as const;

const createRecordingSchema = z.object({
  title: z.string().min(1).max(255),
  duration_seconds: z.number().int().nonnegative().max(config.MAX_RECORDING_DURATION_SECONDS).optional(),
  file_size_bytes: z.number().int().positive().max(config.MAX_AUDIO_FILE_SIZE_MB * 1024 * 1024),
  content_type: z.string().optional().default('audio/mp4'),
  recording_type: z.enum(RECORDING_TYPES).optional().default('general'),
  output_language: z.string().min(2).max(16).optional(),
  summary_template: z.enum(SUMMARY_TEMPLATE_IDS).optional(),
  // The app's own id for the recording, the same on every attempt to upload it.
  client_recording_id: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/).optional(),
});

const completeUploadSchema = z.object({
  file_size_bytes: z.number().int().positive().optional(),
  checksum: z.string().optional(),
});

const listQuerySchema = z.object({
  page: z.coerce.number().int().positive().optional().default(1),
  per_page: z.coerce.number().int().positive().max(50).optional().default(20),
  status: z.enum(['pending', 'uploading', 'uploaded', 'transcribing', 'transcribed', 'summarizing', 'completed', 'failed']).optional(),
  sort: z.enum(['created_at', 'updated_at', 'title', 'duration_seconds']).optional().default('created_at'),
  order: z.enum(['asc', 'desc']).optional().default('desc'),
  // Organization filters. folder_id=none returns unfiled recordings.
  folder_id: z.union([z.literal('none'), z.string().uuid()]).optional(),
  tag: z.string().trim().min(1).max(40).optional(),
  recording_type: z.enum(RECORDING_TYPES).optional(),
  favorite: z.enum(['true', 'false']).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

function applyOrganizationFilters(q: any, query: { folder_id?: string; tag?: string; recording_type?: string; favorite?: string; from?: string; to?: string }) {
  if (query.folder_id === 'none') q = q.is('folder_id', null);
  else if (query.folder_id) q = q.eq('folder_id', query.folder_id);
  if (query.tag) q = q.contains('tags', [query.tag]);
  if (query.recording_type) q = q.eq('recording_type', query.recording_type);
  if (query.favorite) q = q.eq('is_favorite', query.favorite === 'true');
  if (query.from) q = q.gte('created_at', query.from);
  if (query.to) q = q.lte('created_at', query.to);
  return q;
}

// ============================================================================
// POST /api/recordings
// Create a new recording and get upload URL
// ============================================================================

// Per-user cap on recording creation (abuse backstop now that there is no free-tier recording count).
const createRecordingLimiter = createRateLimiter({
  windowMs: CREATE_RECORDING_WINDOW_MS,
  max: CREATE_RECORDING_MAX_PER_WINDOW,
  keyFn: (req) => `u:${req.user?.id ?? 'anon'}`,
});

router.post(
  '/',
  authenticate,
  createRecordingLimiter,
  asyncHandler(async (req: Request, res: Response<CreateRecordingResponse | ErrorResponse>) => {
    const userId = req.user!.id;

    // Validate request body
    const body = createRecordingSchema.parse(req.body) as CreateRecordingRequest;

    // Legacy free-tier recording limit. OFF by default (FREE_TIER_LEGACY_LIMITS=false): everyone can record.
    if (await isBlockedByLegacyRecordingLimit(userId, req.headers['x-subscription-active'] === 'true')) {
      res.status(403).json({
        error: {
          code: 'SUBSCRIPTION_REQUIRED',
          message: `Free tier is limited to ${FREE_TIER_RECORDING_LIMIT} recordings. Upgrade to Pro for unlimited recordings.`,
        },
      });
      return;
    }

    const isPdf = body.content_type === 'application/pdf';
    const fileExtension = isPdf ? 'pdf' : 'm4a';
    const upload: NewUpload = {
      title: body.title,
      fileSizeBytes: body.file_size_bytes,
      durationSeconds: body.duration_seconds || null,
      contentType: body.content_type || 'audio/mp4',
      recordingType: body.recording_type || (isPdf ? 'imported' : 'general'),
      outputLanguage: body.output_language || null,
      summaryTemplate: body.summary_template || null,
      clientRecordingId: body.client_recording_id || null,
    };

    const respond = async (status: number, recording: UploadRow, filePath: string, alreadyUploaded: boolean, created: boolean) => {
      // Generate signed upload URL
      const { data: uploadData, error: uploadError } = await supabaseAdmin.storage
        .from(config.STORAGE_BUCKET_AUDIO)
        .createSignedUploadUrl(filePath);

      if (uploadError || !uploadData) {
        // Rollback: delete the recording, if this request made it
        if (created) await supabaseAdmin.from('recordings').delete().eq('id', recording.id);
        console.error('Failed to create upload URL:', uploadError);
        throw Errors.internal('Failed to create upload URL');
      }

      // Calculate expiry time
      const expiresAt = new Date(Date.now() + config.UPLOAD_URL_EXPIRY_SECONDS * 1000);

      res.status(status).json({
        recording,
        upload: {
          url: uploadData.signedUrl,
          method: 'PUT',
          headers: {
            'Content-Type': upload.contentType,
            'x-upsert': 'true',
          },
          expires_at: expiresAt.toISOString(),
        },
        already_uploaded: alreadyUploaded,
      });
    };

    // Another attempt at a recording that already has a row keeps that row, with an upload path of its own.
    const reuse = async (earlier: UploadRow) => {
      const { row, alreadyUploaded } = await reopenForAttempt(earlier, upload);
      await respond(200, row, attemptPath(row, fileExtension), alreadyUploaded, false);
    };
    const earlier = await findRowToReuse(userId, upload);
    if (earlier) {
      await reuse(earlier);
      return;
    }

    // Create recording in database
    const recordingId = uuidv4();
    const filePath = `${userId}/${recordingId}.${fileExtension}`;
    const newRow = {
      id: recordingId,
      user_id: userId,
      title: upload.title,
      duration_seconds: upload.durationSeconds,
      file_size_bytes: upload.fileSizeBytes,
      file_path: filePath,
      status: 'uploading',
      error_message: null,
      error_code: null,
      speaker_count: null,
      word_count: null,
      language: null,
      tags: [],
      is_favorite: false,
      processed_at: null,
      recording_type: upload.recordingType,
      content_type: upload.contentType,
      output_language: upload.outputLanguage,
      // Only sent when chosen, so inserts keep working before migration 016 is applied.
      ...(body.summary_template ? { summary_template: body.summary_template } : {}),
    };
    const insert = (row: Record<string, unknown>) => supabaseAdmin.from('recordings').insert(row).select().single();
    let { data: recording, error: insertError } = await insert(
      upload.clientRecordingId ? { ...newRow, client_recording_id: upload.clientRecordingId } : newRow
    );
    if (upload.clientRecordingId && isMissingColumn(insertError, 'client_recording_id')) {
      ({ data: recording, error: insertError } = await insert(newRow)); // migration 043 not applied yet
    }
    if (upload.clientRecordingId && insertError?.code === '23505') {
      // Two attempts at the same moment: the other one made the row.
      const winner = await findRowToReuse(userId, upload);
      if (winner) {
        await reuse(winner);
        return;
      }
    }

    if (insertError || !recording) {
      console.error('Failed to create recording:', insertError);
      throw Errors.internal('Failed to create recording');
    }

    await respond(201, recording as UploadRow, filePath, false, true);
  })
);

// ============================================================================
// POST /api/recordings/:id/complete-upload
// Signal upload completion and trigger processing
// ============================================================================

router.post(
  '/:id/complete-upload',
  authenticate,
  asyncHandler(async (req: Request, res: Response<CompleteUploadResponse | ErrorResponse>) => {
    const userId = req.user!.id;
    const recordingId = req.params.id;

    // Validate request body (optional fields)
    const body = completeUploadSchema.parse(req.body || {}) as CompleteUploadRequest;

    // Fetch recording and verify ownership
    const { data: recording, error: fetchError } = await supabaseAdmin
      .from('recordings')
      .select('*')
      .eq('id', recordingId)
      .eq('user_id', userId)
      .single();

    if (fetchError || !recording) {
      throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');
    }

    // Repeating this call is fine: the app may not have seen the first answer.
    const { recording: completed, toProcess } = await completeUpload(recording as UploadRow, body.file_size_bytes);

    // Trigger async processing
    let jobId = completed.id;
    for (const id of toProcess) {
      const job = await triggerProcessing(id, userId);
      if (id === completed.id) jobId = job.id;
    }

    res.status(200).json({
      recording: completed,
      job: {
        id: jobId,
        status: 'queued',
        estimated_duration_seconds: Math.ceil((completed.duration_seconds || 60) * 0.1), // Rough estimate
      },
    });
  })
);

// ============================================================================
// GET /api/recordings
// List recordings for current user with pagination
// Allows guest access (returns empty list for unauthenticated users)
// ============================================================================

router.get(
  '/',
  optionalAuth,
  asyncHandler(async (req: Request, res: Response<ListRecordingsResponse | ErrorResponse>) => {
    // Return empty list for guest users (not authenticated)
    if (!req.user) {
      res.status(200).json({
        recordings: [],
        meta: {
          page: 1,
          per_page: 20,
          total_count: 0,
          total_pages: 0,
        },
      });
      return;
    }

    const userId = req.user.id;

    // Parse and validate query parameters
    const query = listQuerySchema.parse(req.query) as Required<ListRecordingsQuery>;

    // Build query
    let dbQuery = supabaseAdmin
      .from('recordings')
      .select('*', { count: 'exact' })
      .eq('user_id', userId)
      .order(query.sort, { ascending: query.order === 'asc' })
      .range((query.page - 1) * query.per_page, query.page * query.per_page - 1);

    // Filter by status if provided
    if (query.status) {
      dbQuery = dbQuery.eq('status', query.status);
    }
    dbQuery = applyOrganizationFilters(dbQuery, query as any);

    let { data: recordings, error, count } = await dbQuery;

    // PGRST103: page offset is past the last row (e.g. page 2 when the user has
    // <= per_page rows). That is an empty page, not a server error.
    if (error?.code === 'PGRST103') {
      let countQuery = supabaseAdmin
        .from('recordings')
        .select('id', { count: 'exact', head: true })
        .eq('user_id', userId);
      if (query.status) {
        countQuery = countQuery.eq('status', query.status);
      }
      countQuery = applyOrganizationFilters(countQuery, query as any);
      const countResult = await countQuery;
      if (countResult.error) {
        console.error('Failed to count recordings:', countResult.error);
        throw Errors.internal('Failed to fetch recordings');
      }
      recordings = [];
      count = countResult.count;
      error = null;
    }

    if (error) {
      console.error('Failed to fetch recordings:', error);
      throw Errors.internal('Failed to fetch recordings');
    }

    const totalCount = count || 0;
    const totalPages = Math.ceil(totalCount / query.per_page);

    res.status(200).json({
      recordings: recordings || [],
      meta: {
        page: query.page,
        per_page: query.per_page,
        total_count: totalCount,
        total_pages: totalPages,
      },
    });
  })
);

// ============================================================================
// GET /api/recordings/:id
// Get recording details with optional transcript and summary
// ============================================================================

router.get(
  '/:id',
  authenticate,
  asyncHandler(async (req: Request, res: Response<GetRecordingResponse | ErrorResponse>) => {
    const userId = req.user!.id;
    const recordingId = req.params.id;

    // Parse include parameter
    const includeParam = req.query.include as string | undefined;
    const includes = includeParam?.split(',').map((s) => s.trim()) || [];
    const includeTranscript = includes.includes('transcript');
    const includeSummary = includes.includes('summary');

    // Fetch recording
    const { data: recording, error: recordingError } = await supabaseAdmin
      .from('recordings')
      .select('*')
      .eq('id', recordingId)
      .eq('user_id', userId)
      .single();

    if (recordingError || !recording) {
      throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');
    }

    const response: GetRecordingResponse = { recording };
    let hasSummary = false;

    // Fetch transcript if requested and available
    if (includeTranscript && ['transcribed', 'summarizing', 'completed'].includes(recording.status)) {
      const { data: transcript } = await supabaseAdmin
        .from('transcripts')
        .select('*')
        .eq('recording_id', recordingId)
        .single();

      if (transcript) {
        response.transcript = transcript;
      }
    }

    // Fetch summary if requested and available
    if (includeSummary && recording.status === 'completed') {
      const { data: summary } = await supabaseAdmin
        .from('summaries')
        .select('*')
        .eq('recording_id', recordingId)
        .single();

      if (summary) {
        // Older rows stored action items with only `task`; clients read `title` or `task`.
        response.summary = { ...summary, action_items: normalizeActionItems(summary.action_items) };
        hasSummary = true;
      }
    } else if (
      recording.status === 'completed' &&
      (recording.error_code === TOO_SHORT_CODE || recording.error_code === NO_SPEECH_CODE)
    ) {
      // A short clip has no summary row unless the user regenerated one; only then is it 'ready'.
      const { data: existing } = await supabaseAdmin
        .from('summaries')
        .select('id')
        .eq('recording_id', recordingId)
        .maybeSingle();
      hasSummary = !!existing;
    }

    // Additive fields (old clients ignore unknown keys): why there is, or is not, a summary.
    Object.assign(response, summaryStateFor(recording, hasSummary, getRecordingLimits()));

    // Generate signed audio URL if recording is processed AND has an audio file
    // (recordings stitched from live_transcripts have no file_path; createSignedUrl
    // would throw TypeError on .replace() against null).
    if (
      recording.file_path &&
      ['uploaded', 'transcribing', 'transcribed', 'summarizing', 'completed'].includes(recording.status)
    ) {
      const { data: signedUrlData } = await supabaseAdmin.storage
        .from(config.STORAGE_BUCKET_AUDIO)
        .createSignedUrl(recording.file_path, 3600); // 1 hour expiry

      if (signedUrlData) {
        response.audio_url = signedUrlData.signedUrl;
        response.audio_url_expires_at = new Date(Date.now() + 3600 * 1000).toISOString();
      }
    }

    res.status(200).json(response);
  })
);

// ============================================================================
// PATCH /api/recordings/:id
// Update recording metadata
// ============================================================================

const updateRecordingSchema = z.object({
  title: z.string().min(1).max(255).optional(),
  tags: z.array(z.string().max(100)).max(50).optional(),
  is_favorite: z.boolean().optional(),
  folder_id: z.string().uuid().nullable().optional(),
});

router.patch(
  '/:id',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const recordingId = req.params.id;

    // Validate request body
    const body = updateRecordingSchema.parse(req.body);

    // Check if there's anything to update
    if (Object.keys(body).length === 0) {
      throw Errors.badRequest('No fields to update');
    }

    // Verify ownership first
    const { data: existing } = await supabaseAdmin
      .from('recordings')
      .select('id')
      .eq('id', recordingId)
      .eq('user_id', userId)
      .single();

    if (!existing) {
      throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');
    }

    // A folder can only be a folder the caller owns
    if (body.folder_id) {
      const { data: folder } = await supabaseAdmin
        .from('folders')
        .select('id')
        .eq('id', body.folder_id)
        .eq('user_id', userId)
        .maybeSingle();
      if (!folder) {
        throw Errors.notFound('Folder');
      }
    }
    if (body.tags) {
      body.tags = normalizeTags(body.tags);
    }

    // Update recording
    const { data: recording, error } = await supabaseAdmin
      .from('recordings')
      .update({
        ...body,
        updated_at: new Date().toISOString(),
      })
      .eq('id', recordingId)
      .eq('user_id', userId)
      .select()
      .single();

    if (error || !recording) {
      console.error('Failed to update recording:', error);
      throw Errors.internal('Failed to update recording');
    }

    res.status(200).json({ recording });
  })
);

// ============================================================================
// PATCH /api/recordings/:id/speakers
// Update speaker names for a recording's transcript
// ============================================================================

const updateSpeakersSchema = z.object({
  speaker_names: z.record(z.string(), z.string().min(1).max(100)),
});

router.patch(
  '/:id/speakers',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const recordingId = req.params.id;

    // Validate request body
    const body = updateSpeakersSchema.parse(req.body);

    // Verify recording ownership
    const { data: recording } = await supabaseAdmin
      .from('recordings')
      .select('id')
      .eq('id', recordingId)
      .eq('user_id', userId)
      .single();

    if (!recording) {
      throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');
    }

    // Check if transcript exists
    const { data: existingTranscript } = await supabaseAdmin
      .from('transcripts')
      .select('id')
      .eq('recording_id', recordingId)
      .single();

    if (!existingTranscript) {
      throw Errors.notFound('Transcript', 'TRANSCRIPT_NOT_FOUND');
    }

    // Update speaker_names in transcript
    const { data: transcript, error } = await supabaseAdmin
      .from('transcripts')
      .update({
        speaker_names: body.speaker_names,
      })
      .eq('recording_id', recordingId)
      .select()
      .single();

    if (error || !transcript) {
      console.error('Failed to update speaker names:', error);
      throw Errors.internal('Failed to update speaker names', 'SPEAKER_NAMES_UPDATE_FAILED');
    }

    res.status(200).json({ transcript });
  })
);

// GET /api/recordings/:id/analytics
// Talk time, word counts, questions and longest monologue per speaker
router.get(
  '/:id/analytics',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const recordingId = req.params.id;

    const { data: recording } = await supabaseAdmin
      .from('recordings')
      .select('id')
      .eq('id', recordingId)
      .eq('user_id', userId)
      .single();
    if (!recording) throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');

    const { data: transcript } = await supabaseAdmin
      .from('transcripts')
      .select('segments, speaker_names')
      .eq('recording_id', recordingId)
      .maybeSingle();
    if (!transcript) throw Errors.notFound('Transcript', 'TRANSCRIPT_NOT_FOUND');

    res.json({ analytics: computeMeetingAnalytics(transcript.segments, transcript.speaker_names) });
  })
);

// ============================================================================
// POST /api/recordings/:id/reprocess
// Re-run transcription and summarization for a recording
// ============================================================================

router.post(
  '/:id/reprocess',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const recordingId = req.params.id;

    const { data: recording } = await supabaseAdmin
      .from('recordings')
      .select('id, status, file_path')
      .eq('id', recordingId)
      .eq('user_id', userId)
      .single();

    if (!recording) {
      throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');
    }

    // Delete old transcript and summary so processing creates fresh ones
    await supabaseAdmin.from('transcripts').delete().eq('recording_id', recordingId);
    await supabaseAdmin.from('summaries').delete().eq('recording_id', recordingId);

    // Reset status and trigger processing
    await supabaseAdmin
      .from('recordings')
      .update({ status: 'uploaded', error_message: null, error_code: null, updated_at: new Date().toISOString() })
      .eq('id', recordingId);

    const job = await triggerProcessing(recordingId, userId);

    res.json({ success: true, data: { jobId: job.id, message: 'Reprocessing started' } });
  })
);

// ============================================================================
// POST /api/recordings/:id/reprocess-internal
// Internal: re-run processing (requires cron secret)
// ============================================================================

router.post(
  '/:id/reprocess-internal',
  asyncHandler(async (req: Request, res: Response) => {
    const cronSecret = req.headers['x-cron-secret'] as string;
    if (!process.env.CRON_SECRET_TOKEN || cronSecret !== process.env.CRON_SECRET_TOKEN) {
      res.status(401).json({ error: { code: 'UNAUTHORIZED', message: 'Invalid cron secret' } });
      return;
    }

    const recordingId = req.params.id;

    const { data: recording } = await supabaseAdmin
      .from('recordings')
      .select('id, user_id, file_path')
      .eq('id', recordingId)
      .single();

    if (!recording) {
      throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');
    }

    await supabaseAdmin.from('transcripts').delete().eq('recording_id', recordingId);
    await supabaseAdmin.from('summaries').delete().eq('recording_id', recordingId);
    await supabaseAdmin
      .from('recordings')
      .update({ status: 'uploaded', error_message: null, error_code: null, updated_at: new Date().toISOString() })
      .eq('id', recordingId);

    const job = await triggerProcessing(recordingId, recording.user_id);

    res.json({ success: true, data: { jobId: job.id, message: 'Reprocessing started' } });
  })
);

// ============================================================================
// DELETE /api/recordings/:id
// Delete recording and associated data
// ============================================================================

router.delete(
  '/:id',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const recordingId = req.params.id;

    // Fetch recording to get file path
    const { data: recording } = await supabaseAdmin
      .from('recordings')
      .select('id, user_id, file_path, meeting_id, created_at')
      .eq('id', recordingId)
      .eq('user_id', userId)
      .single();

    if (!recording) {
      throw Errors.notFound('Recording', 'RECORDING_NOT_FOUND');
    }

    // A meeting recording also exists at Recall.ai. Queued before anything of ours goes, so that copy is never forgotten.
    const botRuns = await botRunsOfRecording(userId, recording);
    await queueMediaDeletion(botRuns, 'recording_deleted');
    await closeRunsOfDeletedRecording(botRuns);
    // After the runs are closed, so that nothing new is written behind it.
    await deleteLiveText(userId, recording, botRuns);
    await removeLeftoverAttempts(recording as UploadRow);

    // Delete from storage (a meeting whose bot has not finished has no file yet)
    if (recording.file_path) {
      const { error: storageError } = await supabaseAdmin.storage
        .from(config.STORAGE_BUCKET_AUDIO)
        .remove([recording.file_path]);

      if (storageError) {
        console.warn('Failed to delete audio file:', storageError);
        // Continue with database deletion even if storage fails
      }
    }

    // Delete from database (cascades to transcripts, summaries, qa_history)
    const { error: deleteError } = await supabaseAdmin
      .from('recordings')
      .delete()
      .eq('id', recordingId)
      .eq('user_id', userId);

    if (deleteError) {
      console.error('Failed to delete recording:', deleteError);
      throw Errors.internal('Failed to delete recording', 'RECORDING_DELETE_FAILED');
    }

    startMediaDeletion(botRuns);
    res.status(204).send();
  })
);

export default router;
