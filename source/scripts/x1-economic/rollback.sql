-- Remove only this guard. Keep unsafe aggregate reconciliation closed on rollback.
BEGIN;
DO $x1$
DECLARE d text; needle text := $new$ -- X1_ECONOMIC_GUARD_BEGIN
 IF EXISTS(SELECT 1 FROM public.ds_ident_attempt pending JOIN public.ds_ident_grant owner_grant ON owner_grant.id=pending.grant_id
   WHERE owner_grant.provider='bluecart' AND pending.state IN ('reserved','uncertain')) THEN RETURN; END IF;
 -- X1_ECONOMIC_GUARD_END
 IF p_operation='detail' THEN$new$; replacement text := $old$ IF p_operation='detail' THEN$old$;
BEGIN
 d := pg_get_functiondef('public.ds_ident_reserve_bound(uuid,uuid,text,text,text,text)'::regprocedure);
 IF (length(d)-length(replace(d,needle,'')))/length(needle)<>1 THEN RAISE EXCEPTION 'guard not found'; END IF;
 EXECUTE replace(d,needle,replacement);
END $x1$;
DROP INDEX public.ds_x1_economic_pending_ident;
COMMIT;
