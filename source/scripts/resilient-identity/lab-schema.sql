CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role; CREATE ROLE sandbox_exec;
CREATE TABLE public.receipts(id uuid PRIMARY KEY,user_id uuid NOT NULL,status text,duplicate_of_id uuid,merchant_id uuid);
CREATE TABLE public.receipt_analyses(id uuid PRIMARY KEY,receipt_id uuid REFERENCES receipts(id),user_id uuid,is_current boolean,status text);
CREATE TABLE public.receipt_items(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),analysis_id uuid REFERENCES receipt_analyses(id),receipt_id uuid,user_id uuid,upc text,ean text,merchant_reference text,line_kind text);
CREATE TABLE public.engine_controls(engine_key text PRIMARY KEY,details jsonb);
CREATE SCHEMA net;
CREATE TABLE net.calls(url text,body jsonb);
CREATE FUNCTION net.http_post(url text,body jsonb,headers jsonb,timeout_milliseconds integer) RETURNS bigint LANGUAGE sql AS $$ INSERT INTO net.calls VALUES(url,body) RETURNING 1::bigint $$;
