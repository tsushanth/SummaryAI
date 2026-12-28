/**
 * Processing service
 * Handles async processing of recordings (transcription + summarization)
 */

import { autoCreateTodosFromActionItems } from './actionItemTodos.js';
import { notifySummaryReady } from './pushNotifications.js';
import { sendAttendeeRecapIfEnabled } from './attendeeRecapAdapters.js';
import { noteRecordingCompleted } from './outreachActivation.js';
import { isTestAccount } from './testTraffic.js';
import { isGuestHolder } from './guestSummary.js';
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { downloadStoredRecording } from '../lib/recordingFile.js';
import { v4 as uuidv4 } from 'uuid';
import Anthropic from '@anthropic-ai/sdk';
import { dispatchRecordingCompleted } from './integrationsService.js';
import { storeMeasuredDuration } from './recordingDuration.js';
import { instrumentAnthropic, withFeature } from '../lib/llm.js';
import { normalizeActionItems, summaryWithStoredSpeakers, type ParsedSummary } from './summaryService.js';
import { generateSummary, type CompleteFn } from './summaryGeneration.js';
import { resolveSummaryTemplate } from './summaryTemplates.js';
import { noteRecordingResult } from '../lib/personalFailures.js';
import { reportRecordingFailure } from '../lib/recordingFailure.js';
import { reportAlert } from '../lib/alerts.js';
import { getRecordingLimits } from '../config/recordingLimits.js';
import { evaluateSummaryEligibility, countSpeechUnits, isBarelyHeard } from './shortRecordingGuard.js';
import { getUserDefaultLanguage, languageHintForRecording } from './meetingLanguage.js';
import { deepgramLanguageParam } from '../lib/transcriptionLanguage.js';
import { languageNameForCode, summaryLanguageCode } from '../lib/outputLanguage.js';
import { speakersForSummary } from '../lib/speakers.js';
import { transcribeAudio, flushShadowRuns, isSttConfigured, getSttMode, type NormalizedTranscript, type SttResult, type TranscriptSegment } from './stt/index.js';

export interface ProcessingJob {
  id: string;
  recording_id: string;
  user_id: string;
  status: 'queued' | 'processing' | 'completed' | 'failed';
  created_at: Date;
}

/** The shape every STT provider returns (see ./stt/types.ts). */
type TranscriptionResult = NormalizedTranscript;

// Recordings whose processing job is running inside THIS Node process right now.
// The orphan-recovery pass uses it to avoid touching a job that is merely slow.
const activeProcessing = new Set<string>();

export function getActiveProcessingIds(): ReadonlySet<string> {
  return activeProcessing;
}

/**
 * Trigger async processing for a recording
 */
export async function triggerProcessing(
  recordingId: string,
  userId: string
): Promise<ProcessingJob> {
  const jobId = uuidv4();

  console.log(`[Processing] Triggering job ${jobId} for recording ${recordingId}`);

  // Run processing in the background without blocking the response
  activeProcessing.add(recordingId);
  processRecordingAsync(recordingId, userId, jobId)
    .catch((err) => {
      console.error(`[Processing] Job ${jobId} failed:`, err);
    })
    .finally(() => {
      activeProcessing.delete(recordingId);
    });

  return {
    id: jobId,
    recording_id: recordingId,
    user_id: userId,
    status: 'queued',
    created_at: new Date(),
  };
}

/**
 * Auto-detect can pick the wrong language for a long recording and return (almost) no words. If the person saved a
 * transcription language and it is not the one detected, ask once more in that language and keep whichever heard more.
 * Costs a second provider call only for such recordings. Never throws: the first result stands.
 */
async function retryInSavedLanguage(
  first: SttResult,
  recording: { user_id?: string | null; duration_seconds?: number | null },
  userId: string,
  transcribe: (hint: string) => Promise<SttResult>
): Promise<SttResult> {
  const heard = (r: SttResult) => Math.max(r.transcript.wordCount, countSpeechUnits(r.transcript.fullText));
  if (!isBarelyHeard(first.transcript.durationSeconds ?? recording.duration_seconds, heard(first))) return first;
  const saved = deepgramLanguageParam(await getUserDefaultLanguage(recording.user_id ?? userId));
  if (!saved || (heard(first) > 0 && saved === first.transcript.detectedLanguage)) return first;
  try {
    const second = await transcribe(saved);
    console.log(`[Processing] almost no words with auto-detect; saved language ${saved} gave ${second.transcript.wordCount} words`);
    return heard(second) > heard(first) ? second : first;
  } catch (e) {
    console.warn('[Processing] retry in the saved language failed:', e instanceof Error ? e.name : 'unknown');
    return first;
  }
}

/**
 * Process recording: transcribe and summarize
 */
async function processRecordingAsync(
  recordingId: string,
  userId: string,
  jobId: string
): Promise<void> {
  console.log(`[Processing] Starting job ${jobId}`);

  let removeFile: (() => Promise<void>) | undefined;
  // Non-content metadata for the failure reporter, filled in as the job progresses.
  let reportMeta: { source?: string | null; durationSeconds?: number | null; stage?: string | null } = {};

  try {
    // Get recording details
    const { data: recording, error: recordingError } = await supabaseAdmin
      .from('recordings')
      .select('*')
      .eq('id', recordingId)
      .single();

    if (recordingError || !recording) {
      throw new Error('Recording not found');
    }

    reportMeta = { source: recording.source, durationSeconds: recording.duration_seconds };

    // Check if this is a PDF (imported document)
    const isPdf = recording.content_type === 'application/pdf' || recording.file_path?.endsWith('.pdf');

    // Step 1: Update status to transcribing
    reportMeta.stage = 'transcribing';
    await updateStatus(recordingId, 'transcribing');
    console.log(`[Processing] ${jobId}: Status -> transcribing (isPdf: ${isPdf})`);

    // Step 2: Download file from storage, to a temporary file
    const file = await downloadStoredRecording(config.STORAGE_BUCKET_AUDIO, recording.file_path);
    const fileData = file.blob;
    removeFile = file.remove;

    console.log(`[Processing] ${jobId}: Downloaded file (${fileData.size} bytes)`);

    // Step 3: Process based on file type
    let transcript: TranscriptionResult;
    let sttProvider = 'mock';
    let sttModel = 'mock';
    // Length measured by the real provider (never the mock's made-up one, never a document's).
    let measuredSeconds: number | null = null;

    if (isPdf) {
      // Extract text from PDF
      transcript = await extractTextFromPdf(fileData);
      // Legacy label, kept as-is so this refactor changes no stored values (nothing reads it).
      if (config.DEEPGRAM_API_KEY) { sttProvider = 'deepgram'; sttModel = 'nova-2'; }
      console.log(`[Processing] ${jobId}: PDF text extraction complete (${transcript.wordCount} words)`);
    } else if (isSttConfigured()) {
      // STT_PROVIDER=deepgram (default) | soniox | readaloud | shadow, see ./stt/index.ts.
      // Language the user chose for the meeting this recording came from (none for uploads and for 'auto').
      const languageHint = await languageHintForRecording(recording);
      // userId: the recording owner (shadow comparison is opt-in per user). durationHintSeconds: lets a candidate with a length limit decline.
      const knownSeconds = Number(recording.duration_seconds);
      const transcribe = (hint: string | null) => transcribeAudio(fileData, recording.file_path, {
        recordingId,
        userId: recording.user_id ?? userId,
        ...(Number.isFinite(knownSeconds) && knownSeconds > 0 ? { durationHintSeconds: knownSeconds } : {}),
        ...(hint ? { languageHints: [hint] } : {}),
      });
      let stt = await transcribe(languageHint);
      if (!languageHint) stt = await retryInSavedLanguage(stt, recording, userId, transcribe);
      transcript = stt.transcript;
      sttProvider = stt.provider;
      sttModel = stt.model;
      measuredSeconds = transcript.durationSeconds ?? null;
    } else {
      const soniox = getSttMode() === 'soniox';
      console.warn(`[Processing] ${jobId}: No ${soniox ? 'speech-to-text' : 'Deepgram'} API key, using mock transcription`);
      // A real user's recording would get a FAKE transcript and a 'completed' status.
      if (process.env.NODE_ENV === 'production') reportAlert('provider_unavailable', soniox ? 'STT_KEY_MISSING' : 'DEEPGRAM_KEY_MISSING', { provider: soniox ? 'soniox' : 'deepgram' });
      transcript = createMockTranscript(recording.duration_seconds || 60);
    }

    console.log(`[Processing] ${jobId}: Transcription complete (${transcript.wordCount} words, ${transcript.speakerCount} speakers, language: ${transcript.detectedLanguage})`);

    // Step 4: Store transcript in database
    const { error: transcriptError } = await supabaseAdmin
      .from('transcripts')
      .insert({
        id: uuidv4(),
        recording_id: recordingId,
        full_text: transcript.fullText,
        segments: transcript.segments,
        word_count: transcript.wordCount,
        speaker_count: transcript.speakerCount,
        language: transcript.detectedLanguage,
        transcription_provider: sttProvider,
        transcription_model: sttModel,
      });

    if (transcriptError) {
      throw new Error(`Failed to store transcript: ${transcriptError.message}`);
    }

    // The page shows recordings.duration_seconds as the length; clients that sent none (the web app) left it NULL.
    // Fill it from the provider's measurement; never overwrites a client-reported value.
    await storeMeasuredDuration(recordingId, measuredSeconds, recording.duration_seconds);

    // Step 5: Update status to transcribed
    await updateStatus(recordingId, 'transcribed');
    console.log(`[Processing] ${jobId}: Status -> transcribed`);

    // Too short / no speech: keep the transcript, skip the LLM (cost, and it only writes filler) and write no summary row.
    // The recording still ends 'completed' so every client stops polling; error_code tells them why there is no summary.
    const eligibility = evaluateSummaryEligibility(
      {
        // The provider's measured length beats the client-reported one; either may be missing.
        durationSeconds: transcript.durationSeconds && transcript.durationSeconds > 0
          ? transcript.durationSeconds
          : recording.duration_seconds,
        wordCount: Math.max(transcript.wordCount, countSpeechUnits(transcript.fullText)),
        isDocument: !!isPdf,
      },
      getRecordingLimits()
    );
    if (eligibility.eligible === false) {
      const { error: shortError } = await supabaseAdmin
        .from('recordings')
        .update({
          status: 'completed',
          error_code: eligibility.code,
          error_message: null,
          processed_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
          speaker_count: transcript.speakerCount,
          word_count: transcript.wordCount,
          language: transcript.detectedLanguage,
        })
        .eq('id', recordingId);
      if (shortError) {
        throw new Error(`Failed to update recording status: ${shortError.message}`);
      }
      console.log(`[Processing] ${jobId}: ${eligibility.code} (${transcript.wordCount} words), summary skipped, status -> completed`);
      noteRecordingResult(userId, eligibility.code, recording.source);
      await reportLongSilence(transcript, recording, userId);
      // No integration dispatch: there is no summary to deliver.
      return;
    }

    // Step 6: Update status to summarizing
    reportMeta.stage = 'summarizing';
    await updateStatus(recordingId, 'summarizing');
    console.log(`[Processing] ${jobId}: Status -> summarizing`);

    // Step 7: Generate summary with Anthropic (or mock if no API key)
    let summary: ParsedSummary;

    if (config.ANTHROPIC_API_KEY) {
      const { data: profile } = await supabaseAdmin
        .from('profiles')
        .select('preferences')
        .eq('id', userId)
        .maybeSingle();
      summary = await generateSummaryWithAnthropic(
        transcript.fullText,
        transcript.segments,
        summaryLanguageCode(recording, transcript.detectedLanguage),
        resolveSummaryTemplate({
          recordingTemplate: recording.summary_template,
          userDefault: profile?.preferences?.default_summary_template,
          recordingType: recording.recording_type,
        }),
        recordingId,
        recording.source
      );
    } else {
      console.warn(`[Processing] ${jobId}: No Anthropic API key, using mock summary`);
      if (process.env.NODE_ENV === 'production') reportAlert('provider_unavailable', 'ANTHROPIC_KEY_MISSING', { provider: 'anthropic' });
      summary = createMockSummary(transcript.fullText);
    }

    console.log(`[Processing] ${jobId}: Summary generated`);

    // Step 8: Store summary in database
    const summaryRow = {
      id: uuidv4(),
      recording_id: recordingId,
      summary: summary.summary,
      detailed_summary: summary.detailedSummary,
      key_points: summary.keyPoints,
      action_items: summary.actionItems,
      topics: summary.topics,
      llm_provider: config.ANTHROPIC_API_KEY ? 'anthropic' : 'mock',
      llm_model: config.ANTHROPIC_API_KEY ? config.SUMMARY_MODEL : 'mock',
    };
    let { error: summaryError } = await supabaseAdmin.from('summaries').insert(summaryRow);
    if (summaryError && /detailed_summary/.test(summaryError.message)) {
      // Migration 021 not applied yet: store everything else rather than fail the whole recording.
      const { detailed_summary: _omit, ...withoutDetailed } = summaryRow;
      ({ error: summaryError } = await supabaseAdmin.from('summaries').insert(withoutDetailed));
    }

    if (summaryError) {
      throw new Error(`Failed to store summary: ${summaryError.message}`);
    }

    // Step 9: Mark as completed
    const { error: completionError } = await supabaseAdmin
      .from('recordings')
      .update({
        status: 'completed',
        // A recovered job must not keep RECOVERY_RETRY_1 (or any old failure) on a completed row.
        error_code: null,
        error_message: null,
        processed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        speaker_count: transcript.speakerCount,
        word_count: transcript.wordCount,
        language: transcript.detectedLanguage,
      })
      .eq('id', recordingId);

    if (completionError) {
      console.error(`[Processing] ${jobId}: Failed to mark as completed:`, completionError);
      throw new Error(`Failed to update recording status: ${completionError.message}`);
    }

    console.log(`[Processing] ${jobId}: Completed successfully, status updated to 'completed'`);

    // A guest recording (owned by the guest holder until sign-up) gets none of the per-account steps below: no to-dos,
    // push or activation for the holder. Claiming it runs the to-dos and activation for the new owner (routes/guest.ts).
    // A guest who signed up while this ran has already been given the recording: the steps below go to them.
    if (await isGuestHolder(recording.user_id ?? userId)) {
      const { data: nowOwned } = await supabaseAdmin.from('recordings').select('user_id').eq('id', recordingId).maybeSingle();
      const owner = (nowOwned as { user_id?: string } | null)?.user_id;
      if (!owner || (await isGuestHolder(owner))) return;
      recording.user_id = owner;
      userId = owner;
    }

    noteRecordingResult(userId, null);

    // Outreach attribution: first completed recording = activation. Fire and forget, off unless OUTREACH_EVENTS_URL is set.
    noteRecordingCompleted(recording.user_id ?? userId);

    // Fire-and-forget: integration failures must never affect processing.
    void dispatchRecordingCompleted(recordingId);

    // To-dos from the summary's action items, at most once per recording (services/actionItemTodos.ts). Runs after the
    // recording is marked completed and is not awaited: it never throws and must not delay or fail the summary.
    void autoCreateTodosFromActionItems(recordingId, recording.user_id ?? userId);

    // "Your meeting summary is ready" push (owner 2026-12-25). Not awaited; never throws.
    void notifySummaryReady(recordingId, recording.user_id ?? userId);

    // Attendee recap emails: PENDING OWNER APPROVAL, off unless ATTENDEE_RECAP_ENABLED/TESTER_IDS and the account's own
    // setting are on (services/attendeeRecap.ts). Not awaited; never throws; at most once per recording.
    void sendAttendeeRecapIfEnabled(recordingId, recording.user_id ?? userId);

  } catch (error) {
    console.error(`[Processing] ${jobId}: Error:`, error);

    // Report first and independently of the database write below: if Supabase is the thing that is down, the
    // update can throw and, before, no report was ever sent (and the rejection was only logged by triggerProcessing).
    reportRecordingFailure('PROCESSING_ERROR', reportMeta, userId);

    // Mark as failed
    try {
      await supabaseAdmin
        .from('recordings')
        .update({
          status: 'failed',
          error_message: error instanceof Error ? error.message : 'Processing failed',
          error_code: 'PROCESSING_ERROR',
          updated_at: new Date().toISOString(),
        })
        .eq('id', recordingId);
    } catch (updateErr) {
      console.error(`[Processing] ${jobId}: could not mark recording failed:`, updateErr);
      reportAlert('recording_failure_cause', 'MARK_FAILED_WRITE_FAILED');
    }
  } finally {
    // A background shadow transcription may still be reading the file.
    if (removeFile) {
      void flushShadowRuns().then(removeFile).catch((e) => console.warn(`[Processing] ${jobId}: temporary file not removed:`, e instanceof Error ? e.message : e));
    }
  }
}

/**
 * Extract text from PDF using pdf-parse or Anthropic Claude
 */
async function extractTextFromPdf(
  pdfData: Blob
): Promise<TranscriptionResult> {
  try {
    const arrayBuffer = await pdfData.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    // Try to use pdf-parse if available, otherwise use Anthropic Claude
    let fullText = '';

    try {
      // Dynamic import of pdf-parse (optional dependency)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const pdfParseModule = (await import('pdf-parse')) as any;
      const pdfParse = pdfParseModule.default || pdfParseModule;
      const data = await pdfParse(buffer);
      fullText = data.text || '';
    } catch {
      // Fallback: Use Anthropic to extract text from PDF
      if (config.ANTHROPIC_API_KEY) {
        const anthropic = instrumentAnthropic(new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }));

        // Convert PDF to base64
        const base64 = buffer.toString('base64');

        const response = await withFeature('pdf_extract', () => anthropic.messages.create({
          model: 'claude-sonnet-4-6',
          max_tokens: 4096,
          messages: [
            {
              role: 'user',
              content: [
                {
                  type: 'document',
                  source: {
                    type: 'base64',
                    media_type: 'application/pdf',
                    data: base64,
                  },
                },
                {
                  type: 'text',
                  text: 'Extract and return all the text content from this PDF document. Return only the extracted text, no additional commentary.',
                },
              ],
            },
          ],
        }));

        fullText = response.content[0]?.type === 'text' ? response.content[0].text : '';
      } else {
        fullText = 'PDF text extraction failed - no pdf-parse library or Anthropic API key available.';
        reportAlert('pdf_extraction_failed', 'NO_EXTRACTOR_AVAILABLE');
      }
    }

    // Clean up the text
    fullText = fullText.trim();

    // Create segments from paragraphs
    const paragraphs = fullText.split(/\n\n+/).filter(p => p.trim().length > 0);
    const segments: TranscriptSegment[] = paragraphs.map((text, index) => ({
      id: `seg-${index}`,
      speaker_label: 'Document',
      speaker_index: 0,
      text: text.trim(),
      start_time: 0,
      end_time: 0,
      confidence: 1.0,
    }));

    // Count words
    const wordCount = fullText.split(/\s+/).filter(w => w.length > 0).length;

    return {
      segments,
      fullText,
      wordCount,
      speakerCount: 0, // PDFs don't have speakers
      detectedLanguage: 'en', // PDFs default to English, could be enhanced with language detection
    };
  } catch (error) {
    console.error('PDF extraction error:', error);
    // The placeholder below is stored and summarised as if it were the document.
    reportAlert('pdf_extraction_failed', 'EXTRACTION_THREW');
    return {
      segments: [],
      fullText: 'Failed to extract text from PDF.',
      wordCount: 0,
      speakerCount: 0,
      detectedLanguage: 'en',
    };
  }
}

/**
 * Format transcript with speaker labels for better context
 */
function formatSpeakerTurns(segments: TranscriptSegment[]): string[] {
  return segments.map(segment => {
    const timestamp = formatTimestamp(segment.start_time);
    return `[${timestamp}] ${segment.speaker_label}: ${segment.text}`;
  });
}

/**
 * Format seconds to MM:SS timestamp
 */
function formatTimestamp(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

/**
 * Generate summary using Anthropic API
 */
export async function generateSummaryWithAnthropic(
  fullText: string,
  segments: TranscriptSegment[],
  outputLanguage?: string | null,
  templateId?: string | null,
  recordingId?: string | null,
  source?: string | null
): Promise<ParsedSummary> {
  const anthropic = instrumentAnthropic(new Anthropic({ apiKey: config.ANTHROPIC_API_KEY }));

  // The model sees speakers counted from 1; summaryWithStoredSpeakers puts its reply back into the stored numbering.
  const speakers = speakersForSummary(segments);

  // Speaker-labelled turns. Up to 100k characters this is one call; longer transcripts are summarised in
  // chunks (never truncated), see summaryGeneration.ts.
  const turns = formatSpeakerTurns(speakers.segments);

  // Get unique speakers for the prompt
  const uniqueSpeakers = [...new Set(speakers.segments.map(s => s.speaker_label))];

  // One literal feature label per call site (the llm-usage source guard checks them).
  const complete: CompleteFn = async ({ kind, system, user, maxTokens }) => {
    const params = {
      model: config.SUMMARY_MODEL,
      max_tokens: maxTokens,
      system,
      messages: [{ role: 'user' as const, content: user }],
    };
    const response =
      kind === 'chunk'
        ? await withFeature('summary_chunk', () => anthropic.messages.create(params))
        : kind === 'merge'
          ? await withFeature('summary_merge', () => anthropic.messages.create(params))
          : await withFeature('summary', () => anthropic.messages.create(params));
    return {
      text: response.content[0]?.type === 'text' ? response.content[0].text : '',
      stopReason: response.stop_reason,
    };
  };

  const parsed = await generateSummary({
    turns,
    speakers: uniqueSpeakers,
    templateId,
    languageName: languageNameForCode(outputLanguage),
    complete,
    recordingId,
    source,
    model: config.SUMMARY_MODEL,
  });
  return summaryWithStoredSpeakers(parsed, speakers.restore);
}

/**
 * Create mock transcript for testing without Deepgram
 */
function createMockTranscript(durationSeconds: number): TranscriptionResult {
  const segmentCount = Math.max(3, Math.floor(durationSeconds / 10));
  const segments: TranscriptSegment[] = [];

  const sampleTexts = [
    "Hello everyone, thanks for joining today's meeting.",
    "Let me share my screen and walk you through the agenda.",
    "We need to discuss the quarterly targets and our progress so far.",
    "The key metrics are looking positive, but we have some areas to improve.",
    "I'd like to get everyone's input on the next steps.",
    "Great point. Let's add that to our action items.",
    "Can we schedule a follow-up meeting for next week?",
    "Thanks everyone for your time today.",
  ];

  for (let i = 0; i < segmentCount; i++) {
    const startTime = (i * durationSeconds) / segmentCount;
    const endTime = ((i + 1) * durationSeconds) / segmentCount;
    const speakerIndex = i % 2;

    segments.push({
      id: uuidv4(),
      speaker_label: `Speaker ${speakerIndex + 1}`,
      speaker_index: speakerIndex,
      text: sampleTexts[i % sampleTexts.length] || 'Sample text.',
      start_time: startTime,
      end_time: endTime,
      confidence: 0.95,
    });
  }

  const fullText = segments.map((s) => s.text).join(' ');
  const wordCount = fullText.split(/\s+/).length;

  return {
    segments,
    fullText,
    wordCount,
    speakerCount: 2,
    detectedLanguage: 'en',
    durationSeconds,
  };
}

/**
 * Create mock summary for testing without Anthropic
 */
function createMockSummary(fullText: string): ParsedSummary {
  return {
    summary: 'This is a mock summary of the recording. The participants discussed various topics and made progress on key items. Several action items were identified for follow-up.',
    detailedSummary: null,
    keyPoints: [
      'Team discussed quarterly progress and targets',
      'Key metrics are trending positively',
      'Action items were identified for improvement areas',
      'Follow-up meeting scheduled',
    ],
    actionItems: normalizeActionItems([
      { task: 'Review quarterly metrics report', assignee: null, priority: 'high' },
      { task: 'Schedule follow-up meeting', assignee: null, priority: 'medium' },
    ]),
    topics: ['Quarterly Review', 'Metrics', 'Action Items'],
  };
}

async function updateStatus(recordingId: string, status: string): Promise<void> {
  await supabaseAdmin
    .from('recordings')
    .update({
      status,
      updated_at: new Date().toISOString(),
    })
    .eq('id', recordingId);
}

const LONG_SILENCE_SECONDS = 120;

/**
 * The row ends 'completed', so without this nobody learns that a person recorded a whole meeting and got nothing.
 * "Nothing" = less than one word per minute. Our own and automated accounts are left out.
 */
async function reportLongSilence(
  transcript: TranscriptionResult,
  recording: { user_id?: string | null; duration_seconds?: number | null; source?: string | null },
  userId: string
): Promise<void> {
  const seconds = transcript.durationSeconds || recording.duration_seconds || 0;
  const words = Math.max(transcript.wordCount, countSpeechUnits(transcript.fullText));
  if (seconds < LONG_SILENCE_SECONDS || words >= seconds / 60) return;
  const owner = recording.user_id ?? userId;
  if (await isTestAccount(owner)) return;
  reportRecordingFailure('LONG_NO_SPEECH', { source: recording.source, durationSeconds: seconds, stage: 'transcribing' }, owner);
}
