// The old website checkout is closed unless WEB_CHECKOUT_ENABLED is 'true'. The billing portal does not depend on it.
import { describe, it, expect, vi, beforeAll, afterAll, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { FakeDb } from './helpers-fakeDb.js';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';
const h = vi.hoisted(() => ({ db: null as any, checkout: vi.fn(async () => ({ id: 'cs_1', url: 'https://stripe.test/c' })), customer: vi.fn(async () => ({ id: 'cus_1' })), portal: vi.fn(async () => ({ url: 'https://stripe.test/p' })) }));
vi.mock('stripe', () => ({ default: class { checkout = { sessions: { create: h.checkout } }; customers = { create: h.customer }; billingPortal = { sessions: { create: h.portal } }; } }));
vi.mock('../src/lib/supabase.js', () => ({ get supabaseAdmin() { return h.db; } }));
vi.mock('../src/middleware/auth.js', () => ({ authenticate: (req: any, _res: any, next: any) => { req.user = { id: 'u1' }; next(); } }));
const { config } = await import('../src/config/index.js');
Object.assign(config, { STRIPE_SECRET_KEY: 'x' });
const priceBefore = config.STRIPE_PRICE_MONTHLY;
(config as any).STRIPE_PRICE_MONTHLY = 'price_m';
const { default: router } = await import('../src/routes/subscriptions.js');

let server: Server;
let base: string;
beforeAll(async () => {
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
  h.db = new FakeDb();
  h.db.seed('profiles', { id: 'u1', email: 'a@example.com', stripe_customer_id: 'cus_1', subscription_status: null });
  const app = express(); app.use(express.json()); app.use('/', router);
  await new Promise<void>((r) => (server = app.listen(0, '127.0.0.1', r)));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { (config as any).STRIPE_PRICE_MONTHLY = priceBefore; return new Promise<void>((r) => server.close(() => r())); });
afterEach(() => { delete (config as any).WEB_CHECKOUT_ENABLED; vi.clearAllMocks(); });
const post = async (path: string) => { const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ planType: 'monthly' }) }); return { status: r.status, body: (await r.json()) as any }; };

describe('POST /checkout', () => {
  it.each([undefined, '', 'false', '1'])('setting %j: refused, and nothing is created at Stripe', async (v) => {
    (config as any).WEB_CHECKOUT_ENABLED = v;
    const r = await post('/checkout');
    expect(r).toMatchObject({ status: 403, body: { error: { code: 'CHECKOUT_CLOSED' } } });
    expect(h.checkout).not.toHaveBeenCalled();
    expect(h.customer).not.toHaveBeenCalled();
  });

  it("'true' opens it again", async () => {
    (config as any).WEB_CHECKOUT_ENABLED = 'true';
    expect((await post('/checkout')).status).toBe(200);
    expect(h.checkout).toHaveBeenCalledTimes(1);
  });

  it('the billing portal works while checkout is closed', async () => {
    expect(await post('/portal')).toEqual({ status: 200, body: { portalUrl: 'https://stripe.test/p' } });
  });
});
