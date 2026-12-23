-- Rollback de db/v1/migrations/0009_v1_price_protect.sql (base V1 jetable uniquement).
-- Retire le Price Protect simulé : ses fonctions, ses tables (baisses, coupons, offres, marques) et le type de
-- notification ; remet l'export de 0002. À n'utiliser que sur une base de test : les coupons fictifs sont retirés.
BEGIN;
DROP FUNCTION IF EXISTS public.v1_simulate_price_protect(uuid, uuid, date);
DROP FUNCTION IF EXISTS public.v1_choose_protect(uuid, uuid, text);
DROP FUNCTION IF EXISTS public.v1_mark_reward_used(uuid, uuid);
DROP FUNCTION IF EXISTS public.v1_expire_rewards(uuid);
DELETE FROM public.notifications WHERE kind = 'price_protect';
ALTER TABLE public.notifications DROP COLUMN IF EXISTS protection_event_id;
ALTER TABLE public.notifications DROP CONSTRAINT notifications_kind_check;
ALTER TABLE public.notifications ADD CONSTRAINT notifications_kind_check
  CHECK (kind IN ('price_check_reminder', 'opportunity', 'deadline_soon', 'receipt_read', 'refund_reminder'));
DROP TABLE IF EXISTS public.protection_rewards;
DROP SEQUENCE IF EXISTS public.protection_code_seq;
DROP TABLE IF EXISTS public.protection_events;
DROP TABLE IF EXISTS public.protection_offer_products;
DROP TABLE IF EXISTS public.protection_offers;
DROP TABLE IF EXISTS public.brands;
CREATE OR REPLACE FUNCTION public.v1_export_user(p_user uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$
  SELECT jsonb_build_object(
    'format', 'dealscan-v1-export',
    'exported_at', now(),
    'profile', (SELECT to_jsonb(p) FROM public.profiles p WHERE p.id = p_user),
    'receipts', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.receipts x WHERE x.user_id = p_user), '[]'),
    'receipt_analyses', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.receipt_analyses x WHERE x.user_id = p_user), '[]'),
    'receipt_items', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.receipt_id, x.line_number) FROM public.receipt_items x WHERE x.user_id = p_user), '[]'),
    'watches', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.watches x WHERE x.user_id = p_user), '[]'),
    'price_checks', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.price_checks x WHERE x.user_id = p_user), '[]'),
    'opportunities', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.assessed_at) FROM public.opportunities x WHERE x.user_id = p_user), '[]'),
    'refund_declarations', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.declared_at) FROM public.refund_declarations x WHERE x.user_id = p_user), '[]'),
    'notifications', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.created_at) FROM public.notifications x WHERE x.user_id = p_user), '[]'),
    'ocr_usage', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.day) FROM public.ocr_usage x WHERE x.user_id = p_user), '[]'),
    'audit_log', coalesce((SELECT jsonb_agg(to_jsonb(x) ORDER BY x.id) FROM public.audit_log x WHERE x.actor_id = p_user), '[]'))
  WHERE p_user IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.v1_export_user(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.v1_export_user(uuid) TO service_role;
COMMIT;
