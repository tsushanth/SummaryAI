/**
 * Pure helpers for the web "Delete account" flow. Only imports other dependency-free lib files (with the .ts
 * extension), so node can load this file directly (see scripts/accountDelete.test.mjs).
 */
import { hasStripeSubscription } from './billing.ts';
import type { BillingStatus } from './billing.ts';

/** The user must type this exactly before the delete button is enabled. */
export const DELETE_CONFIRM_WORD = 'DELETE';

export function isDeleteConfirmed(input: string | null | undefined): boolean {
  return typeof input === 'string' && input.trim() === DELETE_CONFIRM_WORD;
}

/** Store subscriptions (Google Play / App Store) in which the store may still charge. */
const STORE_BILLABLE_STATUSES = ['active', 'trialing', 'past_due'];

export type DeleteAccountGate =
  /** Billing status not known yet: the delete button stays disabled. */
  | { state: 'checking'; canDelete: false; message: string }
  /** Billing status could not be read: never treated as "no subscription". */
  | { state: 'check_failed'; canDelete: false; message: string }
  /** A Stripe subscription that can still charge: must be cancelled first (the purge does not cancel it). */
  | { state: 'stripe_subscription'; canDelete: false; message: string }
  /** Deletion allowed. `storeNotice` is set when a Play / App Store subscription would be left running. */
  | { state: 'allowed'; canDelete: true; storeNotice: string | null };

export const DELETE_GATE_MESSAGES = {
  checking: 'Checking your subscription…',
  checkFailed: 'Could not check your subscription. Reload and try again.',
  stripe:
    'You still have a web subscription that is billed through Stripe. Deleting your account does not cancel it, ' +
    'and you cannot reach Billing after the account is gone, so cancel it first. If you have already cancelled, ' +
    'you can delete your account once the current billing period has ended.',
  playStore:
    'Your subscription was bought in the Android app. Deleting your account does not cancel it: cancel it in ' +
    'Google Play, or Google keeps charging you.',
  appStore:
    'Your subscription was bought in the iOS app. Deleting your account does not cancel it: cancel it in the ' +
    'App Store, or Apple keeps charging you.',
} as const;

/**
 * Decide whether the signed-in user may delete the account from the web, from what useSubscription() returned.
 *
 * DELETE /api/users/account does not cancel a Stripe subscription, and the billing portal cannot be reached once
 * the account is gone, so a Stripe subscription that can still charge blocks deletion (same rule as the Billing
 * card: `hasStripeSubscription`). The status endpoint does not say whether a subscription is already set to end
 * at the period end, so that case is blocked too until Stripe reports it ended.
 *
 * Unknown is never "no subscription": while loading, after a failed fetch, or with no answer at all, deletion
 * stays disabled.
 */
export function deleteAccountGate(input: {
  isLoading: boolean;
  error?: unknown;
  subscription: BillingStatus | null | undefined;
}): DeleteAccountGate {
  if (input.error) return { state: 'check_failed', canDelete: false, message: DELETE_GATE_MESSAGES.checkFailed };
  if (input.isLoading || !input.subscription) {
    return { state: 'checking', canDelete: false, message: DELETE_GATE_MESSAGES.checking };
  }
  const sub = input.subscription;
  if (hasStripeSubscription(sub)) {
    return { state: 'stripe_subscription', canDelete: false, message: DELETE_GATE_MESSAGES.stripe };
  }
  const storeBillable = !!sub.status && STORE_BILLABLE_STATUSES.includes(sub.status);
  let storeNotice: string | null = null;
  if (storeBillable && sub.provider === 'play_store') storeNotice = DELETE_GATE_MESSAGES.playStore;
  if (storeBillable && sub.provider === 'app_store') storeNotice = DELETE_GATE_MESSAGES.appStore;
  return { state: 'allowed', canDelete: true, storeNotice };
}

export type DeleteAccountResult = { ok: true } | { ok: false; message: string };

/**
 * Call the API, and only if it succeeds sign the browser out. The auth user no longer exists after a successful
 * delete, so a sign-out error at that point is ignored (the local session is cleared either way).
 */
export async function deleteAccountThenSignOut(deps: {
  remove: () => Promise<unknown>;
  signOut: () => Promise<unknown>;
}): Promise<DeleteAccountResult> {
  try {
    await deps.remove();
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : 'Failed to delete account' };
  }
  try {
    await deps.signOut();
  } catch {
    // Account is already gone; nothing useful to show.
  }
  return { ok: true };
}
