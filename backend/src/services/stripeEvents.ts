/**
 * Stripe subscription events for Meeting Mind (web checkout). Moved out of routes/webhooks.ts so it can be tested alone.
 *
 * One Stripe account serves every app (VibeBuild, ScribeAI, ReadAloud, TidyMail, ...), and this endpoint receives every
 * app's events. The same person can be one Stripe customer for several apps, and other apps also put a user id in
 * metadata, so neither the customer nor metadata.user_id says the event is Meeting Mind's. An event is Meeting Mind's only
 * when its price is on Meeting Mind's product (or is one of its configured prices), or (checkout) when Meeting Mind's own
 * checkout marked it with metadata.app = 'meetingmind'. Everything else answers 200, is logged as other_app, raises no
 * alert, and changes nothing, except that a cancellation may still end a profile that holds that exact subscription.
 */
import Stripe from 'stripe';
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';
import { alertPaymentFailure } from './alertingService.js';

/** "Meeting Mind Pro" in the live Stripe account: $4.89 weekly, $10.49 monthly, $48.99 yearly (read 2026-12-15). */
export const MEETINGMIND_PRODUCT = 'prod_Tp1rJYoyBNPUsv';
/** metadata.app that Meeting Mind's own checkout (routes/subscriptions.ts) puts on its sessions and subscriptions. */
export const MEETINGMIND_APP = 'meetingmind';

type PlanType = 'weekly' | 'monthly' | 'yearly';
type PriceLike = string | { id?: string | null; product?: string | { id?: string | null } | null; recurring?: { interval?: string | null } | null } | null | undefined;
type ItemLike = { price?: PriceLike } | null | undefined;

/** Meeting Mind product ids: the one above plus any in STRIPE_MEETINGMIND_PRODUCTS (comma separated), read per call. */
export function meetingMindProducts(env: Record<string, string | undefined> = process.env): Set<string> {
  const extra = String(env.STRIPE_MEETINGMIND_PRODUCTS ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return new Set([MEETINGMIND_PRODUCT, ...extra]);
}

/** Configured price id -> plan (read per call so tests and config changes apply). */
function configuredPrices(): Map<string, PlanType> {
  const m = new Map<string, PlanType>();
  if (config.STRIPE_PRICE_WEEKLY) m.set(config.STRIPE_PRICE_WEEKLY, 'weekly');
  if (config.STRIPE_PRICE_MONTHLY) m.set(config.STRIPE_PRICE_MONTHLY, 'monthly');
  if (config.STRIPE_PRICE_YEARLY) m.set(config.STRIPE_PRICE_YEARLY, 'yearly');
  return m;
}

const priceIdOf = (p: PriceLike): string | null => (typeof p === 'string' ? p : p?.id ?? null);
const productOf = (p: PriceLike): string | null => {
  if (!p || typeof p === 'string') return null;
  return typeof p.product === 'string' ? p.product : p.product?.id ?? null;
};
const INTERVAL_PLAN: Record<string, PlanType> = { week: 'weekly', month: 'monthly', year: 'yearly' };

/**
 * The Meeting Mind plan of the first Meeting Mind item, or null when no item is Meeting Mind's (unknown price: no change).
 * A configured price names its plan; another price on Meeting Mind's own product is read by its interval (that product
 * sells exactly one price per interval). A price that is not Meeting Mind's is never read.
 */
export function meetingMindPlanOfItems(items: ItemLike[] | null | undefined): PlanType | null {
  const prices = configuredPrices();
  const products = meetingMindProducts();
  for (const it of items ?? []) {
    const id = priceIdOf(it?.price);
    if (id && prices.has(id)) return prices.get(id)!;
    const product = productOf(it?.price);
    if (product && products.has(product)) {
      const interval = typeof it?.price === 'object' ? it?.price?.recurring?.interval : null;
      return (interval && INTERVAL_PLAN[interval]) || 'monthly';
    }
  }
  return null;
}

export const isMeetingMindSubscription = (sub: Stripe.Subscription | null | undefined): boolean =>
  meetingMindPlanOfItems((sub?.items?.data ?? []) as ItemLike[]) !== null;

const isMeetingMindInvoice = (inv: Stripe.Invoice): boolean =>
  meetingMindPlanOfItems((inv.lines?.data ?? []) as ItemLike[]) !== null;

/** The slice of the Stripe client used here, so tests can pass a fake. */
export interface StripeLike {
  subscriptions: { retrieve(id: string): Promise<Stripe.Subscription> };
  checkout: { sessions: { listLineItems(id: string, params?: { limit?: number }): Promise<{ data: ItemLike[] }> } };
}

/** Plan a checkout bought, or null when it is not Meeting Mind's. Throws on Stripe trouble (route answers 5xx, Stripe retries). */
async function checkoutPlan(session: Stripe.Checkout.Session, stripe: StripeLike | null): Promise<PlanType | null> {
  const fromEmbedded = meetingMindPlanOfItems(session.line_items?.data as ItemLike[] | undefined);
  if (fromEmbedded) return fromEmbedded;
  if (session.metadata?.app === MEETINGMIND_APP) {
    const p = session.metadata?.plan_type;
    return p === 'weekly' || p === 'monthly' || p === 'yearly' ? p : 'monthly';
  }
  if (!stripe || !session.id) return null;
  const list = await stripe.checkout.sessions.listLineItems(session.id, { limit: 20 });
  return meetingMindPlanOfItems(list?.data ?? []);
}

/** Whether a verified event is Meeting Mind's. Decides what is stored and what is applied. */
export async function isMeetingMindEvent(event: Stripe.Event, stripe: StripeLike | null): Promise<boolean> {
  const obj = event.data.object as unknown;
  switch (event.type) {
    case 'checkout.session.completed':
      return (await checkoutPlan(obj as Stripe.Checkout.Session, stripe)) !== null;
    case 'customer.subscription.created':
    case 'customer.subscription.updated':
    case 'customer.subscription.deleted':
      return isMeetingMindSubscription(obj as Stripe.Subscription);
    case 'invoice.paid':
    case 'invoice.payment_failed':
      return isMeetingMindInvoice(obj as Stripe.Invoice);
    default:
      return false;
  }
}

/** Another app's event: routine, logged at info, never an alert. */
export function logOtherApp(type: string, subject: string | null | undefined): void {
  console.log(`[Stripe Webhook] ${String(type).slice(0, 60)} ignored: other_app (${subject ?? 'no id'})`);
}

const REVOKING = new Set(['canceled', 'unpaid', 'incomplete_expired', 'paused']);

/** Apply a verified event. `own` comes from isMeetingMindEvent. */
export async function applyStripeEvent(event: Stripe.Event, own: boolean, stripe: StripeLike | null): Promise<'applied' | 'other_app'> {
  const obj = event.data.object as unknown;
  switch (event.type) {
    case 'checkout.session.completed': {
      if (!own) break;
      await handleCheckoutCompleted(obj as Stripe.Checkout.Session, stripe);
      return 'applied';
    }
    case 'customer.subscription.created':
    case 'customer.subscription.updated': {
      const sub = obj as Stripe.Subscription;
      if (own) {
        await handleSubscriptionUpdated(sub);
        return 'applied';
      }
      // Not a Meeting Mind price: only ending access on a profile that already holds this subscription is applied.
      if (REVOKING.has(sub.status) && (await endHeldSubscription(sub))) return 'applied';
      break;
    }
    case 'customer.subscription.deleted': {
      // Matched by subscription id only, so another app's cancellation can only end a profile that holds it.
      if (await endHeldSubscription(obj as Stripe.Subscription)) return 'applied';
      break;
    }
    case 'invoice.paid': {
      if (!own) break;
      await handleInvoicePaid(obj as Stripe.Invoice);
      return 'applied';
    }
    case 'invoice.payment_failed': {
      if (!own) break;
      await handleInvoicePaymentFailed(obj as Stripe.Invoice);
      return 'applied';
    }
    default:
      console.log(`[Stripe Webhook] Unhandled event type: ${event.type}`);
      return 'other_app';
  }
  logOtherApp(event.type, (obj as { id?: string })?.id);
  return 'other_app';
}

/**
 * Handle checkout.session.completed event (Meeting Mind's own checkout only)
 */
async function handleCheckoutCompleted(session: Stripe.Checkout.Session, stripe: StripeLike | null): Promise<void> {
  const userId = session.metadata?.user_id;
  const planType = await checkoutPlan(session, stripe);

  if (!userId) {
    console.error('[Stripe Webhook] No user_id in checkout session metadata');
    return;
  }

  console.log(`[Stripe Webhook] Checkout completed for user ${userId}, plan: ${planType}, subscription: ${session.subscription}`);

  // Get the subscription to check its actual status (trialing vs active)
  let subscriptionStatus = 'active';
  let expiresAt: string | null = null;

  if (stripe && session.subscription) {
    try {
      const subscription = await stripe.subscriptions.retrieve(session.subscription as string);
      subscriptionStatus = subscription.status === 'trialing' ? 'trialing' : 'active';
      expiresAt = subscription.current_period_end
        ? new Date(subscription.current_period_end * 1000).toISOString()
        : null;
      console.log(`[Stripe Webhook] Subscription status: ${subscription.status}, trial_end: ${subscription.trial_end}`);
    } catch (err) {
      console.error('[Stripe Webhook] Failed to fetch subscription:', err);
    }
  }

  await supabaseAdmin
    .from('profiles')
    .update({
      subscription_status: subscriptionStatus,
      subscription_provider: 'stripe',
      subscription_plan: planType || null,
      subscription_expires_at: expiresAt,
      stripe_customer_id: session.customer as string,
      stripe_subscription_id: session.subscription as string,
      subscribed_at: new Date().toISOString(),
    })
    .eq('id', userId);

  console.log(`[Stripe Webhook] Updated subscription for user ${userId}, status: ${subscriptionStatus}, plan: ${planType}`);
}

/**
 * Handle customer.subscription.created/updated events (Meeting Mind's own subscriptions only)
 */
async function handleSubscriptionUpdated(subscription: Stripe.Subscription): Promise<void> {
  const userId = subscription.metadata?.user_id;

  if (!userId) {
    // Try to find user by stripe_customer_id
    const { data: profile } = await supabaseAdmin
      .from('profiles')
      .select('id')
      .eq('stripe_customer_id', subscription.customer as string)
      .single();

    if (!profile) {
      console.error('[Stripe Webhook] No user found for subscription:', subscription.id);
      return;
    }

    await updateSubscriptionStatus(profile.id, subscription);
  } else {
    await updateSubscriptionStatus(userId, subscription);
  }
}

async function updateSubscriptionStatus(userId: string, subscription: Stripe.Subscription): Promise<void> {
  let status: string;
  switch (subscription.status) {
    case 'active':
      status = 'active';
      break;
    case 'trialing':
      status = 'trialing';
      break;
    case 'past_due':
      status = 'past_due';
      break;
    case 'canceled':
    case 'unpaid':
      status = 'canceled';
      break;
    default:
      status = 'free';
  }

  // The plan comes from the Meeting Mind price itself (a configured price, or the interval of a price on its own product).
  const planType = meetingMindPlanOfItems(subscription.items?.data as ItemLike[]);

  const currentPeriodEnd = subscription.current_period_end
    ? new Date(subscription.current_period_end * 1000).toISOString()
    : null;

  await supabaseAdmin
    .from('profiles')
    .update({
      subscription_status: status,
      subscription_provider: 'stripe',
      subscription_plan: planType,
      subscription_expires_at: currentPeriodEnd,
      stripe_subscription_id: subscription.id,
    })
    .eq('id', userId);

  console.log(`[Stripe Webhook] Updated subscription status to ${status}, plan: ${planType} for user ${userId}`);
}

/** End a profile that holds exactly this subscription. False (and nothing written) when none does. */
async function endHeldSubscription(subscription: Stripe.Subscription): Promise<boolean> {
  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('stripe_subscription_id', subscription.id)
    .maybeSingle();

  if (!profile) return false;

  await supabaseAdmin
    .from('profiles')
    .update({
      subscription_status: 'canceled',
      // Keep the expiration date so user can use until end of period
      subscription_expires_at: subscription.current_period_end
        ? new Date(subscription.current_period_end * 1000).toISOString()
        : new Date().toISOString(),
    })
    .eq('id', profile.id);

  console.log(`[Stripe Webhook] Subscription canceled for user ${profile.id}`);
  return true;
}

async function handleInvoicePaid(invoice: Stripe.Invoice): Promise<void> {
  if (!invoice.subscription) return;

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id')
    .eq('stripe_subscription_id', invoice.subscription as string)
    .single();

  if (!profile) {
    console.log('[Stripe Webhook] No user found for invoice, might be new subscription');
    return;
  }

  await supabaseAdmin
    .from('profiles')
    .update({ subscription_status: 'active' })
    .eq('id', profile.id);

  console.log(`[Stripe Webhook] Invoice paid, subscription active for user ${profile.id}`);
}

async function handleInvoicePaymentFailed(invoice: Stripe.Invoice): Promise<void> {
  if (!invoice.subscription) return;

  const { data: profile } = await supabaseAdmin
    .from('profiles')
    .select('id, email')
    .eq('stripe_subscription_id', invoice.subscription as string)
    .single();

  if (!profile) {
    console.error('[Stripe Webhook] No user found for failed invoice');
    // A Meeting Mind invoice with no matching profile: the owner should know.
    await alertPaymentFailure('unknown', invoice.customer_email || null, invoice.amount_due || 0, 'No user found for subscription');
    return;
  }

  await supabaseAdmin
    .from('profiles')
    .update({ subscription_status: 'past_due' })
    .eq('id', profile.id);

  await alertPaymentFailure(
    profile.id,
    profile.email || invoice.customer_email || null,
    invoice.amount_due || 0,
    invoice.last_finalization_error?.message || 'Payment declined'
  );

  console.log(`[Stripe Webhook] Payment failed, subscription past_due for user ${profile.id}`);
}
