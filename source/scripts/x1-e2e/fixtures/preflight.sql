-- Explicit prerequisite from DEV, applied only in the throwaway clone.
-- Do not give sandbox_exec access to the restored database or future candidate objects.
REVOKE ALL ON SCHEMA public FROM sandbox_exec;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM sandbox_exec;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM sandbox_exec;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM sandbox_exec;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM sandbox_exec;
ALTER ROLE sandbox_exec NOBYPASSRLS;
-- No network or cron implementation; calls that unexpectedly require either fail.
CREATE SCHEMA IF NOT EXISTS cron;
