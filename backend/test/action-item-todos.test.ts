// To-dos made from a summary's action items: the shared function, the automatic path after processing and after
// regenerate-summary, its once-per-recording rule, zero items, failure isolation, and the button after the automatic path.
// No model is called: the summary model and speech-to-text are fakes.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { FakeDb } from './helpers-fakeDb.js';
import { downloadOf } from './helpers-download.js';

let db = new FakeDb();
/** When set, a call to `from(table)` throws (database down) instead of answering. */
let throwOn: string | null = null;
let modelReply = '{}';

vi.mock('../src/config/index.js', () => ({ config: { NODE_ENV: 'test', STORAGE_BUCKET_AUDIO: 'audio', ANTHROPIC_API_KEY: true, SUMMARY_MODEL: 'm' } }));
vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: {
    from: (t: string) => { if (throwOn === t) throw new Error('connection refused'); return db.from(t); },
    storage: { from: () => ({ download: () => downloadOf({ data: new Blob(['audio']), error: null }) }) },
  },
}));
vi.mock('../src/middleware/auth.js', () => ({ authenticate: (req: any, _res: any, next: any) => { req.user = { id: req.headers['x-user'] }; next(); } }));
vi.mock('../src/lib/llm.js', () => ({ instrumentAnthropic: <T>(c: T) => c, withFeature: <T>(_n: string, fn: () => T) => fn() }));
vi.mock('@anthropic-ai/sdk', () => ({
  default: class { messages = { create: async () => ({ content: [{ type: 'text', text: modelReply }], stop_reason: 'end_turn' }) }; },
}));
vi.mock('../src/services/intelligenceService.js', async (orig) => ({ ...(await orig<any>()), completeText: vi.fn(async () => modelReply) }));
vi.mock('../src/services/integrationsService.js', () => ({ dispatchRecordingCompleted: vi.fn() }));
vi.mock('../src/lib/alerts.js', async (orig) => ({ ...(await orig<any>()), reportAlert: vi.fn(), reportProviderFailure: vi.fn(), reportProviderHttpFailure: vi.fn() }));
vi.mock('../src/services/stt/index.js', () => ({
  isSttConfigured: () => true,
  getSttMode: () => 'deepgram',
  flushShadowRuns: async () => {},
  transcribeAudio: async () => ({
    provider: 'deepgram', model: 'nova',
    transcript: {
      segments: [{ id: 's0', speaker_label: 'Speaker 1', speaker_index: 0, text: 'Hola', start_time: 0, end_time: 5, confidence: 1 }],
      fullText: 'palabra '.repeat(300), wordCount: 300, speakerCount: 1, detectedLanguage: 'es', durationSeconds: 180,
    },
  }),
}));

const svc = await import('../src/services/actionItemTodos.js');
const { triggerProcessing, getActiveProcessingIds } = await import('../src/services/processingService.js');
const { default: router } = await import('../src/routes/intelligence.js');
const { errorHandler } = await import('../src/middleware/errorHandler.js');

const USER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SPANISH = [
  { task: 'Enviar el presupuesto a Laura', assignee: 'Speaker 0', priority: 'high', due_date: '2026-12-20' },
  { task: 'Reservar la sala', assignee: null, priority: 'low', due_date: 'la semana que viene' },
];
let REC: string;

async function call(method: string, path: string, user: string, body?: unknown) {
  const app = express();
  app.use(express.json());
  app.use('/api', router);
  app.use(errorHandler as any);
  const server = app.listen(0);
  try {
    const port = (server.address() as AddressInfo).port;
    const r = await fetch(`http://127.0.0.1:${port}/api${path}`, { method, headers: { 'content-type': 'application/json', 'x-user': user }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, json: await r.json().catch(() => null) };
  } finally {
    server.close();
  }
}

const todos = () => db.rows('todos');
const recording = () => db.rows('recordings').find((r) => r.id === REC)!;

beforeEach(() => {
  db = new FakeDb();
  throwOn = null;
  modelReply = '{}';
  REC = db.seed('recordings', { user_id: USER, title: 'Reunión', status: 'completed', source: 'upload', recording_type: 'meeting', content_type: 'audio/mp4', file_path: 'u/r.m4a', duration_seconds: 180, action_item_todos_at: null }).id;
  db.seed('transcripts', { recording_id: REC, full_text: 'Hola', segments: [], language: 'es', speaker_names: { '0': 'Laura' } });
  db.seed('summaries', { recording_id: REC, summary: 'Resumen', key_points: [], action_items: SPANISH, topics: [] });
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('createTodosFromActionItems (shared by the button and the automatic path)', () => {
  it('keeps the summary language, the assignee as read, the priority and only a real due date', async () => {
    const r = await svc.createTodosFromActionItems(REC, USER);
    expect(r.created).toHaveLength(2);
    expect(r.items).toBe(2);
    const send = todos().find((t) => t.title === 'Enviar el presupuesto a Laura')!;
    expect(send).toMatchObject({ user_id: USER, recording_id: REC, assignee: 'Laura', priority: 'high', is_completed: false });
    expect(send.due_date).toMatch(/^2026-12-20/);
    expect(todos().find((t) => t.title === 'Reservar la sala')!.due_date).toBeNull();
  });

  it('never duplicates: a second run creates nothing and returns the existing to-dos', async () => {
    await svc.createTodosFromActionItems(REC, USER);
    const again = await svc.createTodosFromActionItems(REC, USER);
    expect(again.created).toEqual([]);
    expect(again.skipped).toBe(2);
    expect(again.all).toHaveLength(2);
    expect(todos()).toHaveLength(2);
  });

  it('the same task twice in one summary is one to-do', async () => {
    db.rows('summaries')[0].action_items = [{ task: 'Llamar a Juan' }, { task: 'llamar a juan ' }];
    await svc.createTodosFromActionItems(REC, USER);
    expect(todos()).toHaveLength(1);
  });

  it('zero action items creates nothing', async () => {
    db.rows('summaries')[0].action_items = [];
    const r = await svc.createTodosFromActionItems(REC, USER);
    expect(r).toMatchObject({ created: [], skipped: 0, items: 0 });
    expect(todos()).toHaveLength(0);
  });
});

describe('autoCreateTodosFromActionItems', () => {
  it('creates once, claims the recording, and a second run (or two at once) adds nothing', async () => {
    const [a, b] = await Promise.all([svc.autoCreateTodosFromActionItems(REC, USER), svc.autoCreateTodosFromActionItems(REC, USER)]);
    expect([a, b].sort()).toEqual(['already_done', 'created']);
    expect(todos()).toHaveLength(2);
    expect(recording().action_item_todos_at).toBeTruthy();
    expect(await svc.autoCreateTodosFromActionItems(REC, USER)).toBe('already_done');
    expect(todos()).toHaveLength(2);
  });

  it('a to-do the person deleted does not come back on a re-summarise', async () => {
    await svc.autoCreateTodosFromActionItems(REC, USER);
    db.tables.todos = todos().filter((t) => t.title !== 'Reservar la sala');
    db.rows('summaries')[0].action_items = [...SPANISH, { task: 'Una tarea nueva' }];
    expect(await svc.autoCreateTodosFromActionItems(REC, USER)).toBe('already_done');
    expect(todos().map((t) => t.title)).toEqual(['Enviar el presupuesto a Laura']);
  });

  it('zero action items: nothing created, nothing claimed, so a later summary with items still gets them', async () => {
    db.rows('summaries')[0].action_items = [];
    expect(await svc.autoCreateTodosFromActionItems(REC, USER)).toBe('no_action_items');
    expect(recording().action_item_todos_at).toBeNull();
    expect(todos()).toHaveLength(0);
    db.rows('summaries')[0].action_items = SPANISH;
    expect(await svc.autoCreateTodosFromActionItems(REC, USER)).toBe('created');
    expect(todos()).toHaveLength(2);
  });

  it('leaves a recording alone that already has to-dos (made with the button before this change)', async () => {
    db.seed('todos', { user_id: USER, recording_id: REC, title: 'Enviar el presupuesto a Laura' });
    expect(await svc.autoCreateTodosFromActionItems(REC, USER)).toBe('has_todos');
    expect(todos()).toHaveLength(1);
  });

  it('a failed insert is logged, never thrown, and releases the claim so the button can retry', async () => {
    db.missing.add('todos.assignee');
    await expect(svc.autoCreateTodosFromActionItems(REC, USER)).resolves.toBe('failed');
    expect(recording().action_item_todos_at).toBeNull();
    expect(console.error).toHaveBeenCalled();
  });

  it('a database that throws is logged, never thrown', async () => {
    throwOn = 'summaries';
    await expect(svc.autoCreateTodosFromActionItems(REC, USER)).resolves.toBe('failed');
  });

  it('without migration 046 it creates nothing', async () => {
    db.missing.add('recordings.action_item_todos_at');
    expect(await svc.autoCreateTodosFromActionItems(REC, USER)).toBe('migration_missing');
    expect(todos()).toHaveLength(0);
  });
});

describe('the button after the automatic path', () => {
  it('returns the existing to-dos instead of duplicating them', async () => {
    await svc.autoCreateTodosFromActionItems(REC, USER);
    const r = await call('POST', `/recordings/${REC}/action-items-to-todos`, USER);
    expect(r.status).toBe(200);
    expect(r.json.todos).toEqual([]);
    expect(r.json.skipped).toBe(2);
    expect(r.json.recording_todos.map((t: any) => t.title).sort()).toEqual(['Enviar el presupuesto a Laura', 'Reservar la sala']);
    expect(todos()).toHaveLength(2);
  });

  it('on its own still creates (201) and stamps the recording so a re-summarise adds nothing automatically', async () => {
    const r = await call('POST', `/recordings/${REC}/action-items-to-todos`, USER);
    expect(r.status).toBe(201);
    expect(r.json.todos).toHaveLength(2);
    expect(r.json.recording_todos).toHaveLength(2);
    expect(recording().action_item_todos_at).toBeTruthy();
    expect(await svc.autoCreateTodosFromActionItems(REC, USER)).toBe('already_done');
  });

  it('after a re-summarise that reworded the items it still creates nothing (production finding 2026-12-16)', async () => {
    await svc.autoCreateTodosFromActionItems(REC, USER);
    db.rows('summaries')[0].action_items = [{ task: 'Mandar el presupuesto a Laura hoy' }, { task: 'Reservar una sala' }];
    const r = await call('POST', `/recordings/${REC}/action-items-to-todos`, USER);
    expect(r.status).toBe(200);
    expect(r.json.todos).toEqual([]);
    expect(r.json.recording_todos).toHaveLength(2);
    expect(todos()).toHaveLength(2);
  });

  it('does not bring back a to-do the person deleted', async () => {
    await svc.autoCreateTodosFromActionItems(REC, USER);
    db.tables.todos = todos().filter((t) => t.title !== 'Reservar la sala');
    const r = await call('POST', `/recordings/${REC}/action-items-to-todos`, USER);
    expect(r.json.todos).toEqual([]);
    expect(todos().map((t) => t.title)).toEqual(['Enviar el presupuesto a Laura']);
  });

  it('on a recording from before this change (not stamped) adds only the missing items, as before', async () => {
    db.seed('todos', { user_id: USER, recording_id: REC, title: 'Enviar el presupuesto a Laura' });
    const r = await call('POST', `/recordings/${REC}/action-items-to-todos`, USER);
    expect(r.status).toBe(201);
    expect(r.json.todos.map((t: any) => t.title)).toEqual(['Reservar la sala']);
    expect(r.json.skipped).toBe(1);
    expect(todos()).toHaveLength(2);
  });

  it('works when the automatic path failed and released the claim', async () => {
    db.missing.add('todos.assignee');
    expect(await svc.autoCreateTodosFromActionItems(REC, USER)).toBe('failed');
    db.missing.delete('todos.assignee');
    const r = await call('POST', `/recordings/${REC}/action-items-to-todos`, USER);
    expect(r.status).toBe(201);
    expect(todos()).toHaveLength(2);
  });

  it('is 404 for another person\'s recording and creates nothing', async () => {
    const r = await call('POST', `/recordings/${REC}/action-items-to-todos`, OTHER);
    expect(r.status).toBe(404);
    expect(todos()).toHaveLength(0);
  });
});

describe('wired into the paths that write a summary', () => {
  const waitIdle = () => vi.waitFor(() => expect(getActiveProcessingIds().size).toBe(0));
  const reply = (items: unknown[]) => JSON.stringify({ summary: 'Resumen', key_points: ['k'], action_items: items, topics: ['t'] });

  beforeEach(() => {
    db.tables.summaries = [];
    db.tables.transcripts = [];
    recording().status = 'uploaded';
  });

  it('processing: to-dos appear once the summary is stored, in the summary language', async () => {
    modelReply = reply([{ task: 'Enviar el contrato', assignee: 'Speaker 1', priority: 'high', due_date: '2026-12-31' }]);
    await triggerProcessing(REC, USER);
    await waitIdle();
    await vi.waitFor(() => expect(todos()).toHaveLength(1));
    expect(recording().status).toBe('completed');
    expect(todos()[0]).toMatchObject({ title: 'Enviar el contrato', user_id: USER, recording_id: REC });
  });

  it('processing: zero action items creates nothing', async () => {
    modelReply = reply([]);
    await triggerProcessing(REC, USER);
    await waitIdle();
    expect(recording().status).toBe('completed');
    await new Promise((r) => setTimeout(r, 20));
    expect(todos()).toHaveLength(0);
  });

  it('processing: a to-do failure never fails the summary', async () => {
    modelReply = reply([{ task: 'Enviar el contrato' }]);
    db.missing.add('todos.assignee');
    await triggerProcessing(REC, USER);
    await waitIdle();
    expect(recording().status).toBe('completed');
    expect(recording().error_code).toBeNull();
    expect(db.rows('summaries')).toHaveLength(1);
    expect(todos()).toHaveLength(0);
  });

  it('regenerate-summary: creates to-dos once; a second re-summarise does not duplicate or bring back a deleted one', async () => {
    db.seed('transcripts', { recording_id: REC, full_text: 'Hola', segments: [], language: 'es' });
    db.seed('summaries', { recording_id: REC, summary: 'Viejo', action_items: [] });
    modelReply = reply([{ task: 'Enviar el contrato' }, { task: 'Llamar a Laura' }]);
    const r1 = await call('POST', `/recordings/${REC}/regenerate-summary`, USER, { template: 'standup' });
    expect(r1.status).toBe(200);
    await vi.waitFor(() => expect(todos()).toHaveLength(2));
    db.tables.todos = todos().filter((t) => t.title !== 'Llamar a Laura');
    const r2 = await call('POST', `/recordings/${REC}/regenerate-summary`, USER, { template: 'standup' });
    expect(r2.status).toBe(200);
    await new Promise((r) => setTimeout(r, 20));
    expect(todos().map((t) => t.title)).toEqual(['Enviar el contrato']);
  });

  it('regenerate-summary: a to-do failure never fails the summary', async () => {
    db.seed('transcripts', { recording_id: REC, full_text: 'Hola', segments: [], language: 'es' });
    db.seed('summaries', { recording_id: REC, summary: 'Viejo', action_items: [] });
    modelReply = reply([{ task: 'Enviar el contrato' }]);
    db.missing.add('todos.assignee');
    const r = await call('POST', `/recordings/${REC}/regenerate-summary`, USER, { template: 'standup' });
    expect(r.status).toBe(200);
    expect(r.json.summary.summary).toBe('Resumen');
  });
});
