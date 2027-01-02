import { describe, it, expect, afterAll, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pgAvailable, startTestDb, type TestDb } from './helpers-pg.js';

const file = (f: string) => readFileSync(join(__dirname, '..', 'supabase', f), 'utf8');
const UP = 'migrations/043_recordings_client_id.sql';
const U1 = "'11111111-1111-4111-8111-111111111111'";
const U2 = "'22222222-2222-4222-8222-222222222222'";

describe.skipIf(!pgAvailable)('migration 043', () => {
  let db: TestDb;
  beforeAll(() => { db = startTestDb([]); db.sql(`ALTER TABLE recordings ADD COLUMN user_id uuid; INSERT INTO recordings VALUES (gen_random_uuid(), ${U1}), (gen_random_uuid(), ${U1});`); });
  afterAll(() => db?.stop());

  it('applies twice, keeps existing rows, allows one row per person and id, and rolls back', () => {
    db.sql(file(UP)); db.sql(file(UP));
    const add = (u: string) => db.sql(`INSERT INTO recordings (id, user_id, client_recording_id) VALUES (gen_random_uuid(), ${u}, 'same-id-1')`);
    add(U1); add(U2);
    expect(() => add(U1)).toThrow(/duplicate key/);
    expect(db.sql('SELECT count(*), count(client_recording_id) FROM recordings')).toBe('4|2');
    db.sql(file('rollbacks/043_recordings_client_id_down.sql'));
    expect(db.sql(`SELECT count(*) FROM information_schema.columns WHERE table_name = 'recordings' AND column_name = 'client_recording_id'`)).toBe('0');
    expect(db.sql('SELECT count(*) FROM recordings')).toBe('4');
  });
});
