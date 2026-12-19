\set ON_ERROR_STOP on
DO $$ BEGIN
 IF ds_x1_identity_claim() IS NOT NULL THEN RAISE EXCEPTION 'unexpected extra job'; END IF;
 IF (SELECT count(*) FROM ds_identity_jobs WHERE reference LIKE 'x24-active-%' AND state='done' AND attempts=1)<>10000 THEN RAISE EXCEPTION 'missing or duplicated completion'; END IF;
 IF (SELECT count(*) FROM ds_identity_jobs WHERE reference LIKE 'x24-invalid-%' AND state='dead' AND attempts=0)<>2 THEN RAISE EXCEPTION 'invalid work was not safely discarded'; END IF;
 IF EXISTS(SELECT 1 FROM net.calls) THEN RAISE EXCEPTION 'unexpected HTTP wake'; END IF;
 RAISE NOTICE 'PASS: 10000 tasks exactly once, 2 invalid never claimed, no simulated HTTP calls';
 PERFORM ds_x1_identity_set_mode('paused');
END $$;
