// A recording deleted while its media is being fetched from Recall must not come back.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { FakeDb } from './helpers-fakeDb.js';

const h = vi.hoisted(() => ({ db: null as any, removed: [] as string[][], onUpload: () => {} }));
vi.mock('../src/lib/supabase.js', () => ({
  supabaseAdmin: {
    from: (t: string) => h.db.from(t),
    storage: { from: () => ({ upload: async () => { h.onUpload(); return { error: null }; }, remove: async (p: string[]) => { h.removed.push(p); return { error: null }; } }) },
  },
}));
const trigger = vi.hoisted(() => vi.fn());
vi.mock('../src/services/processingService.js', () => ({ triggerProcessing: trigger }));
vi.mock('../src/lib/alerts.js', () => ({ reportProviderHttpFailure: vi.fn(), reportAlert: vi.fn() }));
vi.mock('../src/config/index.js', () => ({ config: { RECALL_API_KEY: 'k', RECALL_REGION: 'us-west-2', STORAGE_BUCKET_AUDIO: 'recordings-audio' } }));
const { finalizeBotRecording } = await import('../src/services/recallService.js');

let db: FakeDb;
beforeEach(() => {
  db = new FakeDb(); h.db = db; h.removed = []; h.onUpload = () => {}; trigger.mockClear();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', vi.fn(async (url: string) => String(url).includes('/bot/')
    ? new Response(JSON.stringify({ video_url: 'https://media.test/a.mp4' }))
    : new Response('audio')));
});
afterEach(() => vi.unstubAllGlobals());

function seed() {
  const meeting = db.seed('meetings', { user_id: 'u1', title: 't', status: 'bot_left', recording_id: null });
  const run = db.seed('bot_runs', { meeting_id: meeting.id, recall_bot_id: 'bot-1', status: 'processing', error_code: null });
  return { meeting, run };
}

describe('finalizeBotRecording', () => {
  it('stores the recording as before when nothing was deleted', async () => {
    const { meeting, run } = seed();
    expect((await finalizeBotRecording({ ...run } as any, { ...meeting } as any)).outcome).toBe('finalized');
    expect(db.rows('recordings')).toHaveLength(1);
    expect(h.removed).toEqual([]);
    expect(trigger).toHaveBeenCalledTimes(1);
  });

  for (const [name, remove] of [
    ['recording', (run: any) => Object.assign(run, { status: 'cancelled', error_code: 'recording_deleted' })],
    ['meeting', () => { db.tables.bot_runs = []; }],
  ] as const) {
    it(`the ${name} was deleted during the download: the file is removed and no row is created`, async () => {
      const { meeting, run } = seed();
      h.onUpload = () => { remove(run); };
      expect(await finalizeBotRecording({ ...run } as any, { ...meeting } as any)).toEqual({ outcome: 'deleted' });
      expect(h.removed).toEqual([[`u1/${meeting.id}.mp4`]]);
      expect(db.rows('recordings')).toHaveLength(0);
      expect(trigger).not.toHaveBeenCalled();
    });
  }
});
