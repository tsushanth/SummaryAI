-- Undo of migrations/046_action_item_todos.sql. Loses only the marks; the automatic path then creates nothing
-- (it needs the column) and the button keeps working.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.recordings DROP COLUMN IF EXISTS action_item_todos_at;
COMMIT;
