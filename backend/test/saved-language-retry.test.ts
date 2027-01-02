// A long upload that auto-detect returned (almost) no words for is tried once more in the person's saved language.
import { downloadOf } from './helpers-download.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let saved: string | undefined;
let duration = 2531;
const updates: any[] = [];
const transcripts: any[] = [];

function builder(table: string) {
  const q: any = {};
  for (const m of ['select', 'in', 'lt', 'not', 'neq', 'order', 'limit', 'eq', 'is']) q[m] = vi.fn(() => q);
  q.update = vi.fn((v: any) => { if (table === 'recordings') updates.push(v); return q; });
  q.insert = vi.fn((v: any) => { if (table === 'transcripts') transcripts.push(v); return Promise.resolve({ error: null }); });
  q.single = vi.fn(() => Promise.resolve({ data: { id: 'rec-1', user_id: 'user-1', file_path: 'u/r.m4a', content_type: 'audio/mp4', source: 'upload', duration_seconds: duration, recording_type: 'general', meeting_id: null }, error: null }));
  q.maybeSingle = vi.fn(() => Promise.resolve({ data: table === 'profiles' ? { preferences: saved ? { default_transcription_language: saved } : {} } : null, error: null }));
  q.then = (res: any, rej: any) => Promise.resolve({ data: null, error: null, count: 0 }).then(res, rej);
  return q;
}
vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: { from: vi.fn((t: string) => builder(t)), storage: { from: () => ({ download: () => downloadOf({ data: new Blob(['audio']), error: null }) }) } },
}));
vi.mock('../src/config/index.js', () => ({ config: { STORAGE_BUCKET_AUDIO: 'audio', ANTHROPIC_API_KEY: '', DEEPGRAM_API_KEY: 'dg-test', SUMMARY_MODEL: 'm' } }));
vi.mock('../src/lib/llm.js', () => ({ instrumentAnthropic: <T>(c: T) => c, withFeature: <T>(_n: string, fn: () => T) => fn() }));
vi.mock('../src/services/integrationsService.js', () => ({ dispatchRecordingCompleted: vi.fn() }));
vi.mock('../src/lib/alerts.js', async (orig) => ({ ...(await orig<any>()), reportAlert: vi.fn(), reportProviderFailure: vi.fn(), reportProviderHttpFailure: vi.fn() }));

const { triggerProcessing, getActiveProcessingIds } = await import('../src/services/processingService.js');

const body = (text: string, language?: string) => ({
  metadata: { duration },
  results: { channels: [{ ...(language ? { detected_language: language } : {}), alternatives: [{ transcript: text }] }], utterances: text ? [{ speaker: 0, transcript: text, start: 0, end: 1, confidence: 0.9 }] : [] },
});
const CHINESE = '我们今天讨论项目的进度和下一步的计划'.repeat(10);
let urls: string[];
let auto: any;
let pinned: () => any;

beforeEach(() => {
  urls = []; updates.length = 0; transcripts.length = 0; saved = 'zh'; duration = 2531;
  auto = body('', 'en');
  pinned = () => ({ ok: true, status: 200, json: async () => body(CHINESE), text: async () => '' });
  vi.stubEnv('STT_PROVIDER', 'deepgram');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url);
    return url.includes('detect_language') ? { ok: true, status: 200, json: async () => auto, text: async () => '' } : pinned();
  }));
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const run = async () => { await triggerProcessing('rec-1', 'user-1'); await vi.waitFor(() => expect(getActiveProcessingIds().size).toBe(0)); };
const final = () => updates.filter((u) => u.status === 'completed').at(-1);

describe('long upload with almost no words', () => {
  it('is transcribed in the saved language and summarised', async () => {
    await run();
    expect(urls).toHaveLength(2);
    expect(urls[1]).toContain('&language=zh');
    expect(transcripts).toHaveLength(1);
    expect(transcripts[0]).toMatchObject({ full_text: CHINESE, language: 'zh' });
    expect(final().error_code ?? null).toBeNull();
  });
  it('keeps NO_SPEECH when the second try hears nothing, or fails', async () => {
    pinned = () => ({ ok: true, status: 200, json: async () => body(''), text: async () => '' });
    await run();
    expect(final()).toMatchObject({ error_code: 'NO_SPEECH', language: 'en' });
    pinned = () => ({ ok: false, status: 500, json: async () => ({}), text: async () => 'down' });
    updates.length = 0;
    await run();
    expect(final()).toMatchObject({ error_code: 'NO_SPEECH' });
  });
  it('asks only once without a saved language, for a short clip, and when speech was heard', async () => {
    saved = undefined;
    await run();
    expect(urls).toHaveLength(1);
    saved = 'zh'; duration = 60; auto = body('', 'en');
    await run();
    expect(urls).toHaveLength(2);
    duration = 600; auto = body(Array(100).fill('word').join(' '), 'en');
    await run();
    expect(urls).toHaveLength(3);
  });
  it('does not repeat a language that was already detected and heard a little', async () => {
    auto = body('喂喂', 'zh');
    await run();
    expect(urls).toHaveLength(1);
  });
});
