-- Run only after shadow.sql in disposable PostgreSQL DEV. Rolls back test data.
BEGIN;
DO $$
DECLARE a uuid:='00000000-0000-0000-0000-000000000001'; b uuid:='00000000-0000-0000-0000-000000000002'; op uuid:='00000000-0000-0000-0000-000000000003';
BEGIN
 INSERT INTO dealscan_pe_shadow.watch_budget(watch_id) VALUES(a),(b);
 ASSERT dealscan_pe_shadow.reserve(op,ARRAY[b,a],3001);
 ASSERT (SELECT sum(used_microcad) FROM dealscan_pe_shadow.watch_budget WHERE watch_id IN(a,b))=3001;
 ASSERT NOT dealscan_pe_shadow.reserve(op,ARRAY[a,b],3001);
 ASSERT NOT dealscan_pe_shadow.settle(op,NULL);
 ASSERT dealscan_pe_shadow.settle(op,1001);
 ASSERT dealscan_pe_shadow.settle(op,1001);
 ASSERT (SELECT sum(used_microcad) FROM dealscan_pe_shadow.watch_budget WHERE watch_id IN(a,b))=1001;
 BEGIN
  PERFORM dealscan_pe_shadow.reserve('00000000-0000-0000-0000-000000000004',ARRAY[a],5001);
  RAISE EXCEPTION 'expected budget rejection' USING ERRCODE='P0002';
 EXCEPTION WHEN raise_exception THEN
  IF SQLERRM<>'budget exceeded' THEN RAISE; END IF;
 END;
 ASSERT NOT EXISTS(SELECT 1 FROM dealscan_pe_shadow.operation WHERE operation_id='00000000-0000-0000-0000-000000000004');
END $$;
ROLLBACK;
