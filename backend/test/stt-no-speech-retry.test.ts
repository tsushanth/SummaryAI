// NO_SPEECH_SONIOX_RETRY: one Soniox retry when Deepgram returns an empty transcript for audio of 10 s or more. Fake providers only.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../src/lib/alerts.js', async (orig) => ({ ...(await orig<any>()), reportAlert: vi.fn(), reportProviderFailure: vi.fn(), reportProviderHttpFailure: vi.fn() }));
const cfg: any = { DEEPGRAM_API_KEY: 'dg-test' };
vi.mock('../src/config/index.js', () => ({ config: cfg }));
vi.mock('../src/lib/supabase.js', () => ({ supabaseAdmin: { from: () => { throw new Error('supabase must not be used in these tests'); } } }));

const stt = await import('../src/services/stt/index.js');

const words = (over: any = {}) => ({
  segments: [{ id: 'i', speaker_label: 'Speaker 0', speaker_index: 0, text: 'hello there', start_time: 0, end_time: 3, confidence: 0.9 }],
  fullText: 'hello there', wordCount: 2, speakerCount: 1, detectedLanguage: 'en', durationSeconds: 3494, ...over,
});
const empty = (over: any = {}) => ({ segments: [], fullText: '', wordCount: 0, speakerCount: 1, detectedLanguage: 'en', durationSeconds: 3494, ...over });
const provider = (name: string, model: string, fn: any) => ({ name, model, transcribe: vi.fn(fn) });

let dg: any, sx: any, env: Record<string, string | undefined>;
const deps = () => ({ deepgram: dg, soniox: sx, shadowStore: { count: vi.fn(), insert: vi.fn() }, env: env as any, random: () => 0.5 });
const blob = new Blob(['a']);

beforeEach(() => {
  cfg.DEEPGRAM_API_KEY = 'dg-test';
  dg = provider('deepgram', 'nova-2', async () => empty());
  sx = provider('soniox', 'stt-async-v6', async () => words());
  env = { NO_SPEECH_SONIOX_RETRY: 'true', SONIOX_API_KEY: 'sx-test' };
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe('isNoSpeechSonioxRetryEnabled', () => {
  it.each([[undefined, false], ['', false], ['false', false], ['0', false], ['yes', false], ['true', true], [' TRUE ', true], ['1', true]])('%j -> %s', (v, on) => {
    expect(stt.isNoSpeechSonioxRetryEnabled({ NO_SPEECH_SONIOX_RETRY: v } as any)).toBe(on);
  });
});

describe('NO_SPEECH_SONIOX_RETRY', () => {
  it('Deepgram empty, Soniox has words: the Soniox transcript is used and labelled soniox', async () => {
    const r = await stt.transcribeAudio(blob, 'u/a.m4a', { durationHintSeconds: 3494 }, deps());
    expect(r.provider).toBe('soniox');
    expect(r.model).toBe('stt-async-v6');
    expect(r.transcript.wordCount).toBe(2);
    expect(r.providersCalled).toEqual(['deepgram', 'soniox']);
    expect(dg.transcribe).toHaveBeenCalledTimes(1);
    expect(sx.transcribe).toHaveBeenCalledTimes(1);
  });

  it('forwards the options (language hint) to Soniox', async () => {
    await stt.transcribeAudio(blob, 'u/a.m4a', { durationHintSeconds: 3494, languageHints: ['es'] }, deps());
    expect(sx.transcribe).toHaveBeenCalledWith(blob, 'u/a.m4a', { languageHints: ['es'] });
    expect(dg.transcribe).toHaveBeenCalledWith(blob, 'u/a.m4a', { languageHints: ['es'] });
  });

  it('both empty: the original empty Deepgram result is returned (caller writes NO_SPEECH) and Soniox is called exactly once', async () => {
    sx.transcribe.mockResolvedValue(empty());
    const r = await stt.transcribeAudio(blob, 'a.m4a', {}, deps());
    expect(r.provider).toBe('deepgram');
    expect(r.transcript.wordCount).toBe(0);
    expect(sx.transcribe).toHaveBeenCalledTimes(1);
    expect(dg.transcribe).toHaveBeenCalledTimes(1);
  });

  it('Soniox throws: the empty Deepgram result is returned, no throw, no second try', async () => {
    sx.transcribe.mockRejectedValue(new Error('Soniox API error: 500'));
    const r = await stt.transcribeAudio(blob, 'a.m4a', {}, deps());
    expect(r.provider).toBe('deepgram');
    expect(r.transcript.wordCount).toBe(0);
    expect(sx.transcribe).toHaveBeenCalledTimes(1);
  });

  it('uses the client-reported duration when Deepgram reports none', async () => {
    dg.transcribe.mockResolvedValue(empty({ durationSeconds: null }));
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 2531 }, deps());
    expect(r.provider).toBe('soniox');
  });

  it('exactly 10 s retries; 9.9 s (a tap) does not', async () => {
    dg.transcribe.mockResolvedValue(empty({ durationSeconds: 10 }));
    expect((await stt.transcribeAudio(blob, 'a.m4a', {}, deps())).provider).toBe('soniox');
    sx.transcribe.mockClear();
    dg.transcribe.mockResolvedValue(empty({ durationSeconds: 9.9 }));
    expect((await stt.transcribeAudio(blob, 'a.m4a', {}, deps())).provider).toBe('deepgram');
    expect(sx.transcribe).not.toHaveBeenCalled();
  });

  // 2026-12-16..23: four people's FIRST recordings (10-52 s, speech audible, one French clip auto-detected as Portuguese) came back
  // with 0 words and ended as NO_SPEECH; none of them recorded again. The retry used to start at 120 s only.
  it.each([[10], [16], [43], [52]])('a short first recording (%i s) with no words from Deepgram gets the Soniox retry', async (s) => {
    dg.transcribe.mockResolvedValue(empty({ durationSeconds: s }));
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: s }, deps());
    expect(r.provider).toBe('soniox');
    expect(sx.transcribe).toHaveBeenCalledTimes(1);
  });

  it('an empty tap under 10 s: no retry', async () => {
    dg.transcribe.mockResolvedValue(empty({ durationSeconds: 4 }));
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 4 }, deps());
    expect(r.provider).toBe('deepgram');
    expect(sx.transcribe).not.toHaveBeenCalled();
  });

  it('unknown duration: no retry', async () => {
    dg.transcribe.mockResolvedValue(empty({ durationSeconds: null }));
    await stt.transcribeAudio(blob, 'a.m4a', {}, deps());
    expect(sx.transcribe).not.toHaveBeenCalled();
  });

  it.each([[undefined], [''], ['false'], ['0']])('flag %j: no retry, behaviour identical to today', async (v) => {
    env.NO_SPEECH_SONIOX_RETRY = v;
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 3494 }, deps());
    expect(r).toEqual({ transcript: empty(), provider: 'deepgram', model: 'nova-2' });
    expect(sx.transcribe).not.toHaveBeenCalled();
  });

  it.each([[undefined], [''], ['   ']])('Soniox not configured (key %j): no retry, empty Deepgram result kept', async (k) => {
    env.SONIOX_API_KEY = k;
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 3494 }, deps());
    expect(r.provider).toBe('deepgram');
    expect(sx.transcribe).not.toHaveBeenCalled();
  });

  it('Deepgram returns words: Soniox is never called', async () => {
    dg.transcribe.mockResolvedValue(words());
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 3494 }, deps());
    expect(r.provider).toBe('deepgram');
    expect(r.providersCalled).toBeUndefined();
    expect(sx.transcribe).not.toHaveBeenCalled();
  });

  it('a Deepgram failure still propagates unchanged and Soniox is not tried', async () => {
    const boom = new Error('Deepgram API error: 500 - x');
    dg.transcribe.mockRejectedValue(boom);
    await expect(stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 3494 }, deps())).rejects.toBe(boom);
    expect(sx.transcribe).not.toHaveBeenCalled();
  });

  it('STT_PROVIDER=soniox: the retry path is not used (existing Soniox -> Deepgram fallback only)', async () => {
    env.STT_PROVIDER = 'soniox';
    sx.transcribe.mockResolvedValue(words());
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 3494 }, deps());
    expect(r.provider).toBe('soniox');
    expect(sx.transcribe).toHaveBeenCalledTimes(1);
    expect(dg.transcribe).not.toHaveBeenCalled();
  });

  it('STT_PROVIDER=soniox, Soniox empty: Deepgram is the fallback and Soniox is NOT called a second time', async () => {
    env.STT_PROVIDER = 'soniox';
    sx.transcribe.mockResolvedValue(empty());
    dg.transcribe.mockResolvedValue(empty());
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 3494 }, deps());
    expect(r.provider).toBe('deepgram');
    expect(sx.transcribe).toHaveBeenCalledTimes(1);
    expect(dg.transcribe).toHaveBeenCalledTimes(1);
  });

  it('STT_PROVIDER=shadow: no retry', async () => {
    env.STT_PROVIDER = 'shadow';
    const r = await stt.transcribeAudio(blob, 'a.m4a', { durationHintSeconds: 3494 }, deps());
    expect(r.provider).toBe('deepgram');
    expect(sx.transcribe).not.toHaveBeenCalled();
  });
});
