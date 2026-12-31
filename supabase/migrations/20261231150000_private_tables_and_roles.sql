-- Last step of the public access lockdown; run after the other 20261231 files.
--   1. The remaining private tables: service role only. The browser never uses
--      them, and some let anyone who signs up read chats and inquiries.
--   2. Reviews: the public may read them (approved only, by policy), not write.
--   3. Sign-up can no longer choose the "admin" role, and nobody can edit a role.
--   4. Customer photos: no public listing or upload. Photo links keep working,
--      because the bucket is public and links do not go through policies.

BEGIN;

DO $$
DECLARE
  t TEXT;
  p RECORD;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'profiles', 'admin_codes', 'analytics_visitors', 'cart_sessions', 'cart_session_items',
    'checkout_snapshots', 'contact_inquiries', 'luneva_inquiries', 'custom_leads',
    'custom_orders', 'newsletter_subscribers', 'email_events', 'email_templates',
    'journeys', 'journey_steps', 'lead_journeys', 'marketing_history', 'action_queue',
    'campaign_send_logs', 'workflow_definitions', 'workflow_executions',
    'workflow_execution_logs', 'chatbot_sessions', 'chatbot_messages'
  ] LOOP
    IF to_regclass('public.' || t) IS NULL THEN
      RAISE NOTICE 'Not in this database, skipped: %', t;
      CONTINUE;
    END IF;
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;

  IF to_regclass('public.product_reviews') IS NOT NULL THEN
    ALTER TABLE public.product_reviews ENABLE ROW LEVEL SECURITY;
    -- Looked up, not named: a leftover policy that reads profiles would make
    -- every public read fail now that profiles is closed.
    FOR p IN
      SELECT policyname FROM pg_policies
      WHERE schemaname = 'public' AND tablename = 'product_reviews'
    LOOP
      EXECUTE format('DROP POLICY %I ON public.product_reviews', p.policyname);
    END LOOP;
    CREATE POLICY "Public can read approved product reviews" ON public.product_reviews
      FOR SELECT TO anon, authenticated USING (status = 'approved');
    REVOKE ALL ON public.product_reviews FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON public.product_reviews TO anon, authenticated;
    GRANT ALL ON public.product_reviews TO service_role;
  END IF;
END $$;

-- Same as before, except that the role is fixed: the person signing up controls
-- raw_user_meta_data.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, full_name, role)
  VALUES (
    NEW.id,
    NEW.email,
    COALESCE(NEW.raw_user_meta_data->>'full_name', NEW.raw_user_meta_data->>'name'),
    'user'
  )
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name),
        updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP POLICY IF EXISTS "No public list of custom-order-photos" ON storage.objects;
CREATE POLICY "No public list of custom-order-photos" ON storage.objects
  AS RESTRICTIVE FOR SELECT TO anon, authenticated
  USING (bucket_id IS DISTINCT FROM 'custom-order-photos');

DROP POLICY IF EXISTS "No public insert in custom-order-photos" ON storage.objects;
CREATE POLICY "No public insert in custom-order-photos" ON storage.objects
  AS RESTRICTIVE FOR INSERT TO anon, authenticated
  WITH CHECK (bucket_id IS DISTINCT FROM 'custom-order-photos');

DROP POLICY IF EXISTS "No public update in custom-order-photos" ON storage.objects;
CREATE POLICY "No public update in custom-order-photos" ON storage.objects
  AS RESTRICTIVE FOR UPDATE TO anon, authenticated
  USING (bucket_id IS DISTINCT FROM 'custom-order-photos')
  WITH CHECK (bucket_id IS DISTINCT FROM 'custom-order-photos');

DROP POLICY IF EXISTS "No public delete in custom-order-photos" ON storage.objects;
CREATE POLICY "No public delete in custom-order-photos" ON storage.objects
  AS RESTRICTIVE FOR DELETE TO anon, authenticated
  USING (bucket_id IS DISTINCT FROM 'custom-order-photos');

-- Name any other table the public roles can still use, for a manual look.
DO $$
DECLARE
  c RECORD;
  n INTEGER;
BEGIN
  FOR c IN
    SELECT cl.oid, cl.relname
    FROM pg_class cl
    WHERE cl.relnamespace = 'public'::regnamespace
      AND cl.relkind IN ('r', 'p', 'v', 'm')
      AND cl.relname NOT IN ('products', 'shipping_methods', 'power_upgrades', 'product_reviews')
      AND (has_table_privilege('anon', cl.oid, 'SELECT, INSERT, UPDATE, DELETE')
        OR has_table_privilege('authenticated', cl.oid, 'SELECT, INSERT, UPDATE, DELETE'))
  LOOP
    RAISE WARNING 'Still open to the public key, review it: %', c.relname;
  END LOOP;

  SELECT COUNT(*) INTO n FROM public.profiles WHERE role = 'admin';
  RAISE NOTICE 'Profiles with the admin role: % (check them if this is more than you expect)', n;
END $$;

COMMIT;
