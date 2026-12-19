\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.ok(p boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
DO $$ DECLARE j record; k jsonb; n int:=0; BEGIN
 PERFORM pg_temp.ok((SELECT count(*)=4 AND count(DISTINCT lease_merchant_id)=4 FROM ds_identity_jobs WHERE state='running'),'4 active workers, 4 different merchants');
 PERFORM pg_temp.ok(ds_x1_identity_claim() IS NULL,'fifth worker refused');
 FOR j IN SELECT id,lease_token FROM ds_identity_jobs WHERE state='running' LOOP
  PERFORM pg_temp.ok(ds_identity_finish(j.id,j.lease_token,true),'parallel worker completed');
 END LOOP;
 LOOP
  k:=ds_x1_identity_claim(); EXIT WHEN k IS NULL;
  IF NOT ds_identity_finish((k->>'id')::uuid,(k->>'lease_token')::uuid,true) THEN RAISE EXCEPTION 'drain failed'; END IF;
  n:=n+1;
 END LOOP;
 PERFORM pg_temp.ok(n=7,'remaining seven of twelve synthetic jobs drained');
 PERFORM pg_temp.ok((SELECT count(*)=12 FROM ds_identity_jobs WHERE reference LIKE 'x23-%' AND state='done'),'all 12 jobs retained and completed');
 PERFORM ds_x1_identity_set_mode('paused');
END $$;
