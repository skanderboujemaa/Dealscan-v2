-- LOCAL DISPOSABLE DATABASE ONLY (Supabase CLI on 127.0.0.1). Never run on a hosted or shared database.
-- Prepares a fresh local Supabase stack to receive the historical public-schema export.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'public')
     AND EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = 'public') THEN
    RAISE EXCEPTION 'Refused: public schema already has tables (run supabase db reset first)';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'sandbox_exec') THEN
    CREATE ROLE sandbox_exec NOLOGIN BYPASSRLS;
  END IF;
END $$;
DROP SCHEMA IF EXISTS public CASCADE;
