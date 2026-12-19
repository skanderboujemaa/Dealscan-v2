-- RE-13: ISOLATED TEST DATABASE ONLY. Apply after draft 0027, never in production.
-- No mass update, no Wallet mutation. Old watches remain unchanged until explicitly reprocessed.
-- New candidates are inert, including after a scheduler updates purchase_date to itself.
BEGIN;
CREATE OR REPLACE FUNCTION public.set_price_watch_policy()
RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
DECLARE d date;
BEGIN
 SELECT public.price_watch_deadline(r.merchant_id,NEW.purchase_date,c.channel) INTO d
 FROM public.receipts r LEFT JOIN public.price_contexts c ON c.id=NEW.price_context_id WHERE r.id=NEW.receipt_id;
 NEW.watch_until := coalesce(d,NEW.purchase_date);
 IF d IS NULL THEN NEW.status := 'policy_unknown';
 ELSIF d < (clock_timestamp() AT TIME ZONE 'UTC')::date THEN NEW.status := 'expired';
 ELSE NEW.status := 'not_monitored'; END IF;
 -- Pilot never activates a live watch. Reservations are independent of watch status.
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.set_price_watch_policy() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.set_price_watch_policy() TO service_role;
COMMIT;
