import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pgAvailable, startTestDb, type TestDb } from './helpers-pg.js';

const file = (f: string) => readFileSync(join(__dirname, '..', 'supabase', f), 'utf8');
const UP = 'migrations/046_action_item_todos.sql';

describe.skipIf(!pgAvailable)('migration 046', () => {
  let db: TestDb;
  beforeAll(() => { db = startTestDb([]); db.sql('INSERT INTO recordings VALUES (gen_random_uuid()), (gen_random_uuid());'); });
  afterAll(() => db?.stop());

  it('applies twice, keeps existing rows NULL, the claim wins once, and rolls back', () => {
    db.sql(file(UP)); db.sql(file(UP));
    expect(db.sql('SELECT count(*), count(action_item_todos_at) FROM recordings')).toBe('2|0');
    const claim = `WITH r AS (SELECT id FROM recordings ORDER BY id LIMIT 1)
      UPDATE recordings SET action_item_todos_at = now() WHERE id = (SELECT id FROM r) AND action_item_todos_at IS NULL RETURNING id`;
    expect(db.sql(claim)).not.toBe('');
    expect(db.sql(claim)).toBe('');
    db.sql(file('rollbacks/046_action_item_todos_down.sql'));
    expect(db.sql(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'recordings' AND column_name = 'action_item_todos_at'`)).toBe('0');
    expect(db.sql('SELECT count(*) FROM recordings')).toBe('2');
  });
});
