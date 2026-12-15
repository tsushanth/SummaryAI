import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pgAvailable, startTestDb, type TestDb } from './helpers-pg.js';

const read = (p: string) => readFileSync(join(__dirname, '..', 'supabase', p), 'utf8');
const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';

describe.skipIf(!pgAvailable)('migration 042', () => {
  let db: TestDb;
  beforeAll(() => {
    db = startTestDb(['migrations/027_activation_events.sql', 'migrations/042_bot_plan.sql', 'migrations/042_bot_plan.sql']);
    db.sql(`insert into auth.users values ('${A}'), ('${B}')`);
  }, 60_000);
  afterAll(() => db?.stop());
  const insert = (user: string, hash: string) =>
    db.sql(`set role service_role; insert into bot_plan_purchases (user_id, product_id, token_hash, purchase_token, state, expires_at) values ('${user}','monthly','${hash}','t','S', now())`);

  it('one token belongs to one account', () => {
    insert(A, 'h1');
    expect(() => insert(B, 'h1')).toThrow(/unique/);
  });
  it('clients cannot read or write it', () => {
    for (const role of ['anon', 'authenticated']) expect(() => db.sql(`set role ${role}; select * from bot_plan_purchases`)).toThrow(/permission denied/);
  });
  it('allows the new event names and the old ones, nothing else', () => {
    const ev = (n: string) => db.sql(`insert into activation_events (anon_id, name) values ('0123456789abcdef', '${n}')`);
    for (const n of ['landed', 'upload_chosen', 'phone_step', 'bot_plan_step', 'next_meeting_step']) ev(n);
    expect(() => ev('junk')).toThrow(/check/);
  });
  it('rolls back with event rows present', () => {
    db.sql(read('rollbacks/042_bot_plan_down.sql'));
    expect(db.sql(`select to_regclass('public.bot_plan_purchases') is null`)).toBe('t');
  });
});
