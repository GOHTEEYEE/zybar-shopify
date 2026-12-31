-- Prices, discount codes, products and product images can only be changed with
-- the service role key (server.js). Public reads stay, except discount codes.
--
-- DEPLOY FIRST. Admin builds from before /api/admin/pricing and /api/admin/products
-- write with the public anon key and can no longer save once this runs. Confirm with:
--   node scripts/verify-catalog-access.js --deployed https://<store domain>
-- then run this file in the Supabase SQL Editor, then confirm the result with:
--   node scripts/verify-catalog-access.js
--
-- The live policies differ from this repo, so they are dropped by looking them
-- up, not by name. "authenticated" loses write access too: the admin does not use
-- Supabase Auth, and users can update their own profiles row, including role.

BEGIN;

-- 1) Tables: no public writes. Discount codes: no public reads either.
DO $$
DECLARE
  t TEXT;
  p RECORD;
BEGIN
  FOREACH t IN ARRAY ARRAY['shipping_methods', 'power_upgrades', 'discount_codes', 'products'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    FOR p IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t
    LOOP
      RAISE NOTICE 'Dropping policy on public.%: %', t, p.policyname;
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
    END LOOP;
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
    IF t <> 'discount_codes' THEN
      EXECUTE format('GRANT SELECT ON public.%I TO anon, authenticated', t);
      EXECUTE format(
        'CREATE POLICY %I ON public.%I FOR SELECT TO anon, authenticated USING (true)',
        'Public read ' || t, t
      );
    END IF;
  END LOOP;
END $$;

-- 2) get_store_pricing() returns every active discount code. Only the server calls it.
DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_store_pricing'
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.signature);
  END LOOP;
END $$;

-- 3) Images. storage.objects is shared by all buckets, so its policies are left
-- alone unless they are write policies naming only this bucket. The restrictive
-- policies are what guarantee the block: they also overrule any broader policy.
-- Images still load, because reads and the bucket's public setting do not change.
DO $$
DECLARE
  p RECORD;
BEGIN
  FOR p IN
    SELECT policyname
    FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects'
      AND permissive = 'PERMISSIVE'
      AND cmd IN ('INSERT', 'UPDATE', 'DELETE')
      AND COALESCE(qual, with_check) = '(bucket_id = ''product-images''::text)'
  LOOP
    RAISE NOTICE 'Dropping policy on storage.objects: %', p.policyname;
    EXECUTE format('DROP POLICY %I ON storage.objects', p.policyname);
  END LOOP;
END $$;

DROP POLICY IF EXISTS "No public insert in product-images" ON storage.objects;
CREATE POLICY "No public insert in product-images" ON storage.objects
  AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id IS DISTINCT FROM 'product-images');

DROP POLICY IF EXISTS "No public update in product-images" ON storage.objects;
CREATE POLICY "No public update in product-images" ON storage.objects
  AS RESTRICTIVE FOR UPDATE TO anon, authenticated
  USING (bucket_id IS DISTINCT FROM 'product-images')
  WITH CHECK (bucket_id IS DISTINCT FROM 'product-images');

DROP POLICY IF EXISTS "No public delete in product-images" ON storage.objects;
CREATE POLICY "No public delete in product-images" ON storage.objects
  AS RESTRICTIVE FOR DELETE TO anon, authenticated
  USING (bucket_id IS DISTINCT FROM 'product-images');

-- 4) Roll everything back if a public role kept access it should not have, or
-- lost a read it needs.
DO $$
DECLARE
  r TEXT;
  t TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH t IN ARRAY ARRAY['shipping_methods', 'power_upgrades', 'discount_codes', 'products'] LOOP
      IF has_table_privilege(r, 'public.' || t, 'INSERT, UPDATE, DELETE, TRUNCATE')
        OR has_any_column_privilege(r, 'public.' || t, 'INSERT, UPDATE')
      THEN
        RAISE EXCEPTION 'Role % can still change public.%', r, t;
      END IF;
      IF has_table_privilege(r, 'public.' || t, 'SELECT') <> (t <> 'discount_codes') THEN
        RAISE EXCEPTION 'Role % has the wrong read access to public.%', r, t;
      END IF;
    END LOOP;
    IF has_any_column_privilege(r, 'public.discount_codes', 'SELECT') THEN
      RAISE EXCEPTION 'Role % can still read public.discount_codes', r;
    END IF;
    IF EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'get_store_pricing'
        AND has_function_privilege(r, p.oid, 'EXECUTE')
    ) THEN
      RAISE EXCEPTION 'Role % can still run get_store_pricing()', r;
    END IF;
  END LOOP;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'storage.objects'::regclass) THEN
    RAISE EXCEPTION 'Row level security is off on storage.objects';
  END IF;
END $$;

COMMIT;
