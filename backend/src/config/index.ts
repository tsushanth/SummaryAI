import { z } from 'zod';
import { config as dotenvConfig } from 'dotenv';

// Load .env file
dotenvConfig();

/**
 * Environment configuration schema with validation
 */
const envSchema = z.object({
  // Application
  NODE_ENV: z.enum(['development', 'staging', 'production']).default('development'),
  PORT: z.string().transform(Number).default('8080'),
  API_VERSION: z.string().default('v1'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),

  // Supabase
  SUPABASE_URL: z.string().url(),
  SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),

  // Storage
  STORAGE_BUCKET_AUDIO: z.string().default('recordings-audio'),
  STORAGE_BUCKET_EXPORTS: z.string().default('exports'),

  // File limits
  MAX_AUDIO_FILE_SIZE_MB: z.string().transform(Number).default('2048'),
  MAX_RECORDING_DURATION_SECONDS: z.string().transform(Number).default('14400'),

  // Free tier. Default false = no recording-count limit and AI summaries are free for everyone.
  // Set to 'true' (fly env / secret, then restart) to restore the old limit of 3 recordings and
  // subscriber-only summaries. See src/services/freeTier.ts.
  FREE_TIER_LEGACY_LIMITS: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),

  // Meeting bot join announcement. Default false (OFF) until the owner approves the wording.
  // When 'true', Recall posts BOT_ANNOUNCEMENT_MESSAGE to the meeting chat as soon as the bot joins
  // (Recall create-bot field chat.on_bot_join; Zoom, Google Meet, Microsoft Teams only).
  MEETING_BOT_ANNOUNCE: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),

  // Monthly meeting-bot allowance per user (calendar month, UTC). Kept as plain strings on purpose: a missing, zero, negative or
  // non-numeric value falls back to the default instead of crashing the boot or disabling the cap (see services/botUsageCap.ts).
  BOT_FREE_MONTHLY_CAP_MINUTES: z.string().optional(),
  // The old website checkout (Stripe). Closed unless this is exactly 'true'. Existing subscribers, the billing portal and the
  // webhooks do not depend on it.
  WEB_CHECKOUT_ENABLED: z.string().optional(),
  // The same for the paid bot plan (services/botPlan.ts). Default 480.
  BOT_PLAN_MONTHLY_CAP_MINUTES: z.string().optional(),
  // Comma separated user UUIDs that are never capped (owner and test accounts).
  BOT_CAP_EXEMPT_USER_IDS: z.string().optional(),
  // Comma separated emails; an account whose CONFIRMED email is listed is never capped either (lib/botCapExempt.ts).
  BOT_CAP_EXEMPT_EMAILS: z.string().optional(),
  // Longest single bot session in minutes (ceiling for the per-session limit). Invalid/unset = default.
  BOT_MAX_SESSION_MINUTES: z.string().optional(),
  // 'off' stops the per-session limit being sent to Recall (kill switch); the monthly cap check is unaffected.
  BOT_SESSION_LIMIT: z.string().optional(),

  // Account purge dry run. When 'true', DELETE /api/users/account only COUNTS what it would delete (storage objects,
  // Recall bots, Twilio recordings, rows) and deletes nothing. For verifying a deploy; leave unset in normal operation.
  ACCOUNT_PURGE_DRY_RUN: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),

  // Upload URL expiry (in seconds)
  UPLOAD_URL_EXPIRY_SECONDS: z.string().transform(Number).default('3600'),

  // Deepgram (Speech-to-Text)
  DEEPGRAM_API_KEY: z.string().optional(),

  // Anthropic (LLM for Q&A and summarization)
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().default('claude-sonnet-4-6'),
  // Model for meeting summaries (first summary, regenerate, long-meeting chunk notes and merge). Haiku 4.5 on purpose:
  // 2026-10-29 Stage 1 evaluation: close to Sonnet on action items and decisions at about a third of the cost; Q&A,
  // follow-up email and chat keep ANTHROPIC_MODEL.
  SUMMARY_MODEL: z.string().default('claude-haiku-4-5-20251001'),
  ANTHROPIC_MAX_TOKENS: z.string().transform(Number).default('2048'),

  // Q&A Configuration
  QA_MAX_CONTEXT_TOKENS: z.string().transform(Number).default('50000'),
  QA_MAX_RELEVANT_SEGMENTS: z.string().transform(Number).default('15'),

  // Recall.ai (Meeting Bot)
  RECALL_API_KEY: z.string().optional(),
  RECALL_REGION: z.string().default('us-west-2'),
  RECALL_WEBHOOK_SECRET: z.string().optional(),
  // Recall workspace verification secret (real-time endpoints; accounts created on/after 2025-12-15). Tried in addition to RECALL_WEBHOOK_SECRET.
  RECALL_VERIFICATION_SECRET: z.string().optional(),

  // Google Calendar OAuth
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),

  // Microsoft (Outlook/Teams) Calendar OAuth
  MICROSOFT_CLIENT_ID: z.string().optional(),
  MICROSOFT_CLIENT_SECRET: z.string().optional(),
  MICROSOFT_REDIRECT_URI: z.string().optional(),
  MICROSOFT_TENANT_ID: z.string().default('common'), // 'common' for multi-tenant

  // Encryption (for storing OAuth tokens)
  ENCRYPTION_KEY: z.string().optional(),

  // Live transcription provider (see backend/LIVE_STT.md). Everything here is OFF by default.
  // LIVE_STT_PROVIDER: 'recall' (default, Recall's built-in transcript) | 'soniox' (Recall raw audio -> mm-live-stt -> Soniox) | 'auto' (per user: allowlist / percentage). Kept a
  // plain string on purpose: an unknown value is treated as 'recall' (see lib/liveStt.ts) instead of crashing the boot.
  LIVE_STT_PROVIDER: z.string().default('recall'),
  // Only read when LIVE_STT_PROVIDER=auto: comma separated user UUIDs that get Soniox, and the share (0-100) of all other users that
  // get it (stable per user). 'recall' is the instant rollback and overrides both. See lib/liveSttSelect.ts.
  LIVE_STT_SONIOX_USER_IDS: z.string().optional(),
  LIVE_STT_SONIOX_PERCENT: z.string().optional(),
  // 'off' = ignore stream-failure reports and skip the watchdog (no automatic fallback handling). Default on.
  LIVE_STT_FALLBACK: z.string().optional(),
  // 'true' = Soniox-primary meetings of ALLOWLISTED users also run Recall's transcript, hidden, so a failure can switch to it
  // (+0.15 USD/h on those meetings). Default off: the cheap fallback marks the live transcript unavailable and the final pass runs.
  LIVE_STT_RECALL_HOT_STANDBY: z.string().optional(),
  // 'true' = keep Recall's transcript as the source of truth AND stream audio to mm-live-stt, whose segments are stored shadow=true.
  LIVE_STT_SHADOW: z.string().default('false'),
  // Comma separated user UUIDs whose meetings may be shadowed. Unset/empty = shadow is OFF for everyone even when LIVE_STT_SHADOW=true.
  LIVE_STT_SHADOW_USER_IDS: z.string().optional(),
  // Public wss:// base URL of the mm-live-stt app (no path), e.g. wss://mm-live-stt.fly.dev
  LIVE_STT_WS_URL: z.string().optional(),
  // HMAC secret for the per-bot ingest token in the websocket URL (= the service's INGEST_TOKEN_SECRETS).
  LIVE_STT_INGEST_SECRET: z.string().optional(),
  // HMAC secret for POST /internal/live-segments (= the service's BACKEND_SINK_SECRET). Comma separated list allowed (rotation).
  LIVE_STT_SHARED_SECRET: z.string().optional(),
  // HMAC secret for the backend -> mm-live-stt control call (live language change). Falls back to the first LIVE_STT_SHARED_SECRET.
  // Equals the service's CONTROL_SECRETS (which itself defaults to BACKEND_SINK_SECRET).
  LIVE_STT_CONTROL_SECRET: z.string().optional(),
  // 'detect' = a meeting whose language is 'auto' uses Recall's own language detection (needs accuracy mode: live captions arrive
  // minutes late). Default (anything else) keeps English low-latency live captions for 'auto'. See LIVE_STT.md.
  RECALL_AUTO_LANGUAGE: z.string().default(''),

  // Assistant tools over the caller's own meetings (routes/voiceTools.ts). Everything here is OFF by default and fails closed:
  // VOICE_TOOLS_ENABLED must be 'true', VOICE_TOOLS_SECRET (signs action drafts) must be set, and the user must be listed in
  // VOICE_TOOLS_USER_IDS (comma separated UUIDs, or '*' for everyone). When off the routes answer 404.
  VOICE_TOOLS_ENABLED: z.string().default('false'),
  VOICE_TOOLS_USER_IDS: z.string().optional(),
  VOICE_TOOLS_SECRET: z.string().optional(),

  // Service URL (for internal worker callbacks)
  SERVICE_URL: z.string().optional(),
  INTERNAL_SECRET: z.string().optional(),
  // Upper bound for the Supabase Auth /user call made on every authenticated request. Without it a stalled auth
  // call holds the request open until the Fly proxy gives up with a 504.
  AUTH_TIMEOUT_MS: z.string().transform(Number).default('8000'),

  // Twilio (Phone Calls)
  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_PHONE_NUMBER: z.string().optional(), // Twilio number for outbound calls
  TWILIO_VERIFY_SERVICE_SID: z.string().optional(), // Verify service for phone verification

  // Twilio Voice SDK (VoIP)
  TWILIO_API_KEY_SID: z.string().optional(), // API Key for access tokens
  TWILIO_API_KEY_SECRET: z.string().optional(), // API Key secret
  TWILIO_TWIML_APP_SID: z.string().optional(), // TwiML App for VoIP calls

  // Stripe (Subscriptions)
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PRICE_WEEKLY: z.string().optional(), // Stripe Price ID for weekly plan
  STRIPE_PRICE_MONTHLY: z.string().optional(), // Stripe Price ID for monthly plan
  STRIPE_PRICE_YEARLY: z.string().optional(), // Stripe Price ID for yearly plan
  WEB_APP_URL: z.string().default('https://meetingmind.org'),

  // RevenueCat (Mobile Subscriptions)
  REVENUECAT_WEBHOOK_AUTH_HEADER: z.string().optional(), // Authorization header for webhook verification

  // Ad Optimizer service
  AD_OPTIMIZER_URL: z.string().optional(),
  AD_OPTIMIZER_PRODUCT_ID: z.string().optional(),
  AD_OPTIMIZER_API_KEY: z.string().optional(),
});

export type Config = z.infer<typeof envSchema>;

/**
 * Load and validate configuration from environment variables
 */
function loadConfig(): Config {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const formatted = result.error.format();
    console.error('❌ Invalid environment variables:');
    console.error(JSON.stringify(formatted, null, 2));
    process.exit(1);
  }

  return result.data;
}

export const config = loadConfig();

// Log configuration on startup (without sensitive values)
export function logConfig(): void {
  console.log('📋 Configuration loaded:');
  console.log(`   Environment: ${config.NODE_ENV}`);
  console.log(`   Port: ${config.PORT}`);
  console.log(`   Supabase URL: ${config.SUPABASE_URL}`);
  console.log(`   Max file size: ${config.MAX_AUDIO_FILE_SIZE_MB}MB`);
  console.log(`   Max duration: ${config.MAX_RECORDING_DURATION_SECONDS}s`);
}
