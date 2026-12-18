-- When to-dos were made from a recording's summary action items (automatically after the summary, or with the button).
-- The automatic path (backend/src/services/actionItemTodos.ts) claims it with
-- `UPDATE recordings SET action_item_todos_at = now() WHERE id = $1 AND action_item_todos_at IS NULL`, so it runs at most
-- once per recording: a re-summarise or re-process never brings back a to-do the person deleted.
-- Additive, nullable, no default, no index (only ever read by primary key): a metadata-only change on a live table.
-- Safe to run more than once. Undo: ../rollbacks/046_action_item_todos_down.sql.
--
-- The backend works with and without this column (without it, nothing is created automatically; the button still works),
-- so either may go first. Existing rows keep NULL: there is no backfill, only summaries completed after the deploy.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.recordings ADD COLUMN IF NOT EXISTS action_item_todos_at timestamptz;

COMMIT;
