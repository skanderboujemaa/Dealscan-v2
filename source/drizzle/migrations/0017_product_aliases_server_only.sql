DROP POLICY IF EXISTS "aliases read" ON public.product_aliases;
REVOKE SELECT ON public.product_aliases FROM anon, authenticated;