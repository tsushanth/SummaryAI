import { describe, it, expect, vi } from 'vitest';

vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: {} }));
vi.mock('../src/config/index.js', () => ({ config: {} }));
const { checkDeleteBilling, canStillCharge } = await import('../src/services/accountDeleteBilling.js');

const END = 2_000_000_000;
const sub = (o: Record<string, unknown> = {}) =>
  ({ status: 'active', cancel_at_period_end: false, cancel_at: null, current_period_end: END, ...o }) as never;
const profile = (o: Record<string, unknown> = {}) => ({
  subscription_status: 'active', subscription_provider: 'stripe', stripe_customer_id: 'cus_x', stripe_subscription_id: 'sub_x', ...o,
});
const run = (p: unknown, list: unknown, get: unknown = vi.fn()) =>
  checkDeleteBilling('u1', { readProfile: async () => p as never, stripe: { listForCustomer: list, get } as never });

describe('canStillCharge', () => {
  it.each([
    ['active', {}, true],
    ['trialing', { status: 'trialing' }, true],
    ['past_due', { status: 'past_due' }, true],
    ['past_due and cancelled: the open invoice is still retried', { status: 'past_due', cancel_at_period_end: true }, true],
    ['set to end at the period end', { cancel_at_period_end: true }, false],
    ['cancel date inside this period', { cancel_at: END - 5 }, false],
    ['cancel date after another renewal', { cancel_at: END + 5 }, true],
    ['canceled', { status: 'canceled' }, false],
    ['unpaid', { status: 'unpaid' }, false],
    ['incomplete_expired', { status: 'incomplete_expired' }, false],
  ])('%s', (_n, o, want) => expect(canStillCharge(sub(o))).toBe(want));
});

describe('checkDeleteBilling', () => {
  it('blocks when any subscription of the customer can still charge', async () => {
    expect(await run(profile(), async () => [sub({ cancel_at_period_end: true }), sub()])).toBe('stripe_active');
  });
  it('trusts Stripe over a stale stored status, in both directions', async () => {
    expect(await run(profile({ subscription_status: 'canceled' }), async () => [sub()])).toBe('stripe_active');
    expect(await run(profile(), async () => [])).toBe('clear');
  });
  it('uses the subscription id when there is no customer id', async () => {
    const list = vi.fn();
    expect(await run(profile({ stripe_customer_id: null }), list, async () => sub())).toBe('stripe_active');
    expect(list).not.toHaveBeenCalled();
  });
  it('a Stripe error is unknown, never clear', async () => {
    expect(await run(profile(), async () => { throw Object.assign(new Error('x'), { type: 'StripeConnectionError' }); })).toBe('unknown');
  });
  it('a customer Stripe does not know falls back to the stored status', async () => {
    const missing = async () => { throw Object.assign(new Error('x'), { code: 'resource_missing' }); };
    expect(await run(profile(), missing)).toBe('stripe_active');
    expect(await run(profile({ subscription_status: 'free' }), missing)).toBe('clear');
  });
  it('no Stripe ids: never calls Stripe; a Play subscription does not block', async () => {
    const list = vi.fn();
    const p = profile({ subscription_provider: 'play_store', stripe_customer_id: null, stripe_subscription_id: null });
    expect(await run(p, list)).toBe('clear');
    expect(list).not.toHaveBeenCalled();
  });
  it('no profile row (a resumed purge) is clear; a failed profile read is unknown', async () => {
    expect(await run(null, vi.fn())).toBe('clear');
    expect(await checkDeleteBilling('u1', { readProfile: async () => { throw new Error('db'); }, stripe: null })).toBe('unknown');
  });
  it('Stripe not configured: the stored status decides', async () => {
    const d = (p: unknown) => ({ readProfile: async () => p as never, stripe: null });
    expect(await checkDeleteBilling('u1', d(profile()))).toBe('stripe_active');
    expect(await checkDeleteBilling('u1', d(profile({ subscription_status: 'canceled' })))).toBe('clear');
  });
});
