// One Stripe account serves every app, so this webhook receives VibeBuild's, ScribeAI's, ReadAloud's ... events too.
// Only Meeting Mind's own prices/product, or a checkout its own checkout marked (metadata.app='meetingmind'), may change a
// profile; other apps' events answer 200, raise no alert, and are stored as id and type only (services/stripeEvents.ts).
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import Stripe from 'stripe';
import { FakeDb } from './helpers-fakeDb.js';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

const h = vi.hoisted(() => ({ db: null as any, paymentAlerts: [] as unknown[], webhookAlerts: [] as unknown[] }));
vi.mock('../src/lib/supabase.js', () => ({ get supabaseAdmin() { return h.db; } }));
vi.mock('../src/services/alertingService.js', () => ({
  alertPaymentFailure: async (...a: unknown[]) => { h.paymentAlerts.push(a); },
  alertWebhookFailure: async (...a: unknown[]) => { h.webhookAlerts.push(a); },
  alertSubscriptionIssue: async () => {},
  sendAlert: async () => {},
}));

const { config } = await import('../src/config/index.js');
Object.assign(config, { STRIPE_SECRET_KEY: 'sk_test_x', STRIPE_WEBHOOK_SECRET: 'whsec_test', STRIPE_PRICE_WEEKLY: 'price_mm_w', STRIPE_PRICE_MONTHLY: 'price_mm_m', STRIPE_PRICE_YEARLY: 'price_mm_y' });
const { isMeetingMindEvent, applyStripeEvent, MEETINGMIND_PRODUCT } = await import('../src/services/stripeEvents.js');

const U1 = 'u1';
const OTHER_PRODUCT = 'prod_U5vpHSIsRxVExy'; // VibeCoder
const items = (price: string, product: string, interval = 'month') => ({ object: 'list', data: [{ id: 'si_1', price: { id: price, product, recurring: { interval } } }] });
const sub = (price: string, product: string, o: Record<string, unknown> = {}) => ({ id: 'sub_other', object: 'subscription', customer: 'cus_shared', status: 'active', metadata: { user_id: U1, plan_type: 'yearly' }, items: items(price, product), current_period_end: 1_800_000_000, ...o });
const evt = (type: string, object: Record<string, unknown>, id = `evt_${Math.random().toString(36).slice(2)}`) => ({ id, object: 'event', type, created: 1_800_000_000, data: { object } }) as unknown as Stripe.Event;
const fakeStripe = (lineItems: Record<string, unknown[]> = {}, s: Record<string, unknown> = {}) => ({
  subscriptions: { retrieve: async (id: string) => ({ id, status: 'active', current_period_end: 1_800_000_000, ...(s as object) }) as any },
  checkout: { sessions: { listLineItems: async (id: string) => ({ data: (lineItems[id] ?? []) as any[] }) } },
});
const profile = () => h.db.rows('profiles')[0];
const run = async (e: Stripe.Event, stripe = fakeStripe()) => applyStripeEvent(e, await isMeetingMindEvent(e, stripe), stripe);

beforeEach(() => {
  h.db = new FakeDb();
  h.paymentAlerts.length = 0; h.webhookAlerts.length = 0;
  h.db.seed('profiles', { id: U1, email: 'a@example.com', stripe_customer_id: 'cus_shared', stripe_subscription_id: null, subscription_status: 'free', subscription_plan: null });
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});

describe('another app on the shared Stripe account', () => {
  it("another app's checkout (metadata.user_id of our user, other product) changes nothing", async () => {
    const e = evt('checkout.session.completed', { id: 'cs_vibe', mode: 'subscription', customer: 'cus_shared', subscription: 'sub_other', metadata: { user_id: U1, plan_type: 'yearly' } });
    expect(await run(e, fakeStripe({ cs_vibe: [{ price: { id: 'price_vibe', product: OTHER_PRODUCT } }] }))).toBe('other_app');
    expect(profile().subscription_status).toBe('free');
    expect(profile().stripe_subscription_id).toBeNull();
  });

  it("another app's subscription created/updated (same customer, our user id in metadata) changes nothing", async () => {
    for (const type of ['customer.subscription.created', 'customer.subscription.updated']) {
      for (const status of ['trialing', 'active']) expect(await run(evt(type, sub('price_vibe', OTHER_PRODUCT, { status })))).toBe('other_app');
    }
    expect(profile().subscription_status).toBe('free');
  });

  it("another app's cancellation, invoice paid or payment failure leaves a Meeting Mind subscriber alone and sends no alert", async () => {
    Object.assign(profile(), { stripe_subscription_id: 'sub_mm', subscription_status: 'active' });
    expect(await run(evt('customer.subscription.deleted', sub('price_vibe', OTHER_PRODUCT, { status: 'canceled' })))).toBe('other_app');
    expect(await run(evt('customer.subscription.updated', sub('price_vibe', OTHER_PRODUCT, { status: 'canceled' })))).toBe('other_app');
    expect(await run(evt('invoice.payment_failed', { id: 'in_1', subscription: 'sub_other', customer_email: 'x@example.com', amount_due: 900, lines: { data: [{ price: { id: 'price_vibe', product: OTHER_PRODUCT } }] } }))).toBe('other_app');
    expect(await run(evt('invoice.paid', { id: 'in_2', subscription: 'sub_other', lines: { data: [{ price: { id: 'price_vibe', product: OTHER_PRODUCT } }] } }))).toBe('other_app');
    expect(profile().subscription_status).toBe('active');
    expect(h.paymentAlerts).toHaveLength(0);
  });

  it('an unknown price changes nothing (no plan guessed from the interval)', async () => {
    expect(await run(evt('customer.subscription.updated', sub('price_unknown', 'prod_unknown', { status: 'active' })))).toBe('other_app');
    expect(profile().subscription_status).toBe('free');
    expect(profile().subscription_plan).toBeNull();
  });

  it('a cancellation may still end a profile that holds that exact subscription', async () => {
    Object.assign(profile(), { stripe_subscription_id: 'sub_other', subscription_status: 'active' });
    expect(await run(evt('customer.subscription.deleted', sub('price_unknown', 'prod_unknown', { status: 'canceled' })))).toBe('applied');
    expect(profile().subscription_status).toBe('canceled');
  });

  it('Stripe trouble while reading an unmarked checkout throws (route answers 500, Stripe retries)', async () => {
    const broken = { ...fakeStripe(), checkout: { sessions: { listLineItems: async () => { throw new Error('stripe down'); } } } };
    await expect(isMeetingMindEvent(evt('checkout.session.completed', { id: 'cs_x', metadata: {} }), broken)).rejects.toThrow('stripe down');
  });
});

describe("Meeting Mind's own events are still applied", () => {
  it('marked checkout, then the plan follows the price, not metadata', async () => {
    const e = evt('checkout.session.completed', { id: 'cs_mm', mode: 'subscription', customer: 'cus_shared', subscription: 'sub_mm', metadata: { app: 'meetingmind', user_id: U1, plan_type: 'monthly' } });
    expect(await run(e)).toBe('applied');
    expect(profile()).toMatchObject({ subscription_status: 'active', subscription_plan: 'monthly', stripe_subscription_id: 'sub_mm' });
    expect(await run(evt('customer.subscription.updated', sub('price_mm_y', MEETINGMIND_PRODUCT, { id: 'sub_mm', metadata: { user_id: U1, plan_type: 'weekly' } })))).toBe('applied');
    expect(profile().subscription_plan).toBe('yearly');
  });

  it('unmarked checkout with Meeting Mind line items, a price on its product, renewals and failures', async () => {
    const e = evt('checkout.session.completed', { id: 'cs_old', mode: 'subscription', customer: 'cus_shared', subscription: 'sub_mm', metadata: { user_id: U1 } });
    expect(await run(e, fakeStripe({ cs_old: [{ price: { id: 'price_mm_w', product: MEETINGMIND_PRODUCT } }] }))).toBe('applied');
    expect(profile().subscription_plan).toBe('weekly');
    const s2 = sub('price_new_on_mm', MEETINGMIND_PRODUCT, { id: 'sub_mm', metadata: {} });
    (s2.items.data[0]!.price as any).recurring = { interval: 'year' };
    expect(await run(evt('customer.subscription.updated', s2))).toBe('applied');
    expect(profile().subscription_plan).toBe('yearly');
    const lines = { data: [{ price: { id: 'price_mm_y', product: MEETINGMIND_PRODUCT } }] };
    expect(await run(evt('invoice.payment_failed', { id: 'in_3', subscription: 'sub_mm', amount_due: 4899, lines }))).toBe('applied');
    expect(profile().subscription_status).toBe('past_due');
    expect(h.paymentAlerts).toHaveLength(1);
    expect(await run(evt('invoice.paid', { id: 'in_4', subscription: 'sub_mm', lines }))).toBe('applied');
    expect(profile().subscription_status).toBe('active');
    expect(await run(evt('customer.subscription.deleted', sub('price_mm_y', MEETINGMIND_PRODUCT, { id: 'sub_mm', status: 'canceled' })))).toBe('applied');
    expect(profile().subscription_status).toBe('canceled');
  });
});

describe('POST /stripe stores other apps\' events without their payload', () => {
  let server: Server; let base: string;
  beforeAll(async () => {
    const { default: router } = await import('../src/routes/webhooks.js');
    const app = express(); app.use('/webhooks', express.raw({ type: 'application/json' }), router);
    await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));
  const post = async (e: unknown) => {
    const payload = JSON.stringify(e);
    const header = Stripe.webhooks.generateTestHeaderString({ payload, secret: 'whsec_test' });
    return (await fetch(`${base}/webhooks/stripe`, { method: 'POST', headers: { 'content-type': 'application/json', 'stripe-signature': header }, body: payload })).status;
  };

  it('other app: 200, row is id and type only, profile untouched, no alert; own: payload kept and applied', async () => {
    expect(await post(evt('customer.subscription.updated', sub('price_vibe', OTHER_PRODUCT, { customer_email: 'someone@example.com' }), 'evt_other'))).toBe(200);
    const other = h.db.rows('stripe_webhook_events').find((r: any) => r.id === 'evt_other');
    expect(other).toMatchObject({ id: 'evt_other', type: 'customer.subscription.updated', payload: null });
    expect(profile().subscription_status).toBe('free');
    expect(h.webhookAlerts).toHaveLength(0);

    expect(await post(evt('customer.subscription.updated', sub('price_mm_m', MEETINGMIND_PRODUCT, { id: 'sub_mm' }), 'evt_own'))).toBe(200);
    expect(h.db.rows('stripe_webhook_events').find((r: any) => r.id === 'evt_own')!.payload).toMatchObject({ id: 'sub_mm' });
    expect(profile()).toMatchObject({ subscription_status: 'active', subscription_plan: 'monthly' });
  });
});
