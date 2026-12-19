-- X1 0030.1. Apply only after backup and review of actual DEV ACLs.
BEGIN;
-- No client role needs TRUNCATE (which bypasses RLS), REFERENCES or TRIGGER.
REVOKE TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
-- No public client writes to engine-owned financial, receipt or catalogue data.
REVOKE INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
-- Preserve the existing profile-editing UI, restricted to mutable settings.
GRANT UPDATE (display_name,region,timezone,notifications_enabled,updated_at) ON public.profiles TO authenticated;
-- Remove direct reads on historical internal tables; service_role paths remain intact.
REVOKE SELECT ON public.audit_log, public.engine_controls, public.job_wakeups, public.notifications,
 public.policy_imports, public.price_observations, public.price_signals, public.price_watches,
 public.product_source_lookups, public.receipt_knowledge, public.refund_opportunities
 FROM PUBLIC, anon, authenticated;
-- Anonymous users retain public merchant/policy catalogue reads, not owner-specific data.
REVOKE SELECT ON public.profiles, public.receipts, public.receipt_analyses, public.receipt_items,
 public.jobs, public.job_events, public.refund_claims, public.refund_payments, public.user_roles, public.products FROM PUBLIC, anon;
-- Direct authenticated reads must obey both the existing owner policy AND a live session.
DO $guard$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['profiles','receipts','receipt_analyses','receipt_items','jobs','job_events','refund_claims','refund_payments','user_roles'] LOOP
  IF NOT EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname=t AND c.relrowsecurity) THEN RAISE EXCEPTION 'expected RLS on %',t; END IF;
  EXECUTE format('DROP POLICY IF EXISTS x1_active_session_required ON public.%I',t);
  EXECUTE format('CREATE POLICY x1_active_session_required ON public.%I AS RESTRICTIVE FOR ALL TO authenticated USING ((SELECT public.receipt_session_active())) WITH CHECK ((SELECT public.receipt_session_active()))',t);
 END LOOP;
END $guard$;
REVOKE EXECUTE ON FUNCTION public.price_watch_skip_fees() FROM PUBLIC, anon, authenticated;
COMMIT;
