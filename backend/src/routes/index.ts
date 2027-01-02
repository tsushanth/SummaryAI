/**
 * Route aggregator
 */

import { Router } from 'express';
import healthRoutes from './health.js';
import recordingsRoutes from './recordings.js';
import uploadRelayRouter from './uploadRelay.js';
import todosRoutes from './todos.js';
import intelligenceRoutes from './intelligence.js';
import usersRoutes from './users.js';
import meetingsRoutes, { meetingsWorkerRouter } from './meetings.js';
import calendarRoutes, { calendarCallbackRouter } from './calendar.js';
import webhooksRoutes from './webhooks.js';
import phoneRoutes from './phone.js';
import phoneWebhookRoutes from './phoneWebhooks.js';
import { createCalldeskWebhookRouter, createPhoneInternalRouter } from './phonePartner.js';
import { supabaseAdmin } from '../lib/supabase.js';
import subscriptionsRoutes from './subscriptions.js';
import attributionRoutes from './attribution.js';
import activationRoutes from './activation.js';
import guestRoutes from './guest.js';
import botAllowanceRoutes from './botAllowance.js';
import offersRoutes from './offers.js';
import pushTokensRoutes from './pushTokens.js';
import coachingRoutes from './coaching.js';
import { foldersRouter, tagsRouter } from './folders.js';
import { recordingSharesRouter, publicSharesRouter } from './shares.js';
import { summaryEmailRouter } from './summaryEmail.js';
import { attendeeRecapUserRouter, recapUnsubscribeRouter } from './attendeeRecap.js';
import searchRoutes from './search.js';
import integrationsRoutes from './integrations.js';
import statsRoutes from './stats.js';
import { liveSegmentsRouter } from './liveSegments.js';
import voiceToolsRoutes from './voiceTools.js';
import { voiceAssistantWebhookRouter, voiceAssistantInternalRouter, voiceAssistantUserRouter } from './voiceAssistant.js';

const router = Router();

// Health checks (no auth required)
router.use('/health', healthRoutes);

// In-meeting voice assistant transcript webhook (URL token or Recall signature; fails closed). Mounted before /webhooks.
router.use('/webhooks/recall-assistant', voiceAssistantWebhookRouter);

// Phone call webhooks: carrier signature required on every one. Mounted before /webhooks.
router.use('/webhooks/twilio', phoneWebhookRoutes);

// Agent call results from Calldesk: HMAC signature required.
router.use('/webhooks/calldesk', createCalldeskWebhookRouter());

// Owner actions of the phone feature (x-internal-secret, fails closed)
router.use('/internal/phone', createPhoneInternalRouter(undefined, async (since) => {
  const { data, error } = await supabaseAdmin.rpc('phone_funnel', { p_since: since });
  if (error) throw new Error(`phone db phone_funnel: ${error.code ?? 'error'}`);
  return data;
}, undefined, async (since) => {
  const { data, error } = await supabaseAdmin.rpc('phone_step_counts', { p_since: since });
  if (error) throw new Error(`phone db phone_step_counts: ${error.code ?? 'error'}`);
  return data;
}));

// Webhooks (no auth required - verified by signature)
router.use('/webhooks', webhooksRoutes);

// Attribution (no auth required - called from iOS before sign-in)
router.use('/api/attribution', attributionRoutes);

// Activation funnel (flag ACTIVATION_EVENTS_ENABLED, off by default; events are anonymous, attribution authenticates itself)
router.use('/api/activation', activationRoutes);

// Guest first summary: one recording per device before sign-up (guest token; limits in services/guestSummary.ts)
router.use('/api/guest', guestRoutes);

// Calendar OAuth callback (no auth required - browser redirect)
router.use('/api/calendar', calendarCallbackRouter);

// Live STT segment sink (HMAC-signed by the live-stt service; disabled with 404 unless LIVE_STT_SHARED_SECRET is set).
// The raw-body parser is mounted in index.ts ahead of express.json().
router.use('/internal/live-segments', liveSegmentsRouter());

// Voice assistant roll-up for the owner (x-internal-secret, fails closed)
router.use('/internal/voice-assistant', voiceAssistantInternalRouter);

// Internal worker routes (internal auth)
router.use('/internal/worker', meetingsWorkerRouter);

// Public share links (no auth - unguessable token, rate limited)
router.use('/api/public/shares', publicSharesRouter);
// Attendee recap opt-out (no auth; signed token). Pending owner approval, see services/attendeeRecap.ts.
router.use('/api/public/recap-unsubscribe', recapUnsubscribeRouter);

// API routes (require auth)
// Audio passed on to Supabase Storage for phones whose network stalls direct uploads (see uploadRelay.ts).
router.use('/api/uploads/relay', uploadRelayRouter);
router.use('/api', intelligenceRoutes);
router.use('/api/recordings/:id/shares', recordingSharesRouter);
router.use('/api/recordings/:id/email-summary', summaryEmailRouter);
router.use('/api/attendee-recap', attendeeRecapUserRouter);
router.use('/api/folders', foldersRouter);
router.use('/api/tags', tagsRouter);
router.use('/api/search', searchRoutes);
router.use('/api/recordings', recordingsRoutes);
router.use('/api/todos', todosRoutes);
router.use('/api/users', usersRoutes);
router.use('/api/meetings', meetingsRoutes);
router.use('/api/calendar', calendarRoutes);
router.use('/api/phone', phoneRoutes);
router.use('/api/subscriptions', subscriptionsRoutes);
router.use('/api/bot-allowance', botAllowanceRoutes);
router.use('/api/offers', offersRoutes);
router.use('/api/push-tokens', pushTokensRoutes);
router.use('/api/coaching', coachingRoutes);
router.use('/api/integrations', integrationsRoutes);
router.use('/api/stats', statsRoutes);
// Assistant tools over the caller's own meetings. 404 unless VOICE_TOOLS_ENABLED=true and the user is allow-listed.
router.use('/api/voice-tools', voiceToolsRoutes);
router.use('/api/voice-assistant', voiceAssistantUserRouter);

export default router;
