/**
 * The paid bot plan: more meeting-bot minutes a month, bought as a Google Play subscription.
 *
 * Who is paid is decided here, from Google's own answer about a purchase token, never from what the app says. The app sends
 * the token after a purchase (and again when it finds one the server does not know). Google is asked again when the paid time
 * runs out (renewed or ended?) and at least once a day while the plan is used (refunds), so no push messages are needed.
 *
 * A token belongs to one account: the hash the app puts on the purchase must be this account's, and the same token is never
 * accepted for a second account. A purchase without a hash (bought in an app version from before this) goes to the first
 * account that sends it.
 *
 * Storage: bot_plan_purchases (migration 044). Without that table nobody has the plan and everything else works as before.
 */
import { createHash } from 'node:crypto';
import { supabaseAdmin } from '../lib/supabase.js';
import { reportAlert } from '../lib/alerts.js';
import { AppError } from '../middleware/errorHandler.js';
import { acknowledgeSubscription, getSubscriptionPurchase, type SubscriptionPurchaseV2 } from './googlePlayBilling.js';
import { trackBotStep } from './botEvents.js';
import { recordOfferStarted } from './winbackOffer.js';

/** The product offered: monthly. */
export const PLAN_PRODUCT_ID = 'monthly';
/** Products that give the plan. The last two are not offered any more but can still be held. */
export const PLAN_PRODUCTS: readonly string[] = [PLAN_PRODUCT_ID, 'yearly', 'meetingmindproweekly'];

const LIVE_STATES = new Set(['SUBSCRIPTION_STATE_ACTIVE', 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD', 'SUBSCRIPTION_STATE_CANCELED']);
const RECHECK_MS = 24 * 3_600_000;
/** When Google cannot be asked, a paid account keeps the plan this long after its last known end. */
export const UNCHECKED_GRACE_MS = 3 * 24 * 3_600_000;
/** A bot join must not hang on Google. */
const PLAY_TIMEOUT_MS = 6_000;

interface PlanRow {
  user_id: string;
  product_id: string;
  purchase_token: string;
  state: string;
  expires_at: string;
  checked_at: string;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

function tableMissing(e: { code?: string; message?: string }): boolean {
  return e.code === '42P01' || e.code === 'PGRST205';
}

async function askPlay(token: string): Promise<SubscriptionPurchaseV2> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Google Play did not answer in time')), PLAY_TIMEOUT_MS);
  });
  try { return await Promise.race([getSubscriptionPurchase(token), timeout]); }
  finally { clearTimeout(timer); }
}

const isLive = (state: string | undefined, expiresAt: string | undefined, now: Date): boolean =>
  LIVE_STATES.has(state ?? '') && Date.parse(expiresAt ?? '') > now.getTime();

const planLine = (p: SubscriptionPurchaseV2, productId?: string) =>
  p.lineItems?.find((l) => (productId ? l.productId === productId : PLAN_PRODUCTS.includes(l.productId)));

async function readRow(userId: string): Promise<PlanRow | null> {
  const { data, error } = await supabaseAdmin
    .from('bot_plan_purchases')
    .select('user_id, product_id, purchase_token, state, expires_at, checked_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (!error) return data as PlanRow | null;
  if (tableMissing(error)) return null;
  throw new Error(`bot_plan_purchases lookup failed: ${error.message ?? error.code ?? 'unknown'}`);
}

/** Whether this account has a paid plan right now. Throws when the database cannot answer. */
export async function hasVerifiedPlan(userId: string, now: Date = new Date()): Promise<boolean> {
  const row = await readRow(userId);
  if (!row) return false;
  if (now.getTime() - Date.parse(row.checked_at) < RECHECK_MS) {
    if (isLive(row.state, row.expires_at, now)) return true;
    // Google already said it is over. One that comes back sooner is sent again by the app.
    if (!LIVE_STATES.has(row.state)) return false;
  }

  let fresh: { state: string; expires_at: string };
  try {
    const info = await askPlay(row.purchase_token);
    fresh = { state: info.subscriptionState ?? 'SUBSCRIPTION_STATE_UNSPECIFIED', expires_at: planLine(info)?.expiryTime ?? row.expires_at };
  } catch (e) {
    const status = Number((e as { response?: { status?: number } })?.response?.status);
    if (status === 404 || status === 410) {
      // Google no longer knows the purchase: it ended long ago.
      fresh = { state: 'SUBSCRIPTION_STATE_EXPIRED', expires_at: row.expires_at };
    } else {
      console.error('[BotPlan] could not re-check a purchase with Google Play');
      reportAlert('play_billing', 'PLAN_RECHECK_FAILED', {}, 60 * 60_000);
      return LIVE_STATES.has(row.state) && Date.parse(row.expires_at) + UNCHECKED_GRACE_MS > now.getTime();
    }
  }
  const { error } = await supabaseAdmin
    .from('bot_plan_purchases')
    .update({ ...fresh, checked_at: now.toISOString() })
    .eq('user_id', userId);
  if (error) console.error('[BotPlan] could not store a re-checked purchase:', error.code);
  return isLive(fresh.state, fresh.expires_at, now);
}

const refused = () => new AppError(400, 'BOT_PLAN_PURCHASE_INVALID', 'That purchase cannot be used.');
const otherAccount = () => new AppError(409, 'BOT_PLAN_OTHER_ACCOUNT', 'That subscription belongs to another account.');
const notStored = () => new AppError(503, 'BOT_PLAN_NOT_CONFIRMED', 'The purchase could not be confirmed yet. Try again.');

/** Checks a purchase with Google and gives this account the plan. Throws an AppError when it cannot. */
export async function verifyPlanPurchase(userId: string, token: string, productId: string, now: Date = new Date()): Promise<void> {
  if (!PLAN_PRODUCTS.includes(productId) || token.length < 20 || token.length > 4096) throw refused();

  let info: SubscriptionPurchaseV2;
  try { info = await askPlay(token); }
  catch (e) {
    const status = Number((e as { response?: { status?: number } })?.response?.status);
    if (status === 400 || status === 404 || status === 410) throw refused();
    console.error('[BotPlan] could not check a purchase with Google Play');
    reportAlert('play_billing', 'PLAN_VERIFY_FAILED', {}, 60 * 60_000);
    throw notStored();
  }

  const line = planLine(info, productId);
  if (!line?.expiryTime || !isLive(info.subscriptionState, line.expiryTime, now)) throw refused();
  const boundTo = info.externalAccountIdentifiers?.obfuscatedExternalAccountId;
  if (boundTo && boundTo !== sha256(userId)) throw otherAccount();

  const tokenHash = sha256(token);
  const owner = async (): Promise<string | null> => {
    const { data, error } = await supabaseAdmin.from('bot_plan_purchases').select('user_id').eq('token_hash', tokenHash).maybeSingle();
    if (error) throw notStored();
    return (data as { user_id: string } | null)?.user_id ?? null;
  };
  const ownedBy = await owner();
  if (ownedBy && ownedBy !== userId) throw otherAccount();

  const row = {
    product_id: productId, token_hash: tokenHash, purchase_token: token, state: info.subscriptionState!,
    expires_at: new Date(line.expiryTime).toISOString(), checked_at: now.toISOString(),
  };
  const existing = await readRow(userId);
  const { error } = existing
    ? await supabaseAdmin.from('bot_plan_purchases').update(row).eq('user_id', userId)
    : await supabaseAdmin.from('bot_plan_purchases').insert({ user_id: userId, ...row });
  if (error) {
    // Two requests at once: the unique token or the account's one row is already there.
    const winner = error.code === '23505' ? await owner() : undefined;
    if (winner && winner !== userId) throw otherAccount();
    if (winner !== userId) {
      console.error('[BotPlan] could not store a verified purchase:', error.code);
      reportAlert('play_billing', 'PLAN_STORE_FAILED', { code: error.code ?? 'unknown' }, 60 * 60_000);
      throw notStored();
    }
    return;
  }

  if (info.acknowledgementState === 'ACKNOWLEDGEMENT_STATE_PENDING') {
    // Google refunds a subscription nobody acknowledges within 3 days. The app acknowledges too.
    await acknowledgeSubscription(productId, token).catch(() => reportAlert('play_billing', 'ACKNOWLEDGE_FAILED'));
  }
  if (!ownedBy) {
    await trackBotStep('bot_plan_step', 'bought', userId, { product: productId, ...(info.testPurchase ? { test: true } : {}) });
    // Bought with the win-back offer: from Google's own answer, not the app's.
    if (line.offerDetails?.offerId) await recordOfferStarted(userId, productId, line.offerDetails.offerId, now);
  }
}
