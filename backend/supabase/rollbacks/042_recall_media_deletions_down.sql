-- Undo of migrations/042_recall_media_deletions.sql. Roll the backend back first.
-- Refuses while deletions are pending: dropping the table would lose the only record of media still held by Recall.ai.

BEGIN;
DO $$
BEGIN
    IF to_regclass('public.recall_media_deletions') IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.recall_media_deletions WHERE status = 'pending') THEN
        RAISE EXCEPTION 'recall_media_deletions still has pending rows: finish or export them first';
    END IF;
END $$;
DROP TABLE IF EXISTS public.recall_media_deletions;
COMMIT;
