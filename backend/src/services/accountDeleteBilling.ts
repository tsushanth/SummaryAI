/**
 * Billing check in front of DELETE /api/users/account.
 *
 * The account purge does not cancel a Stripe subscription, and it deletes the profile row that links the user to the Stripe
 * customer, so after it the user would keep being charged with no way to reach the billing portal. Deletion is therefore
 * refused while Stripe can still charge. Google Play subscriptions are not checked: the store owns them and the user can
 * cancel there without an account.
 *
 * Stripe itself is asked whenever the profile has a Stripe id, because the stored status can be stale (missed webhook) and
 * does not say whether the subscription is already set to end. If the answer cannot be had, the result is 'unknown', never
 * 'clear'.
 */
import Stripe from 'stripe';
import { supabaseAdmin } from '../lib/supabase.js';
import { config } from '../config/index.js';

export type DeleteBillingResult = 'clear' | 'stripe_active' | 'unknown';

export interface BillingProfile {
  subscription_status: string | null;
  subscription_provider: string | null;
  stripe_customer_id: string | null;
  stripe_subscription_id: string | null;
}

export type StripeSubscriptionInfo = Pick<
  Stripe.Subscription,
  'status' | 'cancel_at_period_end' | 'cancel_at' | 'current_period_end'
>;

export interface DeleteBillingDeps {
  /** null = no profile row (for example a purge that is being resumed after its rows were deleted). Throws on a read error. */
  readProfile(userId: string): Promise<BillingProfile | null>;
  /** null = Stripe is not configured. The calls throw on any Stripe error. */
  stripe: {
    listForCustomer(customerId: string): Promise<StripeSubscriptionInfo[]>;
    get(subscriptionId: string): Promise<StripeSubscriptionInfo>;
  } | null;
}

const BILLABLE_STATUSES = ['active', 'trialing', 'past_due'];

/** True when Stripe would still take money for this subscription without the user doing anything. */
export function canStillCharge(sub: StripeSubscriptionInfo): boolean {
  if (sub.status === 'past_due') return true; // the open invoice is still being retried, even if already cancelled
  if (sub.status !== 'active' && sub.status !== 'trialing') return false;
  if (sub.cancel_at_period_end) return false;
  return !(sub.cancel_at && sub.cancel_at <= sub.current_period_end);
}

function storedStatusIsBillable(profile: BillingProfile): boolean {
  return profile.subscription_provider === 'stripe' && BILLABLE_STATUSES.includes(profile.subscription_status ?? '');
}

function isMissingInStripe(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'resource_missing';
}

export async function checkDeleteBilling(userId: string, deps: DeleteBillingDeps): Promise<DeleteBillingResult> {
  let profile: BillingProfile | null;
  try {
    profile = await deps.readProfile(userId);
  } catch {
    console.error('[Users] Delete account: could not read the billing profile');
    return 'unknown';
  }
  if (!profile) return 'clear';

  const fromStored = (): DeleteBillingResult => (storedStatusIsBillable(profile) ? 'stripe_active' : 'clear');
  const { stripe_customer_id: customerId, stripe_subscription_id: subscriptionId } = profile;
  if (!deps.stripe || (!customerId && !subscriptionId)) return fromStored();

  try {
    const subs = customerId
      ? await deps.stripe.listForCustomer(customerId)
      : [await deps.stripe.get(subscriptionId as string)];
    return subs.some(canStillCharge) ? 'stripe_active' : 'clear';
  } catch (err) {
    if (isMissingInStripe(err)) return fromStored();
    console.error('[Users] Delete account: Stripe check failed:', (err as { type?: string } | null)?.type ?? 'unknown');
    return 'unknown';
  }
}

export function createDeleteBillingDeps(): DeleteBillingDeps {
  const client = config.STRIPE_SECRET_KEY
    ? new Stripe(config.STRIPE_SECRET_KEY, { apiVersion: '2025-02-24.acacia', timeout: 8000, maxNetworkRetries: 1 })
    : null;
  return {
    async readProfile(userId) {
      const { data, error } = await supabaseAdmin
        .from('profiles')
        .select('subscription_status, subscription_provider, stripe_customer_id, stripe_subscription_id')
        .eq('id', userId)
        .maybeSingle();
      if (error) throw new Error('profile read failed');
      return data as BillingProfile | null;
    },
    stripe: client && {
      // Without a status filter Stripe leaves out cancelled subscriptions, which cannot charge.
      listForCustomer: async (customer) => (await client.subscriptions.list({ customer, limit: 100 })).data,
      get: (id) => client.subscriptions.retrieve(id),
    },
  };
}
