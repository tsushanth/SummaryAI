// GET /api/todos completion filter: the web app's `completed` (and its ignored `status`) and the Android app's
// `is_completed` (Retrofit Boolean query: "true"/"false"). Before, `is_completed` was ignored, so the Android
// Pending and Completed tabs both got every to-do.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { FakeDb } from './helpers-fakeDb.js';

let db = new FakeDb();

vi.mock('../src/config/index.js', () => ({ config: { NODE_ENV: 'test' } }));
vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: { from: (t: string) => db.from(t) } }));
vi.mock('../src/middleware/auth.js', () => {
  const auth = (req: any, _res: any, next: any) => { if (req.headers['x-user']) req.user = { id: req.headers['x-user'] }; next(); };
  return { authenticate: auth, optionalAuth: auth };
});

const { default: router } = await import('../src/routes/todos.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

async function list(qs: string, user: string | null = USER) {
  const app = express();
  app.use('/api/todos', router);
  app.use(errorHandler as any);
  const server = app.listen(0);
  try {
    const port = (server.address() as AddressInfo).port;
    const r = await fetch(`http://127.0.0.1:${port}/api/todos${qs}`, { headers: user ? { 'x-user': user } : {} });
    return { status: r.status, json: (await r.json()) as any };
  } finally {
    server.close();
  }
}

const titles = (json: any) => (json.todos as any[]).map((t) => t.title).sort();

beforeEach(() => {
  db = new FakeDb();
  db.seed('todos', { user_id: USER, title: 'open-1', is_completed: false, description: null });
  db.seed('todos', { user_id: USER, title: 'open-2', is_completed: false, description: null });
  db.seed('todos', { user_id: USER, title: 'done-1', is_completed: true, description: null });
  db.seed('todos', { user_id: OTHER, title: 'other-done', is_completed: true, description: null });
});

describe('GET /api/todos completion filter', () => {
  it('Android is_completed=false returns only open to-dos', async () => {
    const r = await list('?page=1&per_page=50&is_completed=false&sort=created_at&order=desc');
    expect(r.status).toBe(200);
    expect(titles(r.json)).toEqual(['open-1', 'open-2']);
  });

  it('Android is_completed=true returns only completed to-dos of this user', async () => {
    const r = await list('?page=1&per_page=50&is_completed=true&sort=created_at&order=desc');
    expect(r.status).toBe(200);
    expect(titles(r.json)).toEqual(['done-1']);
  });

  it('Android with no is_completed (All tab) returns every to-do', async () => {
    const r = await list('?page=1&per_page=50&sort=created_at&order=desc');
    expect(titles(r.json)).toEqual(['done-1', 'open-1', 'open-2']);
  });

  it('completed=true|false still filters (unchanged)', async () => {
    expect(titles((await list('?completed=true')).json)).toEqual(['done-1']);
    expect(titles((await list('?completed=false')).json)).toEqual(['open-1', 'open-2']);
    expect(titles((await list('?completed=all')).json)).toEqual(['done-1', 'open-1', 'open-2']);
  });

  it('completed wins when both are sent', async () => {
    expect(titles((await list('?completed=true&is_completed=false')).json)).toEqual(['done-1']);
    expect(titles((await list('?completed=all&is_completed=false')).json)).toEqual(['done-1', 'open-1', 'open-2']);
  });

  it('web app: status=pending|completed is still not read (it filters on its own side and counts from the full list)', async () => {
    expect(titles((await list('?status=pending')).json)).toEqual(['done-1', 'open-1', 'open-2']);
    expect(titles((await list('?status=completed')).json)).toEqual(['done-1', 'open-1', 'open-2']);
  });

  it('an unknown is_completed value is ignored, not a 400', async () => {
    const r = await list('?is_completed=yes');
    expect(r.status).toBe(200);
    expect(titles(r.json)).toEqual(['done-1', 'open-1', 'open-2']);
  });

  it('an invalid completed value is still a 400 (unchanged)', async () => {
    expect((await list('?completed=yes')).status).toBe(400);
  });

  it('guests still get an empty list', async () => {
    const r = await list('?is_completed=true', null);
    expect(r.status).toBe(200);
    expect(r.json.todos).toEqual([]);
  });
});
