-- Laboratory only. No refunds are deleted or rewritten. Rolling back disables the guards.
BEGIN;
DROP TRIGGER ds_x1_guard_payment ON public.refund_payments;
DROP TRIGGER ds_x1_audit_fiche ON public.refund_opportunities;
DROP TRIGGER ds_x1_guard_fiche ON public.refund_opportunities;
DROP FUNCTION public.ds_x1_record_payment(uuid,text,numeric);
DROP FUNCTION public.ds_x1_declare_refund(uuid,uuid,numeric,boolean);
DROP FUNCTION public.ds_x1_guard_payment();
DROP FUNCTION public.ds_x1_audit_fiche();
DROP FUNCTION public.ds_x1_guard_fiche();
DROP FUNCTION public.ds_x1_receipt_remaining(uuid,uuid,uuid,uuid);
DROP INDEX public.ds_x1_fiche_receipt,public.ds_x1_watch_receipt,public.ds_x1_watch_scan,public.ds_x1_fiche_expiry;
COMMIT;
