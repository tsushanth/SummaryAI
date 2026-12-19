/**
 * Calendar Routes
 * Google Calendar and Microsoft Outlook OAuth and sync endpoints
 *
 * DATA SEGREGATION POLICY:
 * ========================
 * To comply with Google OAuth verification requirements (Option 2: Data Segregation),
 * this module implements complete data isolation between calendar data and AI processing:
 *
 * 1. Meeting titles from Google/Microsoft Calendar are NOT stored - we generate generic
 *    titles like "Zoom Meeting - Jan 15" instead of storing calendar event titles
 *
 * 2. Meeting descriptions/body from calendars are NOT stored
 *
 * 3. Only the following non-content data is used from calendars:
 *    - Meeting join URL (to dispatch the recording bot)
 *    - Scheduled start/end times (for scheduling)
 *    - Timezone (for correct time display)
 *    - Event ID and etag (for sync tracking only)
 *
 * 4. The AI processing pipeline (transcription, summarization) ONLY processes:
 *    - Audio/video content from the actual meeting (captured by the bot)
 *    - This content is user-generated during the meeting, NOT from Google APIs
 *
 * This ensures Google User Data obtained via Google Calendar API is never sent to
 * or used by the AI services (Anthropic, Deepgram).
 */

import { reportAlert } from '../lib/alerts.js';
import { callbackProviderCode, needsReconnect, OAuthExchangeError, ReconnectNeededError } from '../lib/oauthError.js';
import { calendarErrorText, providerRefusalCode } from '../lib/calendarReturn.js';
import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { supabaseAdmin } from '../lib/supabase.js';
import { encryptToken, decryptToken } from '../services/encryptionService.js';
import {
  GoogleCalendarService,
  calendarWasGranted,
  extractMeetingUrl,
  detectPlatformFromUrl,
  generateOAuthState,
  parseOAuthState,
} from '../services/googleCalendarService.js';
import {
  MicrosoftCalendarService,
  extractMicrosoftMeetingUrl,
  detectMicrosoftPlatformFromUrl,
} from '../services/microsoftCalendarService.js';
import { authenticate, optionalAuth } from '../middleware/auth.js';
import { asyncHandler, Errors, AppError } from '../middleware/errorHandler.js';
import {
  CalendarConnection,
  CalendarConnectionResponse,
  CalendarConnectResponse,
  CalendarSyncResponse,
} from '../types/meetings.js';

const router = Router();

// Separate router for OAuth callback (no auth required - browser redirect from Google)
export const calendarCallbackRouter = Router();

// OAuth state expiry. 15 minutes: signing in to an account with a second factor can take longer than the 5 allowed before.
const OAUTH_STATE_EXPIRY = 15 * 60 * 1000;

type CalendarProviderName = 'google' | 'microsoft';

// A direct visit has no OAuth response to deliver. In particular, do not tell an
// open Meeting Mind tab or the Android app that its connection attempt failed.
calendarCallbackRouter.get(['/callback/google', '/callback/microsoft'], (req, res, next) => {
  if (Object.keys(req.query).length > 0) return next();
  res.set('Cache-Control', 'no-store').type('text/plain').send(
    'Start a new calendar connection in Meeting Mind. This page only receives the result of a sign-in.'
  );
});

function missingCallbackReason(code: unknown, state: unknown): string {
  if (!code && !state) return 'MISSING_PARAMS';
  return code ? 'MISSING_STATE' : 'MISSING_CODE';
}

/**
 * Every OAuth callback failure goes to the failure reporter with a reason. Failures tied to a sign-in this server started
 * (a known state) are never throttled; the others can be produced by anyone calling the public URL, so each reason is sent
 * at most once per 10 minutes to keep junk traffic from using up the app's alert allowance.
 */
function reportCallbackFailure(
  provider: CalendarProviderName,
  reason: string,
  knownState: boolean,
  context: Record<string, unknown> = {}
): void {
  reportAlert(
    'calendar_connect_failed',
    `${provider.toUpperCase()}_${reason}`,
    { provider, reason, ...context },
    knownState ? 0 : undefined
  );
}

/** The provider sent the user back with an error (cancelled consent, blocked app, admin approval needed...). */
async function reportProviderRefusal(provider: CalendarProviderName, state: unknown, error: unknown, description?: unknown): Promise<void> {
  let knownState = false;
  if (typeof state === 'string' && state) {
    try {
      // A refusal ends this sign-in, so the state is used up: opening the same URL again counts as unknown (throttled).
      const { data } = await supabaseAdmin.from('oauth_states').delete().eq('state', state).select('user_id');
      knownState = !!data?.length;
    } catch { /* report as unknown */ }
  }
  reportCallbackFailure(provider, 'PROVIDER_ERROR', knownState, { provider_error: callbackProviderCode(error, description) });
}

/** First import after connecting. The connection is already saved, so a failure here only reports. */
function startInitialSync(connection: CalendarConnection): void {
  syncCalendarConnection(connection).then(result => {
    console.log(`[Calendar] Initial ${connection.provider} sync complete: ${result.created} meetings created`);
  }).catch(async err => {
    if (needsReconnect(err)) return handleSyncFailure(connection, err);
    console.error(`[Calendar] Initial ${connection.provider} sync failed:`, err);
    reportAlert('calendar_sync_failed', 'INITIAL_SYNC_FAILED', { provider: connection.provider }, 0);
  });
}

const escapeHtml = (v: string) =>
  v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
/** A value inside an inline script: JSON, with "<" escaped so it cannot close the script element. */
const scriptValue = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');

/**
 * Sends one of the popup pages. helmet's site-wide policy forbids inline scripts, which left these pages showing
 * "Closing window..." for ever with a dead button; allow exactly this script, by nonce.
 */
function sendOAuthPage(res: Response, render: (nonce: string) => string): void {
  const nonce = crypto.randomBytes(16).toString('base64');
  res.setHeader('Content-Security-Policy', `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'`);
  res.send(render(nonce));
}

/**
 * Generate HTML page that closes the popup and notifies parent window
 * Used for web OAuth flow (popup window)
 */
function generateOAuthSuccessPage(provider: string, email: string, nonce: string): string {
  return `
<!DOCTYPE html>
<html>
<head>
  <title>Calendar Connected</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      background: #f9fafb;
    }
    .container {
      text-align: center;
      padding: 2rem;
    }
    .success-icon {
      width: 64px;
      height: 64px;
      background: #10b981;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 1rem;
    }
    .success-icon svg {
      width: 32px;
      height: 32px;
      color: white;
    }
    h1 {
      color: #111827;
      font-size: 1.5rem;
      margin-bottom: 0.5rem;
    }
    p {
      color: #6b7280;
      margin-bottom: 1rem;
    }
    .email {
      font-weight: 500;
      color: #374151;
    }
    .close-btn {
      display: inline-block;
      margin-top: 1rem;
      padding: 0.75rem 1.5rem;
      background: #3b82f6;
      color: white;
      border: none;
      border-radius: 0.5rem;
      font-size: 1rem;
      cursor: pointer;
      text-decoration: none;
    }
    .close-btn:hover {
      background: #2563eb;
    }
    .status {
      font-size: 0.875rem;
      color: #9ca3af;
      margin-top: 0.5rem;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="success-icon">
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 13l4 4L19 7" />
      </svg>
    </div>
    <h1>Calendar Connected!</h1>
    <p>Successfully connected <span class="email">${escapeHtml(email)}</span></p>
    <p class="status" id="status">Closing window...</p>
    <button class="close-btn" id="closeBtn" style="display: none;">Close Window</button>
  </div>
  <script nonce="${nonce}">
    document.getElementById('closeBtn').addEventListener('click', handleClose);

    function handleClose() {
      // Try to close the window
      window.close();
      // If still here after 100ms, redirect to app
      setTimeout(() => {
        window.location.href = 'https://meetingmind.org/meetings';
      }, 100);
    }

    // Try to notify parent and close
    function tryClose() {
      // Use localStorage to signal completion (works across origins)
      try {
        localStorage.setItem('calendar-oauth-complete', JSON.stringify({
          type: 'calendar-connected',
          provider: ${scriptValue(provider)},
          timestamp: Date.now()
        }));
      } catch (e) {}

      // Try postMessage to parent (works if same origin or opener exists)
      if (window.opener) {
        try {
          window.opener.postMessage({
            type: 'calendar-connected',
            provider: ${scriptValue(provider)}
          }, '*');
        } catch (e) {}
      }

      // Try to close the window
      window.close();

      // If window didn't close after 500ms, show manual close button
      setTimeout(() => {
        if (!window.closed) {
          document.getElementById('status').textContent = 'You can now close this window';
          document.getElementById('closeBtn').style.display = 'inline-block';
        }
      }, 500);
    }

    // Execute on load
    tryClose();
  </script>
</body>
</html>
`;
}

/**
 * Generate HTML page for OAuth errors (web flow)
 */
function generateOAuthErrorPage(code: string, nonce: string): string {
  return `
<!DOCTYPE html>
<html>
<head>
  <title>Connection Failed</title>
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      min-height: 100vh;
      margin: 0;
      background: #f9fafb;
    }
    .container {
      text-align: center;
      padding: 2rem;
    }
    .error-icon {
      width: 64px;
      height: 64px;
      background: #ef4444;
      border-radius: 50%;
      display: flex;
      align-items: center;
      justify-content: center;
      margin: 0 auto 1rem;
    }
    .error-icon svg {
      width: 32px;
      height: 32px;
      color: white;
    }
    h1 {
      color: #111827;
      font-size: 1.5rem;
      margin-bottom: 0.5rem;
    }
    p {
      color: #6b7280;
      margin-bottom: 1rem;
    }
    .error-msg {
      background: #fef2f2;
      color: #b91c1c;
      padding: 0.5rem 1rem;
      border-radius: 0.375rem;
      font-size: 0.875rem;
    }
    .close-btn {
      display: inline-block;
      margin-top: 1rem;
      padding: 0.75rem 1.5rem;
      background: #3b82f6;
      color: white;
      border: none;
      border-radius: 0.5rem;
      font-size: 1rem;
      cursor: pointer;
      text-decoration: none;
    }
    .close-btn:hover {
      background: #2563eb;
    }
    .status {
      font-size: 0.875rem;
      color: #9ca3af;
      margin-top: 0.5rem;
    }
  </style>
</head>
<body>
  <div class="container">
    <div class="error-icon">
      <svg xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24" stroke="currentColor">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M6 18L18 6M6 6l12 12" />
      </svg>
    </div>
    <h1>Connection Failed</h1>
    <p class="error-msg">${escapeHtml(calendarErrorText(code))}</p>
    <button class="close-btn" id="closeBtn">Close Window</button>
  </div>
  <script nonce="${nonce}">
    document.getElementById('closeBtn').addEventListener('click', handleClose);

    function handleClose() {
      window.close();
      setTimeout(() => {
        window.location.href = 'https://meetingmind.org/meetings';
      }, 100);
    }

    // The window stays open: it used to close itself before the reason could be read.
    if (window.opener) {
      try {
        window.opener.postMessage({
          type: 'calendar-error',
          error: ${scriptValue(code)}
        }, '*');
      } catch (e) {}
    }
  </script>
</body>
</html>
`;
}

/**
 * Whether to answer with a web page or a deep link into the app. The state says where the sign-in started; the browser's
 * user agent is only the fallback, because the website used on a phone looks the same as a sign-in from the app.
 */
function returnsToWeb(req: Request): boolean {
  const state = req.query.state;
  const client = typeof state === 'string' ? parseOAuthState(state)?.client : undefined;
  return client ? client === 'web' : isWebRequest(req);
}

/**
 * Check if request is from web (vs mobile app)
 * Web requests come from popup windows opened by the web app
 * iOS/mobile requests should get deep link redirects (summaryai://)
 */
function isWebRequest(req: Request): boolean {
  const userAgent = req.headers['user-agent'] || '';

  // Check for mobile devices - these should get deep link redirects
  const isMobileDevice = /iPhone|iPad|iPod|Android/i.test(userAgent);
  if (isMobileDevice) {
    return false;
  }

  // Desktop browsers get the HTML popup flow
  const isDesktopBrowser = /Mozilla|Chrome|Safari|Firefox|Edge/.test(userAgent) &&
                          !/SummaryAI|MeetingMind/.test(userAgent);
  return isDesktopBrowser;
}

/**
 * POST /api/calendar/connect/google
 * Initiate Google OAuth flow
 */
router.post(
  '/connect/google',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;

    // Generate state token for CSRF protection
    const nonce = crypto.randomUUID();
    // Browsers send Origin on this cross-site POST; the apps do not.
    const state = generateOAuthState(userId, nonce, req.headers.origin ? 'web' : 'app');

    // Store state temporarily for validation
    const expiresAt = new Date(Date.now() + OAUTH_STATE_EXPIRY).toISOString();

    await supabaseAdmin.from('oauth_states').insert({
      state,
      user_id: userId,
      provider: 'google',
      expires_at: expiresAt,
    });

    // Generate auth URL
    const authUrl = GoogleCalendarService.getAuthUrl(state);

    const response: CalendarConnectResponse = { auth_url: authUrl };
    res.json(response);
  })
);

/**
 * POST /api/calendar/connect/microsoft
 * Initiate Microsoft OAuth flow for Outlook/Teams calendar
 */
router.post(
  '/connect/microsoft',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    // Without Azure app credentials this can never succeed. Answer with a handled 4xx instead of
    // letting getAuthUrl throw (a 500 that alerts on every tap and tells the user nothing).
    if (!MicrosoftCalendarService.isConfigured()) {
      throw new AppError(422, 'PROVIDER_NOT_CONFIGURED', 'Outlook calendar is not available yet.');
    }

    const userId = req.user!.id;

    // Generate state token for CSRF protection
    const nonce = crypto.randomUUID();
    // Browsers send Origin on this cross-site POST; the apps do not.
    const state = generateOAuthState(userId, nonce, req.headers.origin ? 'web' : 'app');

    // Store state temporarily for validation
    const expiresAt = new Date(Date.now() + OAUTH_STATE_EXPIRY).toISOString();

    await supabaseAdmin.from('oauth_states').insert({
      state,
      user_id: userId,
      provider: 'microsoft',
      expires_at: expiresAt,
    });

    // Generate auth URL
    const authUrl = MicrosoftCalendarService.getAuthUrl(state);

    const response: CalendarConnectResponse = { auth_url: authUrl };
    res.json(response);
  })
);

/**
 * GET /api/calendar/callback/google
 * Handle Google OAuth callback (PUBLIC - no auth required)
 * This is a browser redirect from Google OAuth, not an API call
 */
calendarCallbackRouter.get('/callback/google', async (req: Request, res: Response) => {
  const { code, state, error: oauthError } = req.query;
  const isWeb = returnsToWeb(req);

  // Helper to send response based on platform
  const sendError = (message: string) => {
    if (isWeb) {
      sendOAuthPage(res, (nonce) => generateOAuthErrorPage(message, nonce));
    } else {
      res.redirect(`summaryai://calendar/error?message=${encodeURIComponent(message)}`);
    }
  };

  const sendSuccess = (provider: string, email: string) => {
    if (isWeb) {
      sendOAuthPage(res, (nonce) => generateOAuthSuccessPage(provider, email, nonce));
    } else {
      res.redirect(`summaryai://calendar/connected?provider=${provider}&email=${encodeURIComponent(email)}`);
    }
  };

  // OAuth error handling
  if (oauthError) {
    console.error('[Calendar] OAuth error:', oauthError);
    await reportProviderRefusal('google', state, oauthError, req.query.error_description);
    sendError(providerRefusalCode(oauthError, req.query.error_description));
    return;
  }

  if (!code || !state) {
    reportCallbackFailure('google', missingCallbackReason(code, state), false);
    sendError('missing_params');
    return;
  }

  // What the callback was doing when it threw, for the failure report.
  let stage = 'STATE_CHECK_FAILED';
  let knownState = false;
  try {
    // Parse and validate state
    const stateData = parseOAuthState(state as string);
    if (!stateData) {
      reportCallbackFailure('google', 'STATE_UNREADABLE', false);
      sendError('invalid_state');
      return;
    }

    // Verify state exists in database and hasn't expired
    const { data: storedState, error: stateError } = await supabaseAdmin
      .from('oauth_states')
      .select('*')
      .eq('state', state)
      .single();

    if (stateError || !storedState) {
      console.error('[Calendar] State not found or expired');
      const lookupFailed = !!stateError && stateError.code !== 'PGRST116';
      reportCallbackFailure('google', lookupFailed ? 'STATE_LOOKUP_FAILED' : 'STATE_NOT_FOUND', false, { code: stateError?.code });
      sendError('invalid_state');
      return;
    }

    knownState = true;

    // Check expiry
    if (new Date(storedState.expires_at) < new Date()) {
      await supabaseAdmin.from('oauth_states').delete().eq('state', state);
      reportCallbackFailure('google', 'STATE_EXPIRED', true);
      sendError('state_expired');
      return;
    }

    const userId = storedState.user_id;

    // Delete used state
    await supabaseAdmin.from('oauth_states').delete().eq('state', state);

    // Exchange code for tokens
    stage = 'TOKEN_EXCHANGE_FAILED';
    const tokens = await GoogleCalendarService.exchangeCode(code as string);
    if (!calendarWasGranted(tokens.scope)) {
      // Saving it would show "connected" for a calendar that can never be read.
      reportCallbackFailure('google', 'CALENDAR_NOT_GRANTED', true);
      sendError('access_denied');
      return;
    }
    stage = 'USERINFO_FAILED';

    // Get user info from Google
    const userInfo = await GoogleCalendarService.getUserInfo(tokens.access_token);

    // Encrypt tokens before storage
    stage = 'TOKEN_ENCRYPT_FAILED';
    const encryptedAccessToken = encryptToken(tokens.access_token);
    const encryptedRefreshToken = tokens.refresh_token
      ? encryptToken(tokens.refresh_token)
      : null;

    const tokenExpiresAt = new Date(
      Date.now() + tokens.expires_in * 1000
    ).toISOString();

    // Upsert calendar connection
    stage = 'SAVE_FAILED';
    const { data: saved, error: upsertError } = await supabaseAdmin
      .from('calendar_connections')
      .upsert(
        {
          user_id: userId,
          provider: 'google',
          access_token: encryptedAccessToken,
          refresh_token: encryptedRefreshToken,
          token_expires_at: tokenExpiresAt,
          provider_account_id: userInfo.id,
          provider_email: userInfo.email,
          sync_enabled: true,
        },
        {
          onConflict: 'user_id,provider',
        }
      )
      .select('id')
      .single();

    if (upsertError || !saved) {
      console.error('[Calendar] Failed to save connection:', upsertError);
      reportCallbackFailure('google', 'SAVE_FAILED', true, { code: upsertError?.code });
      sendError('save_failed');
      return;
    }

    console.log(`[Calendar] Connected Google Calendar for user ${userId}`);

    // Trigger initial sync in background (don't wait for it)
    const connection: CalendarConnection = {
      id: (saved as { id: string }).id,
      user_id: userId,
      provider: 'google',
      provider_account_id: userInfo.id,
      provider_email: userInfo.email,
      access_token: encryptedAccessToken,
      refresh_token: encryptedRefreshToken,
      token_expires_at: tokenExpiresAt,
      sync_enabled: true,
      sync_token: null,
      last_synced_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    startInitialSync(connection);

    // Send success response
    sendSuccess('google', userInfo.email);
  } catch (error) {
    console.error('[Calendar] OAuth callback error:', error);
    reportCallbackFailure('google', stage, knownState, error instanceof OAuthExchangeError ? { provider_error: error.providerCode } : {});
    sendError('callback_failed');
  }
});

/**
 * GET /api/calendar/callback/microsoft
 * Handle Microsoft OAuth callback (PUBLIC - no auth required)
 * This is a browser redirect from Microsoft OAuth, not an API call
 */
calendarCallbackRouter.get('/callback/microsoft', async (req: Request, res: Response) => {
  const { code, state, error: oauthError, error_description } = req.query;
  const isWeb = returnsToWeb(req);

  // Helper to send response based on platform
  const sendError = (message: string) => {
    if (isWeb) {
      sendOAuthPage(res, (nonce) => generateOAuthErrorPage(message, nonce));
    } else {
      res.redirect(`summaryai://calendar/error?message=${encodeURIComponent(message)}`);
    }
  };

  const sendSuccess = (provider: string, email: string) => {
    if (isWeb) {
      sendOAuthPage(res, (nonce) => generateOAuthSuccessPage(provider, email, nonce));
    } else {
      res.redirect(`summaryai://calendar/connected?provider=${provider}&email=${encodeURIComponent(email)}`);
    }
  };

  // OAuth error handling
  if (oauthError) {
    console.error('[Calendar] Microsoft OAuth error:', oauthError, error_description);
    await reportProviderRefusal('microsoft', state, oauthError, error_description);
    sendError(providerRefusalCode(oauthError, error_description));
    return;
  }

  if (!code || !state) {
    reportCallbackFailure('microsoft', missingCallbackReason(code, state), false);
    sendError('missing_params');
    return;
  }

  // What the callback was doing when it threw, for the failure report.
  let stage = 'STATE_CHECK_FAILED';
  let knownState = false;
  try {
    // Parse and validate state
    const stateData = parseOAuthState(state as string);
    if (!stateData) {
      reportCallbackFailure('microsoft', 'STATE_UNREADABLE', false);
      sendError('invalid_state');
      return;
    }

    // Verify state exists in database and hasn't expired
    const { data: storedState, error: stateError } = await supabaseAdmin
      .from('oauth_states')
      .select('*')
      .eq('state', state)
      .single();

    if (stateError || !storedState) {
      console.error('[Calendar] Microsoft state not found or expired');
      const lookupFailed = !!stateError && stateError.code !== 'PGRST116';
      reportCallbackFailure('microsoft', lookupFailed ? 'STATE_LOOKUP_FAILED' : 'STATE_NOT_FOUND', false, { code: stateError?.code });
      sendError('invalid_state');
      return;
    }

    knownState = true;

    // Check expiry
    if (new Date(storedState.expires_at) < new Date()) {
      await supabaseAdmin.from('oauth_states').delete().eq('state', state);
      reportCallbackFailure('microsoft', 'STATE_EXPIRED', true);
      sendError('state_expired');
      return;
    }

    const userId = storedState.user_id;

    // Delete used state
    await supabaseAdmin.from('oauth_states').delete().eq('state', state);

    // Exchange code for tokens
    stage = 'TOKEN_EXCHANGE_FAILED';
    const tokens = await MicrosoftCalendarService.exchangeCode(code as string);
    stage = 'USERINFO_FAILED';

    // Get user info from Microsoft Graph
    const userInfo = await MicrosoftCalendarService.getUserInfo(tokens.access_token);

    // Get email (Microsoft can return it in different fields)
    const userEmail = userInfo.mail || userInfo.userPrincipalName;

    // Encrypt tokens before storage
    stage = 'TOKEN_ENCRYPT_FAILED';
    const encryptedAccessToken = encryptToken(tokens.access_token);
    const encryptedRefreshToken = tokens.refresh_token
      ? encryptToken(tokens.refresh_token)
      : null;

    const tokenExpiresAt = new Date(
      Date.now() + tokens.expires_in * 1000
    ).toISOString();

    // Upsert calendar connection
    stage = 'SAVE_FAILED';
    const { data: saved, error: upsertError } = await supabaseAdmin
      .from('calendar_connections')
      .upsert(
        {
          user_id: userId,
          provider: 'microsoft',
          access_token: encryptedAccessToken,
          refresh_token: encryptedRefreshToken,
          token_expires_at: tokenExpiresAt,
          provider_account_id: userInfo.id,
          provider_email: userEmail,
          sync_enabled: true,
        },
        {
          onConflict: 'user_id,provider',
        }
      )
      .select('id')
      .single();

    if (upsertError || !saved) {
      console.error('[Calendar] Failed to save Microsoft connection:', upsertError);
      reportCallbackFailure('microsoft', 'SAVE_FAILED', true, { code: upsertError?.code });
      sendError('save_failed');
      return;
    }

    console.log(`[Calendar] Connected Microsoft Calendar for user ${userId}`);

    // Trigger initial sync in background (don't wait for it)
    const connection: CalendarConnection = {
      id: (saved as { id: string }).id,
      user_id: userId,
      provider: 'microsoft',
      provider_account_id: userInfo.id,
      provider_email: userEmail,
      access_token: encryptedAccessToken,
      refresh_token: encryptedRefreshToken,
      token_expires_at: tokenExpiresAt,
      sync_enabled: true,
      sync_token: null,
      last_synced_at: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    };

    startInitialSync(connection);

    // Send success response
    sendSuccess('microsoft', userEmail);
  } catch (error) {
    console.error('[Calendar] Microsoft OAuth callback error:', error);
    reportCallbackFailure('microsoft', stage, knownState, error instanceof OAuthExchangeError ? { provider_error: error.providerCode } : {});
    sendError('callback_failed');
  }
});

/**
 * GET /api/calendar/connections
 * List connected calendars for the user. Reads calendars that were not read lately first, so the apps, which ask for this
 * before the list of meetings, show current meetings. sync_enabled false = the person has to connect this calendar again.
 * Allows guest access (returns empty list for unauthenticated users)
 */
router.get(
  '/connections',
  optionalAuth,
  asyncHandler(async (req: Request, res: Response) => {
    // Return empty list for guest users (not authenticated)
    if (!req.user) {
      res.json({ connections: [] });
      return;
    }

    const userId = req.user.id;
    await refreshStaleConnections(userId);

    const { data, error } = await supabaseAdmin
      .from('calendar_connections')
      .select('id, provider, provider_email, sync_enabled, last_synced_at, created_at')
      .eq('user_id', userId);

    if (error) {
      throw error;
    }

    const connections: CalendarConnectionResponse[] = (data || []).map((c) => ({
      id: c.id,
      provider: c.provider,
      provider_email: c.provider_email,
      sync_enabled: c.sync_enabled,
      last_synced_at: c.last_synced_at,
      created_at: c.created_at,
    }));

    res.json({ connections });
  })
);

/**
 * DELETE /api/calendar/connections/:provider
 * Disconnect a calendar provider
 */
router.delete(
  '/connections/:provider',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;
    const provider = req.params.provider;

    if (provider !== 'google' && provider !== 'microsoft') {
      throw Errors.badRequest('Invalid provider', undefined, 'CALENDAR_INVALID_PROVIDER');
    }

    // Get connection to revoke tokens
    const { data: connection } = await supabaseAdmin
      .from('calendar_connections')
      .select('access_token, refresh_token')
      .eq('user_id', userId)
      .eq('provider', provider)
      .single();

    if (connection) {
      // Revoke tokens if possible
      try {
        const accessToken = decryptToken(connection.access_token);
        if (provider === 'google') {
          await GoogleCalendarService.revokeToken(accessToken);
        } else if (provider === 'microsoft') {
          await MicrosoftCalendarService.revokeToken(accessToken);
        }
      } catch {
        // Token revocation is best-effort
      }
    }

    // First, get the connection ID to delete associated meetings
    const { data: connToDelete } = await supabaseAdmin
      .from('calendar_connections')
      .select('id')
      .eq('user_id', userId)
      .eq('provider', provider)
      .single();

    if (connToDelete) {
      // Delete all meetings that came from this calendar connection
      // This ensures user data is properly removed when they disconnect
      const { error: meetingsError, count } = await supabaseAdmin
        .from('meetings')
        .delete({ count: 'exact' })
        .eq('calendar_connection_id', connToDelete.id);

      if (meetingsError) {
        console.error(`[Calendar] Failed to delete meetings for connection ${connToDelete.id}:`, meetingsError);
      } else {
        console.log(`[Calendar] Deleted ${count} meetings from ${provider} calendar for user ${userId}`);
      }
    }

    // Also delete any calendar-sourced meetings for this user that might not have connection_id set
    // (handles legacy meetings created before connection tracking was added)
    const { error: legacyError, count: legacyCount } = await supabaseAdmin
      .from('meetings')
      .delete({ count: 'exact' })
      .eq('user_id', userId)
      .eq('source', 'calendar')
      .is('calendar_connection_id', null);

    if (!legacyError && legacyCount && legacyCount > 0) {
      console.log(`[Calendar] Deleted ${legacyCount} legacy calendar meetings for user ${userId}`);
    }

    // Delete connection
    const { error } = await supabaseAdmin
      .from('calendar_connections')
      .delete()
      .eq('user_id', userId)
      .eq('provider', provider);

    if (error) {
      throw error;
    }

    console.log(`[Calendar] Disconnected ${provider} for user ${userId}`);

    res.json({ ok: true });
  })
);

/**
 * POST /api/calendar/sync
 * Trigger calendar sync for all connected calendars
 */
router.post(
  '/sync',
  authenticate,
  asyncHandler(async (req: Request, res: Response) => {
    const userId = req.user!.id;

    // Also the ones that need a reconnect: an access that works again switches itself back on
    const { data: connections, error: connError } = await supabaseAdmin
      .from('calendar_connections')
      .select('*')
      .eq('user_id', userId);

    if (connError) {
      throw connError;
    }

    if (!connections || connections.length === 0) {
      res.json({ synced: 0, meetings_created: 0, meetings_updated: 0 });
      return;
    }

    let syncedCount = 0;
    let meetingsCreated = 0;
    let meetingsUpdated = 0;

    for (const connection of connections) {
      try {
        const result = await syncCalendarConnection(connection as CalendarConnection);
        syncedCount++;
        meetingsCreated += result.created;
        meetingsUpdated += result.updated;
      } catch (syncError) {
        await handleSyncFailure(connection as CalendarConnection, syncError);
      }
    }

    const response: CalendarSyncResponse = {
      synced: syncedCount,
      meetings_created: meetingsCreated,
      meetings_updated: meetingsUpdated,
    };

    res.json(response);
  })
);

/** An imported event that could not be saved: the user's meeting is missing and the bot will not join it. */
function reportMeetingWriteFailure(provider: string, code: string | undefined): void {
  console.error(`[Calendar] Failed to save an imported ${provider} meeting: ${code}`);
  reportAlert('calendar_sync_failed', 'MEETING_WRITE_FAILED', { provider, code });
}

/** Meetings change during the day; opening the app should not ask the provider every time. */
const STALE_AFTER_MS = 10 * 60_000;
/** A slow provider must not hold up the list: the read goes on and the next request shows it. */
const REFRESH_WAIT_MS = 4_000;
const lastAttempt = new Map<string, number>();

/** Reads the person's calendars that were not read in the last ten minutes. Never throws. */
async function refreshStaleConnections(userId: string): Promise<void> {
  const { data, error } = await supabaseAdmin.from('calendar_connections').select('*').eq('user_id', userId);
  if (error || !data) return;
  const now = Date.now();
  const recent = (at: string | number | null | undefined) => !!at && now - new Date(at).getTime() < STALE_AFTER_MS;
  const stale = (data as CalendarConnection[]).filter((c) => !recent(c.last_synced_at) && !recent(lastAttempt.get(c.id)));
  if (!stale.length) return;
  if (lastAttempt.size > 10_000) lastAttempt.clear();
  const reads = stale.map((c) => {
    lastAttempt.set(c.id, now);
    return syncCalendarConnection(c).then(() => undefined, (e) => handleSyncFailure(c, e));
  });
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(reads), new Promise<void>((r) => { timer = setTimeout(r, REFRESH_WAIT_MS); })]);
  clearTimeout(timer);
}

/** A calendar that could not be read. When only the person can fix it, the connection is marked so the apps say so. Never throws. */
async function handleSyncFailure(connection: CalendarConnection, err: unknown): Promise<void> {
  console.error(`[Calendar] Sync failed for connection ${connection.id}:`, err);
  const { provider } = connection;
  if (!needsReconnect(err)) {
    reportAlert('calendar_sync_failed', 'SYNC_ERROR', { provider });
    return;
  }
  if (!connection.sync_enabled) return; // already marked and reported
  reportAlert('calendar_sync_failed', 'RECONNECT_NEEDED', { provider });
  const { error } = await supabaseAdmin.from('calendar_connections').update({ sync_enabled: false }).eq('id', connection.id);
  if (error) console.error('[Calendar] Could not mark a broken connection:', error.code);
}

const syncsInFlight = new Map<string, Promise<{ created: number; updated: number }>>();

/**
 * Sync a single calendar connection (routes to appropriate provider). One run per connection at a time: the app can ask
 * for a sync while the first import is still running, and both would insert the same events.
 */
function syncCalendarConnection(
  connection: CalendarConnection
): Promise<{ created: number; updated: number }> {
  let run = syncsInFlight.get(connection.id);
  if (!run) {
    const sync = connection.provider === 'microsoft' ? syncMicrosoftCalendarConnection : syncGoogleCalendarConnection;
    run = sync(connection).finally(() => syncsInFlight.delete(connection.id));
    syncsInFlight.set(connection.id, run);
  }
  return run;
}

/**
 * Sync a Google calendar connection
 */
async function syncGoogleCalendarConnection(
  connection: CalendarConnection
): Promise<{ created: number; updated: number }> {
  let accessToken = decryptToken(connection.access_token);
  let connectionUpdates: Partial<CalendarConnection> = {};

  // Check if token needs refresh
  if (new Date(connection.token_expires_at) < new Date()) {
    if (!connection.refresh_token) {
      throw new ReconnectNeededError('Token expired and no refresh token available');
    }

    const refreshToken = decryptToken(connection.refresh_token);
    const newTokens = await GoogleCalendarService.refreshToken(refreshToken);

    accessToken = newTokens.access_token;
    connectionUpdates = {
      access_token: encryptToken(newTokens.access_token),
      token_expires_at: new Date(Date.now() + newTokens.expires_in * 1000).toISOString(),
    };
  }

  // Fetch events (next 14 days)
  const events = await GoogleCalendarService.getUpcomingEvents(accessToken, 14);

  let created = 0;
  let updated = 0;

  // Process events
  for (const event of events) {
    const joinUrl = extractMeetingUrl(event);

    // Skip events without video meeting URLs
    if (!joinUrl) continue;

    const platform = detectPlatformFromUrl(joinUrl);
    const scheduledStart = event.start.dateTime || event.start.date;
    const scheduledEnd = event.end?.dateTime || event.end?.date;

    if (!scheduledStart) continue;

    // Check if meeting already exists
    const { data: existing } = await supabaseAdmin
      .from('meetings')
      .select('id, calendar_event_etag')
      .eq('user_id', connection.user_id)
      .eq('calendar_event_id', event.id)
      .limit(1)
      .maybeSingle();

    // Generate a generic title based on platform and date/time
    // We do NOT store Google Calendar event titles to ensure data segregation
    // per Google's OAuth verification requirements
    const meetingDate = new Date(scheduledStart);
    const genericTitle = `${platform.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase())} Meeting - ${meetingDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;

    if (existing) {
      // Update if etag changed
      if (existing.calendar_event_etag !== event.etag) {
        await supabaseAdmin
          .from('meetings')
          .update({
            // Use generic title, NOT Google Calendar title (data segregation)
            title: genericTitle,
            // Do NOT store description from Google Calendar
            description: null,
            platform,
            join_url: joinUrl,
            scheduled_start: scheduledStart,
            scheduled_end: scheduledEnd || null,
            timezone: event.start.timeZone || 'UTC',
            calendar_event_etag: event.etag,
          })
          .eq('id', existing.id);
        updated++;
      }
    } else {
      // Create new meeting
      const { error: insertError } = await supabaseAdmin.from('meetings').insert({
        user_id: connection.user_id,
        source: 'calendar',
        calendar_connection_id: connection.id,
        calendar_event_id: event.id,
        calendar_event_etag: event.etag,
        // Use generic title, NOT Google Calendar title (data segregation)
        title: genericTitle,
        // Do NOT store description from Google Calendar
        description: null,
        platform,
        join_url: joinUrl,
        scheduled_start: scheduledStart,
        scheduled_end: scheduledEnd || null,
        timezone: event.start.timeZone || 'UTC',
        auto_join: false,
        status: 'scheduled',
      });
      if (insertError) reportMeetingWriteFailure(connection.provider, insertError.code);
      else created++;
    }
  }

  // Update connection with sync timestamp and any token updates
  await supabaseAdmin
    .from('calendar_connections')
    .update({
      ...connectionUpdates,
      sync_enabled: true,
      last_synced_at: new Date().toISOString(),
    })
    .eq('id', connection.id);

  console.log(
    `[Calendar] Synced Google connection ${connection.id}: ${created} created, ${updated} updated`
  );

  return { created, updated };
}

/**
 * Sync a Microsoft calendar connection
 */
async function syncMicrosoftCalendarConnection(
  connection: CalendarConnection
): Promise<{ created: number; updated: number }> {
  let accessToken = decryptToken(connection.access_token);
  let connectionUpdates: Partial<CalendarConnection> = {};

  // Check if token needs refresh
  if (new Date(connection.token_expires_at) < new Date()) {
    if (!connection.refresh_token) {
      throw new ReconnectNeededError('Token expired and no refresh token available');
    }

    const refreshToken = decryptToken(connection.refresh_token);
    const newTokens = await MicrosoftCalendarService.refreshToken(refreshToken);

    accessToken = newTokens.access_token;
    connectionUpdates = {
      access_token: encryptToken(newTokens.access_token),
      token_expires_at: new Date(Date.now() + newTokens.expires_in * 1000).toISOString(),
    };

    // Microsoft may return a new refresh token
    if (newTokens.refresh_token) {
      connectionUpdates.refresh_token = encryptToken(newTokens.refresh_token);
    }
  }

  // Fetch events (next 14 days)
  const events = await MicrosoftCalendarService.getUpcomingEvents(accessToken, 14);

  let created = 0;
  let updated = 0;

  // Process events
  for (const event of events) {
    const joinUrl = extractMicrosoftMeetingUrl(event);

    // Skip events without video meeting URLs
    if (!joinUrl) continue;

    const platform = detectMicrosoftPlatformFromUrl(joinUrl);
    const scheduledStart = event.start.dateTime;
    const scheduledEnd = event.end?.dateTime;

    if (!scheduledStart) continue;

    // Check if meeting already exists (use changeKey as etag equivalent)
    const { data: existing } = await supabaseAdmin
      .from('meetings')
      .select('id, calendar_event_etag')
      .eq('user_id', connection.user_id)
      .eq('calendar_event_id', event.id)
      .limit(1)
      .maybeSingle();

    // Generate a generic title based on platform and date/time
    // We do NOT store Microsoft Calendar event subjects to ensure data segregation
    // This is applied consistently across all calendar providers
    const meetingDate = new Date(scheduledStart);
    const genericTitle = `${platform.replace('_', ' ').replace(/\b\w/g, l => l.toUpperCase())} Meeting - ${meetingDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;

    if (existing) {
      // Update if changeKey changed
      if (existing.calendar_event_etag !== event.changeKey) {
        await supabaseAdmin
          .from('meetings')
          .update({
            // Use generic title, NOT Microsoft Calendar subject (data segregation)
            title: genericTitle,
            // Do NOT store description from Microsoft Calendar
            description: null,
            platform,
            join_url: joinUrl,
            scheduled_start: scheduledStart,
            scheduled_end: scheduledEnd || null,
            timezone: event.start.timeZone || 'UTC',
            calendar_event_etag: event.changeKey,
          })
          .eq('id', existing.id);
        updated++;
      }
    } else {
      // Create new meeting
      const { error: insertError } = await supabaseAdmin.from('meetings').insert({
        user_id: connection.user_id,
        source: 'calendar',
        calendar_connection_id: connection.id,
        calendar_event_id: event.id,
        calendar_event_etag: event.changeKey,
        // Use generic title, NOT Microsoft Calendar subject (data segregation)
        title: genericTitle,
        // Do NOT store description from Microsoft Calendar
        description: null,
        platform,
        join_url: joinUrl,
        scheduled_start: scheduledStart,
        scheduled_end: scheduledEnd || null,
        timezone: event.start.timeZone || 'UTC',
        auto_join: false,
        status: 'scheduled',
      });
      if (insertError) reportMeetingWriteFailure(connection.provider, insertError.code);
      else created++;
    }
  }

  // Update connection with sync timestamp and any token updates
  await supabaseAdmin
    .from('calendar_connections')
    .update({
      ...connectionUpdates,
      sync_enabled: true,
      last_synced_at: new Date().toISOString(),
    })
    .eq('id', connection.id);

  console.log(
    `[Calendar] Synced Microsoft connection ${connection.id}: ${created} created, ${updated} updated`
  );

  return { created, updated };
}

export default router;
