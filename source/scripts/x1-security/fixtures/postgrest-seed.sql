-- Disposable lab only. No production user, object, or token.
DO $$ BEGIN CREATE ROLE authenticator LOGIN NOINHERIT; EXCEPTION WHEN duplicate_object THEN NULL; END $$;
GRANT anon,authenticated,service_role TO authenticator;
GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
TRUNCATE public.user_roles,auth.sessions,storage.objects;
INSERT INTO public.user_roles VALUES
 ('10000000-0000-4000-8000-000000000001','user'),
 ('10000000-0000-4000-8000-000000000002','admin');
INSERT INTO auth.sessions VALUES
 ('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001',now()+interval '1 hour'),
 ('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002',now()-interval '1 hour');
INSERT INTO storage.objects VALUES
 ('receipts','10000000-0000-4000-8000-000000000001/original.png'),
 ('receipts','10000000-0000-4000-8000-000000000002/original.png');
