// A page past the last row (a load-more after the last page) is an empty page, not a 500. Supabase answers PGRST103
// "Requested range not satisfiable" for such an offset; the lists then count the rows on their own (same filters).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';

// Each .from() returns a chainable query that resolves to the next queued result; calls are recorded.
const h = vi.hoisted(() => ({ results: [] as any[], calls: [] as { table: string; head?: boolean; ops: string[] }[] }));
vi.mock('../src/lib/supabase.js', () => {
  const from = (table: string) => {
    const call = { table, head: undefined as boolean | undefined, ops: [] as string[] };
    h.calls.push(call);
    const result = h.results.shift();
    const q: any = {};
    for (const m of ['eq', 'or', 'lt', 'in', 'order', 'range', 'is', 'not', 'gt', 'limit']) q[m] = (...a: unknown[]) => { call.ops.push(`${m}:${JSON.stringify(a)}`); return q; };
    q.select = (_cols: string, opts: any) => { call.head = opts?.head; return q; };
    q.single = () => q;
    q.maybeSingle = () => q;
    q.then = (res: any, rej: any) => Promise.resolve(result).then(res, rej);
    return q;
  };
  return { supabaseAdmin: { from } };
});
vi.mock('../src/lib/failureReporter.js', () => ({ reportBackendError: vi.fn() }));
vi.mock('../src/middleware/auth.js', () => {
  const user = (req: any, _res: any, next: any) => { req.user = { id: 'user-1' }; next(); };
  return { authenticate: user, optionalAuth: user, internalAuth: user, requireRole: () => user };
});

const { default: meetings } = await import('../src/routes/meetings.js');
const { default: todos } = await import('../src/routes/todos.js');
const { default: questions } = await import('../src/routes/questions.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

async function get(path: string) {
  const app = express();
  app.use('/api/meetings', meetings);
  app.use('/api/todos', todos);
  app.use('/api/recordings/:id/questions', questions);
  app.use(errorHandler);
  const server = app.listen(0);
  try {
    const { port } = server.address() as AddressInfo;
    const res = await fetch(`http://127.0.0.1:${port}${path}`);
    return { status: res.status, body: await res.json() };
  } finally {
    server.close();
  }
}

const pastEnd = { data: null, error: { code: 'PGRST103', message: 'Requested range not satisfiable' }, count: null };

beforeEach(() => {
  h.results.length = 0;
  h.calls.length = 0;
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('GET /api/meetings past the last page', () => {
  it('answers 200 with no items and the real total, counted with the same filters', async () => {
    h.results.push(pastEnd, { data: null, error: null, count: 7 });
    const r = await get('/api/meetings?status=past&limit=20&offset=1000');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ items: [], total: 7 });
    expect(h.calls[1]).toMatchObject({ table: 'meetings', head: true });
    expect(h.calls[1].ops.some((o) => o.startsWith('lt:'))).toBe(true); // the 'past' filter is on the count too
    expect(h.calls[1].ops.some((o) => o.startsWith('range:'))).toBe(false);
  });
  it('still 500s for other database errors', async () => {
    h.results.push({ data: null, error: { code: '42P01', message: 'boom' }, count: null });
    expect((await get('/api/meetings?offset=0')).status).toBe(500);
  });
  it('a normal page is unchanged (one query)', async () => {
    h.results.push({ data: [{ id: 'm1' }], error: null, count: 1 });
    const r = await get('/api/meetings?status=all');
    expect(r.body).toEqual({ items: [{ id: 'm1' }], total: 1 });
    expect(h.calls).toHaveLength(1);
  });
});

describe('GET /api/todos past the last page', () => {
  it('answers 200 with no to-dos and the real total', async () => {
    h.results.push(pastEnd, { data: null, error: null, count: 3 });
    const r = await get('/api/todos?page=5&per_page=10&completed=false');
    expect(r.status).toBe(200);
    expect(r.body.todos).toEqual([]);
    expect(r.body.meta).toEqual({ page: 5, per_page: 10, total_count: 3, total_pages: 1 });
    expect(h.calls[1].head).toBe(true);
    expect(h.calls[1].ops).toContain('eq:["is_completed",false]');
  });
  it('a failed count is still a 500', async () => {
    h.results.push(pastEnd, { data: null, error: { code: 'XX000' }, count: null });
    expect((await get('/api/todos?page=5')).status).toBe(500);
  });
});

describe('GET /api/recordings/:id/questions past the last page', () => {
  it('answers 200 with no questions and the real total', async () => {
    h.results.push({ data: { id: 'rec-1' }, error: null }, pastEnd, { data: null, error: null, count: 4 });
    const r = await get('/api/recordings/rec-1/questions?offset=40&limit=20');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ questions: [], total_count: 4 });
    expect(h.calls[2]).toMatchObject({ table: 'qa_history', head: true });
  });
});

describe('phone store listCalls past the last page', async () => {
  const { createSupabaseStore } = await import('../src/phone/store.js');
  const { supabaseAdmin } = await import('../src/lib/supabase.js');
  it('returns no calls and the real total instead of throwing', async () => {
    h.results.push(pastEnd, { data: null, error: null, count: 12 });
    const store = createSupabaseStore(supabaseAdmin as any, 'bucket');
    await expect(store.listCalls('user-1', 50, 500)).resolves.toEqual({ calls: [], total: 12 });
    expect(h.calls[1]).toMatchObject({ table: 'phone_calls', head: true });
  });
  it('other errors still throw', async () => {
    h.results.push({ data: null, error: { code: '42P01' }, count: null });
    const store = createSupabaseStore(supabaseAdmin as any, 'bucket');
    await expect(store.listCalls('user-1', 50, 0)).rejects.toThrow('phone db list_calls: 42P01');
  });
});
