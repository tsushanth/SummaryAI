import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pgAvailable, startTestDb, type TestDb } from './helpers-pg.js';

const file = (f: string) => readFileSync(join(__dirname, '..', 'supabase', f), 'utf8');
const UP = 'migrations/042_recall_media_deletions.sql';
const DOWN = 'rollbacks/042_recall_media_deletions_down.sql';

describe.skipIf(!pgAvailable)('migration 042', () => {
  let db: TestDb;
  beforeAll(() => { db = startTestDb([UP]); });
  afterAll(() => db?.stop());

  it('applies twice, queues a bot once, is closed to clients, and rolls back only when nothing is pending', () => {
    db.sql(file(UP));
    const add = `INSERT INTO recall_media_deletions (recall_bot_id, reason, stop_bot) VALUES ('bot-1', 'recording_deleted', false) ON CONFLICT (recall_bot_id) DO NOTHING;`;
    db.sql(add); db.sql(add);
    expect(db.sql('SELECT status, attempts, next_attempt_at <= now() FROM recall_media_deletions')).toBe('pending|0|t');
    expect(() => db.sql('SET ROLE authenticated; SELECT * FROM recall_media_deletions')).toThrow(/permission denied/);
    expect(() => db.sql(file(DOWN))).toThrow(/pending rows/);
    db.sql(`UPDATE recall_media_deletions SET status = 'done'`);
    db.sql(file(DOWN));
    expect(db.sql(`SELECT to_regclass('public.recall_media_deletions') IS NULL`)).toBe('t');
  });
});
