// The bot time of a deleted meeting still counts this month (bot_usage_kept, migration 045).
import { describe, it, expect, vi, beforeEach, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { FakeDb } from './helpers-fakeDb.js';
import { pgAvailable, startTestDb, type TestDb } from './helpers-pg.js';

process.env.NODE_ENV = 'development';
process.env.SUPABASE_URL ??= 'https://dummy.supabase.co';
process.env.SUPABASE_ANON_KEY ??= 'dummy';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'dummy';
const h = vi.hoisted(() => ({ db: null as any }));
vi.mock('../src/lib/supabase.js', () => ({ get supabaseAdmin() { return h.db; } }));
const alerts = vi.hoisted(() => ({ reportAlert: vi.fn(), reportProviderHttpFailure: vi.fn(), reportProviderFailure: vi.fn() }));
vi.mock('../src/lib/alerts.js', () => alerts);
vi.mock('../src/lib/failureReporter.js', () => ({ reportBackendError: vi.fn(), reportFailure: vi.fn() }));
const cap = await import('../src/services/botUsageCap.js');
const { USER_TABLES } = await import('../src/services/accountPurgeAdapters.js');

const U = '11111111-1111-4111-8111-111111111111';
const M = '22222222-2222-4222-8222-222222222222';
const NOW = new Date('2026-12-15T12:00:00Z');
let db: FakeDb;
beforeEach(() => {
  db = new FakeDb(); h.db = db; alerts.reportAlert.mockClear();
  for (const m of ['log', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation(() => {});
});
const run = (o: Record<string, unknown>) => db.seed('bot_runs', { user_id: U, meeting_id: M, status: 'completed', joined_at: '2026-12-10T10:00:00Z', left_at: '2026-12-10T10:50:00Z', ...o });
const used = async () => (await cap.checkBotMonthlyCap(U, NOW)).usedMinutes;

describe('keepBotUsage', () => {
  it('the same minutes before, between and after the delete', async () => {
    run({});
    run({ joined_at: '2026-12-11T10:00:00Z', left_at: null, duration_seconds: 600 });
    expect(await used()).toBe(60);
    await cap.keepBotUsage(U, M, NOW);
    await cap.keepBotUsage(U, M, NOW);
    expect(db.rows('bot_usage_kept')).toHaveLength(2);
    expect(await used()).toBe(60); // both copies present: counted once
    db.tables.bot_runs = [];
    expect(await used()).toBe(60);
  });

  it('a bot still in the call counts up to now; one that never joined, or lost its end, keeps nothing', async () => {
    run({ status: 'recording', joined_at: '2026-12-15T11:30:00Z', left_at: null });
    run({ status: 'failed', joined_at: null, left_at: null });
    run({ status: 'recording', joined_at: '2026-12-01T10:00:00Z', left_at: null });
    await cap.keepBotUsage(U, M, NOW);
    expect(db.rows('bot_usage_kept')).toMatchObject([{ joined_at: '2026-12-15T11:30:00Z', left_at: '2026-12-15T12:00:00.000Z' }]);
  });

  it("last month's and another person's kept time do not count; without the table the runs still do", async () => {
    db.seed('bot_usage_kept', { run_id: 'a', user_id: U, joined_at: '2026-11-30T10:00:00Z', left_at: '2026-11-30T11:00:00Z' });
    db.seed('bot_usage_kept', { run_id: 'b', user_id: M, joined_at: '2026-12-10T10:00:00Z', left_at: '2026-12-10T11:00:00Z' });
    run({});
    expect(await used()).toBe(50);
    db.missingTables.add('bot_usage_kept');
    expect(await used()).toBe(50);
    expect(alerts.reportAlert).toHaveBeenCalledWith('bot_cap', 'BOT_USAGE_KEPT_LOOKUP_FAILED', {}, 60 * 60_000);
  });

  it('account deletion removes it', () => {
    expect(USER_TABLES).toContainEqual({ table: 'bot_usage_kept', col: 'user_id' });
  });
});

describe.skipIf(!pgAvailable)('migration 045', () => {
  const file = (f: string) => readFileSync(join(__dirname, '..', 'supabase', f), 'utf8');
  let pg: TestDb;
  beforeAll(() => { pg = startTestDb(['migrations/045_bot_usage_kept.sql']); });
  afterAll(() => pg?.stop());

  it('applies twice, is closed to clients, goes with the account, and rolls back', () => {
    pg.sql(file('migrations/045_bot_usage_kept.sql'));
    pg.sql(`INSERT INTO auth.users VALUES ('${U}'); SET ROLE service_role; INSERT INTO bot_usage_kept VALUES ('${M}', '${U}', now() - interval '1 hour', now());`);
    expect(pg.sql(`SELECT string_agg(column_name, ',' ORDER BY ordinal_position) FROM information_schema.columns WHERE table_name = 'bot_usage_kept'`)).toBe('run_id,user_id,joined_at,left_at');
    expect(() => pg.sql('SET ROLE authenticated; SELECT * FROM bot_usage_kept')).toThrow(/permission denied/);
    pg.sql(`DELETE FROM auth.users`);
    expect(pg.sql('SELECT count(*) FROM bot_usage_kept')).toBe('0');
    pg.sql(file('rollbacks/045_bot_usage_kept_down.sql'));
    expect(pg.sql(`SELECT to_regclass('public.bot_usage_kept') IS NULL`)).toBe('t');
  });
});
