-- Synthetic extension of the 0021/0022 lab, not a copy of the DEV schema.
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['product_aliases','products','product_source_lookups','receipt_knowledge','price_contexts','price_observations','price_signals','price_verifications','eligibility_assessments'] LOOP
  EXECUTE format('CREATE TABLE public.%I (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), value text NOT NULL DEFAULT '''')',t);
 END LOOP;
END $$;
