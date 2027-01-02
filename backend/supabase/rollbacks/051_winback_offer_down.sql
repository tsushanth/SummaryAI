-- Rollback for migrations/051_winback_offer.sql. Loses the win-back offer record (who was scored, shown, held out,
-- who accepted). With the tables gone nobody is eligible and the app shows the plain bot plan offer.
drop table if exists public.offer_events;
drop table if exists public.offer_grants;
