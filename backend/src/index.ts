/**
 * Meeting Mind Backend
 * Main entry point
 */

import express, { Request, Response } from 'express';
import cors from 'cors';
import { makeCorsOrigin } from './lib/corsOrigin.js';
import { redactShareToken } from './lib/shareToken.js';
import helmet from 'helmet';
import morgan from 'morgan';

import { config, logConfig } from './config/index.js';
import { errorHandler } from './middleware/errorHandler.js';
import { unlessBodiless } from './middleware/bodyParsing.js';
import { reportProcessError, reportCrash } from './lib/failureReporter.js';
import { personalFailures } from './lib/personalFailures.js';
import { serverErrorReporter, installRouteTemplateCapture } from './middleware/serverErrorReporter.js';
import { checkStartupConfig } from './lib/startupConfig.js';
import { startLoopWatchdog, reportLoopInitFailure } from './lib/loopMonitor.js';
import { startPipelineInvariantLoop } from './services/pipelineInvariants.js';
import { startFirstRecordingAlertLoop } from './services/firstRecordingAlert.js';
import { startCalendarConnectAlertLoop } from './services/calendarConnectAlert.js';
import { testConnection } from './lib/supabase.js';
import { flushLlmUsage } from './lib/llm.js';
import { requestTiming, startRuntimeMonitor } from './lib/requestTiming.js';
import routes from './routes/index.js';
import { liveSegmentsBodyParser } from './routes/liveSegments.js';

// Create Express app
const app = express();
// Server errors are reported with the route template ("GET /v1/recordings/:id"), captured when a route is dispatched.
installRouteTemplateCapture();
// The one place that reports server errors: every 5xx, sent directly by a handler or answered by errorHandler for a thrown
// error (also from the body parsers below). First, so no response can finish before its hook is attached.
app.use(serverErrorReporter);

// ============================================================================
// Middleware
// ============================================================================

// Security headers
app.use(helmet());

// CORS configuration
const allowedOrigins = [
  'https://summaryai.app',
  'https://www.summaryai.app',
  'https://meetingmind.app',
  'https://www.meetingmind.app',
  'https://meetingmind.org',
  'https://www.meetingmind.org',
];

const corsOrigin = config.NODE_ENV === 'production' ? makeCorsOrigin(allowedOrigins) : '*';

app.use(cors({
  origin: corsOrigin,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials: true,
}));

// Request logging
// Public share tokens live in the URL path; never write them to access logs.
morgan.token('url', (req) => redactShareToken((req as Request).originalUrl || req.url || ''));
app.use(morgan(config.NODE_ENV === 'production' ? 'combined' : 'dev'));
// Logs slow requests and connections closed before a response (what a Fly proxy 504 looks like from inside the app).
app.use(requestTiming());

// Body parsing
// IMPORTANT: Stripe webhooks must receive raw body for signature verification
// This must come BEFORE express.json() middleware
app.use('/v1/webhooks/stripe', express.raw({ type: 'application/json' }));
app.use('/webhooks/stripe', express.raw({ type: 'application/json' }));

// live-stt segment sink: signed over the exact bytes, 512 KB cap. Must come BEFORE express.json(). Mounted at the root and under the API prefix.
app.use(['/internal/live-segments', `/${config.API_VERSION}/internal/live-segments`], liveSegmentsBodyParser);

// Recall and Calldesk webhooks are signed over the exact bytes sent, so keep them next to the parsed body (req.rawBody) for those routes only.
// Routes that read no body (DELETE /api/users/account) skip both parsers: middleware/bodyParsing.ts.
app.use(unlessBodiless(express.json({
  limit: '10mb',
  verify: (req, _res, buf) => {
    const path = (req as Request).originalUrl.split('?')[0] ?? '';
    if (path.includes('/webhooks/recall') || path.endsWith('/webhooks/calldesk')) (req as Request & { rawBody?: Buffer }).rawBody = buf;
  },
})));
// Twilio webhooks send application/x-www-form-urlencoded data
app.use(unlessBodiless(express.urlencoded({ extended: true })));

// Trust proxy (for Cloud Run)
app.set('trust proxy', true);

// ============================================================================
// Routes
// ============================================================================

// Every refusal (4xx) of a signed-in person's action, with the success after it.
app.use(personalFailures.express());

// API version prefix
app.use(`/${config.API_VERSION}`, routes);

// Also mount at root for health checks
app.use('/', routes);

// Root endpoint
app.get('/', (_req: Request, res: Response) => {
  res.json({
    name: 'Meeting Mind API',
    version: config.API_VERSION,
    status: 'running',
  });
});

// 404 handler
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    error: {
      code: 'NOT_FOUND',
      message: 'Endpoint not found',
    },
  });
});

// Global error handler
app.use(errorHandler);

// ============================================================================
// Server Startup
// ============================================================================

async function startServer(): Promise<void> {
  console.log('🚀 Starting Meeting Mind Backend...');
  logConfig();

  // Test Supabase connection
  const dbConnected = await testConnection();
  if (!dbConnected) {
    console.error('❌ Failed to connect to Supabase. Check your configuration.');
    await reportCrash('startup', new Error('Startup aborted: cannot connect to Supabase'));
    process.exit(1);
  }

  // Missing provider secrets would otherwise only show up as mock transcripts or per-request failures.
  checkStartupConfig();

  // Start listening
  app.listen(config.PORT, () => {
    console.log(`✅ Server running on port ${config.PORT}`);
    console.log(`📍 API available at http://localhost:${config.PORT}/${config.API_VERSION}`);
    import('./services/voiceAssistant/config.js').then((m) => {
      const c = m.loadVoiceAssistantConfig();
      console.log(`[VoiceAssistant] mode=${c.mode} killed=${c.killed} (docs/VOICE_ASSISTANT.md)`);
    }).catch(() => undefined);
    // Rollup line for the live transcription counters (logs only when something changed; see LIVE_STT.md).
    import('./lib/liveSttMetrics.js').then((m) => m.startLiveSttMetricsLog()).catch(() => undefined);
    // Offline country file for the profile country (only when USER_COUNTRY_ENABLED=true and USER_COUNTRY_IP_DB is set).
    import('./services/userCountry.js').then((m) => m.startUserCountry()).catch((e) => console.error('[Country] init failed:', e instanceof Error ? e.message : 'error'));
    // Local testing against a real database must not start the recovery loops (they act on real users' meetings and bots).
    if (process.env.DISABLE_BACKGROUND_LOOPS === '1') {
      console.log('[startup] DISABLE_BACKGROUND_LOOPS=1: coaching recovery, stuck-meeting and bot reconcilers not started');
      return;
    }
    // Re-attach tickers for any coaching sessions that were in flight when this
    // process last died (e.g. previous deploy / Fly machine restart).
    import('./services/coachingService.js').then(m => m.recoverActiveSessions())
      .catch(e => console.error('[Coaching] recovery failed:', e));
    startRuntimeMonitor();
    // Soniox stream watchdog: only when Soniox can be selected at all (LIVE_STT_PROVIDER is soniox or auto). Default: not started.
    if (['soniox', 'auto'].includes(config.LIVE_STT_PROVIDER.trim().toLowerCase())) {
      import('./lib/liveSttFallback.js').then((m) => m.startLiveSttWatchdogLoop()).catch((e) => console.error('[LiveStt] watchdog init failed:', e));
    }
    startLoopWatchdog();
    startPipelineInvariantLoop();
    startFirstRecordingAlertLoop();
    startCalendarConnectAlertLoop();
    // Phone calls: only when the calls subaccount is configured (settles calls, saves recordings, frees reservations).
    import('./phone/index.js').then((m) => m.startPhoneSweepLoop())
      .catch((e) => { console.error('[PhoneCalls] init failed:', e instanceof Error ? e.name : 'error'); reportLoopInitFailure('PhoneCalls'); });
    // Backstop for the Recall bot.status_change webhook subscription gap:
    // auto-stitches live_transcripts into the transcripts table for any
    // recording stuck in `pending` for >10 min.
    import('./services/stuckMeetingRecovery.js').then(m => m.startStuckMeetingRecoveryLoop())
      .catch(e => { console.error('[StuckRecovery] init failed:', e); reportLoopInitFailure('StuckRecovery'); });
    // Backstop for the Recall `recording.done` / `audio_mixed.done` webhook
    // being dropped or never subscribed: polls Recall directly for any
    // bot_run stuck in `processing` whose recording never advanced past
    // `uploading`/file_path=null, and finalizes it the same way the webhook
    // would have.
    import('./services/stuckMeetingRecovery.js').then(m => m.startBotRecordingReconcilerLoop())
      .catch(e => { console.error('[BotRecordingReconciler] init failed:', e); reportLoopInitFailure('BotRecordingReconciler'); });
    // Backstop for processing jobs killed mid-way (deploy / OOM): retries a young
    // orphan once, otherwise marks it failed so the user sees a retry button.
    import('./services/orphanedProcessingRecovery.js').then(m => m.startOrphanedProcessingRecoveryLoop())
      .catch(e => { console.error('[OrphanRecovery] init failed:', e); reportLoopInitFailure('OrphanRecovery'); });
    // Uploads created but never completed (0 s taps): status 'uploading' forever. Marks them failed; never deletes.
    import('./services/abandonedUploadRecovery.js').then(m => m.startAbandonedUploadSweepLoop())
      .catch(e => { console.error('[AbandonedUploads] init failed:', e); reportLoopInitFailure('AbandonedUploads'); });
    // Guest first summary: deletes guest recordings 24 h after upload unless claimed (services/guestSummary.ts).
    import('./services/guestSummary.js').then(m => m.startGuestSweepLoop())
      .catch((e) => { console.error('[Guest] sweep init failed:', e); reportLoopInitFailure('GuestSweep'); });
    // Finishes account deletions whose Recall/Twilio/storage cleanup failed the first time (ledger-driven, backoff).
    import('./services/accountPurgeAdapters.js').then(m => m.startAccountPurgeRetryLoop())
      .catch(e => { console.error('[AccountPurge] init failed:', e); reportLoopInitFailure('AccountPurgeRetry'); });
    // Deletes the Recall.ai copy of deleted recordings and meetings, retrying until Recall confirms.
    import('./services/recallMediaDeletion.js').then(m => m.startRecallMediaDeletionLoop())
      .catch(e => { console.error('[RecallMediaDeletion] init failed:', e); reportLoopInitFailure('RecallMediaDeletion'); });
    // Meeting-bot ceiling chat notice (off until BOT_CEILING_CHAT=on) and the daily bot-hours spend alert.
    import('./services/botSessionGuard.js').then(m => m.startBotSessionGuardLoop())
      .catch(e => { console.error('[BotGuard] init failed:', e); reportLoopInitFailure('BotSessionGuard'); });
    // Backstop for scheduleBotJoin's in-memory setTimeout getting dropped by
    // a Fly.io machine restart between scheduling and join time.
    import('./services/botSchedulerService.js').then(m => m.startBotJoinReconcilerLoop())
      .catch(e => { console.error('[BotJoinReconciler] init failed:', e); reportLoopInitFailure('BotJoinReconciler'); });
    // Reads connected calendars on a timer (imports meetings, queues auto-join bots, removes cancelled ones) and reports
    // queued calendar bots that never went.
    import('./routes/calendar.js').then(m => m.startCalendarSyncLoop())
      .catch(e => { console.error('[CalendarSync] init failed:', e); reportLoopInitFailure('CalendarSync'); });
  });
}

// Handle uncaught errors
process.on('unhandledRejection', (reason, promise) => {
  console.error('Unhandled Rejection at:', promise, 'reason:', reason);
  reportProcessError('process unhandledRejection', reason);
});

process.on('uncaughtException', (error) => {
  console.error('Uncaught Exception:', error);
  reportCrash('uncaughtException', error).finally(() => process.exit(1));
});

// Graceful shutdown
process.on('SIGTERM', () => {
  console.log('SIGTERM received. Shutting down gracefully...');
  // Send pending Claude usage rows first (capped at 2.5 s), then exit exactly as before.
  void flushLlmUsage(2500).finally(() => process.exit(0));
});

// Voice assistant: push the day's gauges once more on the way out (best effort; the main handler above still exits).
process.on('SIGTERM', () => {
  void import('./services/voiceAssistant/runtime.js').then((m) => m.voiceMetrics.flush()).catch(() => undefined);
});

// Start the server
startServer();
