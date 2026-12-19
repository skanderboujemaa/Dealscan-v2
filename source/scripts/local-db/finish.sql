-- LOCAL DISPOSABLE DATABASE ONLY (Supabase CLI on 127.0.0.1). Never run on a hosted or shared database.
-- The public-schema export does not contain the auth trigger that creates a profile at signup.
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
-- Private "receipts" bucket (not in the export): each user reads and writes only their own folder <user_id>/...
INSERT INTO storage.buckets (id, name, public) VALUES ('receipts', 'receipts', false) ON CONFLICT (id) DO NOTHING;
DROP POLICY IF EXISTS dealscan_local_receipts_own ON storage.objects;
CREATE POLICY dealscan_local_receipts_own ON storage.objects FOR ALL TO authenticated
  USING (bucket_id = 'receipts' AND (storage.foldername(name))[1] = auth.uid()::text)
  WITH CHECK (bucket_id = 'receipts' AND (storage.foldername(name))[1] = auth.uid()::text);
