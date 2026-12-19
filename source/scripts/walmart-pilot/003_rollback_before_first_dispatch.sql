-- Only valid before a real collection dispatch. Run as migration owner in a transaction.
-- If any dispatch exists, do not erase audit history; disable pilot and prepare a forward correction instead.
DO $$ BEGIN
 IF EXISTS(SELECT 1 FROM public.pe22_dispatches WHERE shared_quota_id IS NOT NULL) THEN RAISE EXCEPTION 'shared quota history present: rollback forbidden'; END IF;
 IF EXISTS(SELECT 1 FROM public.launch_pilot_control WHERE collection_enabled OR collection_publish) THEN RAISE EXCEPTION 'disable pilot before rollback'; END IF;
END $$;
DROP FUNCTION public.ds_walmart_publish(uuid,integer,uuid,jsonb);
DROP FUNCTION public.ds_walmart_prepare(text,timestamptz,integer);
DROP TRIGGER ds_shared_collection_settle ON public.pe22_dispatches;
DROP FUNCTION public.ds_shared_collection_settle();
DROP FUNCTION public.pe22_dispatch(uuid,text,integer);
ALTER FUNCTION public.pe22_dispatch_before_shared_quota(uuid,text,integer) RENAME TO pe22_dispatch;
GRANT EXECUTE ON FUNCTION public.pe22_dispatch(uuid,text,integer) TO service_role;
DROP FUNCTION public.ds_ident_reserve_quota(uuid,uuid,text);
ALTER FUNCTION public.ds_ident_reserve_quota_before_collection(uuid,uuid,text) RENAME TO ds_ident_reserve_quota;
-- Zero-rate entries cannot have existed before this migration. No historical ledger is removed.
DELETE FROM public.pe33_rates WHERE provider='bluecart_walmart_ca' AND cad_per_credit=0;
ALTER TABLE public.pe33_rates DROP CONSTRAINT pe33_rates_cad_per_credit_check;
ALTER TABLE public.pe33_rates ADD CONSTRAINT pe33_rates_cad_per_credit_check CHECK(cad_per_credit>0 AND cad_per_credit::text NOT IN ('NaN','Infinity','-Infinity'));
ALTER TABLE public.pe22_dispatches DROP COLUMN shared_quota_id;
ALTER TABLE public.launch_pilot_control DROP COLUMN collection_enabled,DROP COLUMN collection_quota_id,DROP COLUMN collection_expires_at,DROP COLUMN collection_free_evidence,DROP COLUMN collection_max_calls,DROP COLUMN collection_publish,DROP COLUMN collection_internal_rights_ref;
