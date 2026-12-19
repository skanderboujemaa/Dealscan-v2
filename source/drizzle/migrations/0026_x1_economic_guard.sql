-- X1 0026: fail closed on ambiguous BlueCart billing; no new rights or activation.
BEGIN;
CREATE INDEX ds_x1_economic_pending_ident ON public.ds_ident_attempt(grant_id) WHERE state IN ('reserved','uncertain');
DO $x1$
DECLARE d text; needle text := $old$ IF p_operation='detail' THEN$old$; replacement text := $new$ -- X1_ECONOMIC_GUARD_BEGIN
 IF EXISTS(SELECT 1 FROM public.ds_ident_attempt pending JOIN public.ds_ident_grant owner_grant ON owner_grant.id=pending.grant_id
   WHERE owner_grant.provider='bluecart' AND pending.state IN ('reserved','uncertain')) THEN RETURN; END IF;
 -- X1_ECONOMIC_GUARD_END
 IF p_operation='detail' THEN$new$;
BEGIN
 d := pg_get_functiondef('public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text)'::regprocedure);
 IF strpos(d,'X1_ECONOMIC_GUARD_BEGIN')<>0 OR (length(d)-length(replace(d,needle,'')))/length(needle)<>1 THEN
   RAISE EXCEPTION 'unexpected bound reservation definition';
 END IF;
 IF strpos(d,'PERFORM 1 FROM public.pe33_budget WHERE public.pe33_budget.id=1 FOR UPDATE;')=0 THEN
   RAISE EXCEPTION 'missing budget lock';
 END IF;
 EXECUTE replace(d,needle,replacement);
END $x1$;
-- A privileged operator may review historical evidence; runtime role cannot release from an aggregate counter.
REVOKE ALL ON FUNCTION public.ds_ident_reconcile(uuid,integer,integer,jsonb) FROM PUBLIC,anon,authenticated,service_role;
COMMIT;
