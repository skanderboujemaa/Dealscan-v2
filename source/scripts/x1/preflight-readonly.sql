-- For a future explicit DEV review only. No customer details, no writes.
BEGIN READ ONLY;
SELECT table_name,column_name,data_type,is_nullable,column_default FROM information_schema.columns WHERE table_schema='public' AND table_name IN ('receipts','price_watches','refund_opportunities','refund_claims','refund_payments','audit_log') ORDER BY table_name,ordinal_position;
SELECT c.relname,c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('receipts','price_watches','refund_opportunities','refund_claims','refund_payments','audit_log');
SELECT schemaname,tablename,policyname,roles,cmd FROM pg_policies WHERE schemaname='public' AND tablename IN ('receipts','price_watches','refund_opportunities','refund_claims','refund_payments','audit_log');
SELECT rolname,rolbypassrls FROM pg_roles WHERE rolname IN ('anon','authenticated','service_role','sandbox_exec');
SELECT count(*) AS historical_unknown_total FROM public.receipts WHERE total_amount IS NULL;
SELECT count(*) AS historical_overlapping_watches FROM public.refund_opportunities f JOIN public.refund_claims c ON c.watch_id=f.watch_id WHERE f.status='refunded' AND EXISTS(SELECT 1 FROM public.refund_payments p WHERE p.claim_id=c.id);
ROLLBACK;
