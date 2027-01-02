-- Pins search_path on the 59 public functions the Supabase security advisor flagged as role-mutable (handle_new_user is
-- pinned in 048). Many are owned by other services that share this database (asa_/keyword_ ad optimizer, rpc_get_*
-- growth dashboards); they are listed here because this repo holds this project's migrations.
-- Search path: public, extensions, pg_temp (the same schemas the API roles already use, minus "$user"; pg_temp last so
-- a temp table cannot shadow a real one). Each body was checked on 2026-12-18 (every bare name matched
-- against the catalog; the few hits read by hand): bare names resolve in public, extensions or pg_catalog, and other
-- schemas are always written out (auth.uid(), auth.users). None is fired by an auth or storage trigger. Advisor 0011.
-- Skipped, left unpinned:
--   phone_limits(), phone_limits2(), phone_trial_limits(): IMMUTABLE LANGUAGE sql constants that touch no table, so the
--   search_path cannot change what they do; a SET clause would stop the planner inlining them.
-- Metadata only (no table locks, no rewrites). Safe to run more than once. Undo: ../rollbacks/049_pin_function_search_path_down.sql.

BEGIN;
ALTER FUNCTION public.claim_outreach_code(p_app text, p_email text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_cluster_performance(p_product_id uuid, p_lookback_days integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_experiment_keywords(p_product_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_keyword_aggregates(p_product_id uuid, p_lookback_days integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_keyword_lifecycle_summary(p_product_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.get_keyword_subscribers(p_product_id uuid, p_keyword_id text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_assign_route(p_user uuid, p_phone uuid, p_remote_hash text, p_country text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_audience() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_book_rent(p_number uuid, p_require_room boolean) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_budget(p_user uuid, p_number_hash text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_claim_call(p_call uuid, p_user uuid, p_call_sid text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_free_short_calls(p_user uuid, p_number_hash text, p_month date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_funnel(p_since timestamp with time zone) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_halt(p_reason text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_minutes_shown(p_user uuid, p_number_hash text, p_month date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_minutes_used(p_user uuid, p_number_hash text, p_month date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_month(p_at timestamp with time zone) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_month_spent(p_month date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_notice_served(p_call uuid, p_parent_call_sid text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_release_call(p_call uuid, p_user uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_release_draft(p_ledger_id bigint) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_release_rent(p_number uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_release_stale() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_release_verification(p_ledger_id bigint) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_reserve_call(p_call uuid, p_user uuid, p_from_hash text, p_dest_hash text, p_from text, p_to text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_reserve_draft(p_user uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_reserve_leg(p_kind text, p_call uuid, p_user uuid, p_number_id uuid, p_user_hash text, p_remote_hash text, p_from text, p_to text, p_call_sid text, p_company boolean) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_reserve_verification(p_user uuid, p_number_hash text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_settle_call(p_call uuid, p_app_seconds integer, p_talk_seconds integer, p_unknown boolean) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_settle_leg(p_call uuid, p_seconds integer, p_unknown boolean) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_step_counts(p_since timestamp with time zone) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_sub_left(p_user uuid, p_what text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_trial_cancel(p_user uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_trial_end(p_user uuid, p_reason text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_trial_start(p_user uuid, p_number_hash text, p_dry boolean) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_trial_state(p_user uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_trial_sweep(p_switched_off boolean) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.phone_trial_used_seconds(p_user uuid, p_since timestamp with time zone) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_allocator_inputs(p_product_id uuid, lookback_days integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_asa_daily_metrics_for_connector(p_since date, p_until date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_budget_decisions(p_product_id uuid, p_limit integer, p_offset integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_budget_timeline(p_product_id uuid, date_from date, date_to date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_country_revenue(p_product_id uuid, p_days integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_geo_country_totals(date_from date, date_to date, p_product_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_geo_funnel(date_from date, date_to date, p_product_id uuid) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_latest_growth_decisions() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_latest_revenuecat_metrics() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_platform_summary(p_product_id uuid, date_from date, date_to date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_product_allocation_history(date_from date, date_to date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_product_revenue_summary(p_days integer) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_get_product_summary(date_from date, date_to date) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_insert_metrics_batch(jsonb_rows jsonb) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.rpc_log_budget_decision(p_run_id uuid, p_inputs_json jsonb, p_outputs_json jsonb, p_diff_json jsonb, p_reason text, p_status text) SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.set_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_keyword_clusters_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_keyword_lifecycle_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_todos_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_updated_at() SET search_path = public, extensions, pg_temp;
ALTER FUNCTION public.update_updated_at_column() SET search_path = public, extensions, pg_temp;
COMMIT;
