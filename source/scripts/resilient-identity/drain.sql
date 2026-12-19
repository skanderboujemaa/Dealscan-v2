\set ON_ERROR_STOP on
CREATE FUNCTION pg_temp.ok(p boolean,msg text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF p IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',msg; END IF; RAISE NOTICE 'PASS: %',msg; END $$;
DO $$ DECLARE a uuid; j jsonb; n int:=0; BEGIN
 FOR a IN SELECT id FROM receipt_analyses LOOP PERFORM ds_identity_enqueue(a); END LOOP;
 PERFORM pg_temp.ok((SELECT count(*) FROM ds_identity_jobs)=159,'reconstitution des 159 tâches sans OCR');
 LOOP
   j:=ds_identity_claim(); EXIT WHEN j IS NULL;
   IF NOT ds_identity_finish((j->>'id')::uuid,(j->>'lease_token')::uuid,true) THEN RAISE EXCEPTION 'finish failed'; END IF;
   n:=n+1;
 END LOOP;
 PERFORM pg_temp.ok(n=159,'159 tâches réservées et clôturées en simulation SQL');
 PERFORM pg_temp.ok((SELECT count(*) FROM ds_identity_jobs WHERE state='done')=159,'file vide sans perte de tâches');
 -- failure reaches dead letter after 4 attempts, never retries endlessly
 UPDATE ds_identity_jobs SET state='queued', attempts=0,available_at=now() WHERE id=(SELECT min(id::text)::uuid FROM ds_identity_jobs);
 FOR k IN 1..4 LOOP
   j:=ds_identity_claim(); PERFORM ds_identity_finish((j->>'id')::uuid,(j->>'lease_token')::uuid,false,'simulated_failure');
   UPDATE ds_identity_jobs SET available_at=now()-interval '1 second' WHERE id=(j->>'id')::uuid;
 END LOOP;
 PERFORM pg_temp.ok((SELECT count(*) FROM ds_identity_jobs WHERE state='dead' AND attempts=4)=1,'quatre échecs bornés et historique conservé');
 PERFORM pg_temp.ok(ds_identity_claim() IS NULL,'aucune boucle après échecs');
END $$;
