-- Make customer_profiles, events, sessions and page_views reachable only with
-- the service role key (server.js), and stop the public roles from calling
-- SECURITY DEFINER functions that the browser does not use.
--
-- ROLLOUT ORDER
--   1. Deploy the branch that contains this file.
--   2. node scripts/verify-orders-access.js --deployed https://<store domain>
--   3. Run 20261231120000_orders_revoke_public_access.sql in the SQL Editor.
--   4. Run 20261231130000_catalog_revoke_public_writes.sql, this file, then
--      20261231150000_private_tables_and_roles.sql.
--   5. node scripts/verify-orders-access.js && node scripts/verify-catalog-access.js
--
-- Storefront tracking posts to /api/analytics/*, which writes with the service
-- role, so the public roles need neither read nor write here.
-- "authenticated" loses access for the reason given in the orders migration.
-- get_store_pricing() is closed by the catalog migration.

BEGIN;

DO $$
DECLARE
  t TEXT;
  p RECORD;
BEGIN
  FOREACH t IN ARRAY ARRAY['customer_profiles', 'events', 'sessions', 'page_views'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    -- Live policies differ from this repo, so look them up instead of naming them.
    FOR p IN
      SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t
    LOOP
      RAISE NOTICE 'Dropping policy on public.%: %', t, p.policyname;
      EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
    END LOOP;
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;

  -- Views run with their owner's rights, so this one would still expose page_views.
  IF to_regclass('public.daily_stats') IS NOT NULL THEN
    REVOKE ALL ON public.daily_stats FROM PUBLIC, anon, authenticated;
    GRANT SELECT ON public.daily_stats TO service_role;
  END IF;
END $$;

-- Matched by name so that every overload is covered and missing ones are skipped.
DO $$
DECLARE
  f RECORD;
BEGIN
  FOR f IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname = ANY (ARRAY[
        -- Carts: rows with visitor ids; mark_ and cleanup_ also change data.
        'get_abandoned_carts', 'mark_abandoned_carts', 'cleanup_abandoned_checkout_snapshots',
        -- Admin access: these set a profile's role, or test an admin code.
        'set_profile_role', 'set_admin_profile', 'validate_and_use_admin_code',
        -- Store analytics: revenue, orders, visitors.
        'get_live_visitor_count', 'get_analytics_overview', 'get_analytics_trends',
        'get_analytics_distributions', 'get_cart_analytics_summary', 'get_conversion_funnel',
        'get_top_products_analytics', 'get_shopify_analytics_overview',
        'get_shopify_conversion_funnel', 'get_shopify_device_analytics',
        'get_shopify_geo_traffic', 'get_shopify_realtime', 'get_shopify_top_products',
        'get_shopify_traffic_sources', 'get_shopify_utm_campaigns'
      ])
  LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f.signature);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f.signature);
  END LOOP;
END $$;

-- Roll everything back if a public role can still touch a table, and name any
-- other SECURITY DEFINER function it can call (the live database may have extras).
DO $$
DECLARE
  r TEXT;
  t TEXT;
  f RECORD;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH t IN ARRAY ARRAY[
      'public.customer_profiles', 'public.events', 'public.sessions', 'public.page_views'
    ] LOOP
      IF has_table_privilege(r, t, 'SELECT, INSERT, UPDATE, DELETE')
        OR has_any_column_privilege(r, t, 'SELECT, INSERT, UPDATE')
      THEN
        RAISE EXCEPTION 'Role % still has access to %', r, t;
      END IF;
    END LOOP;
  END LOOP;

  FOR f IN
    SELECT p.oid::regprocedure AS signature
    FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace
      AND p.prosecdef
      AND p.prorettype <> 'trigger'::regtype
      AND (has_function_privilege('anon', p.oid, 'EXECUTE')
        OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
  LOOP
    RAISE WARNING 'Still callable with the public key, review it: %', f.signature;
  END LOOP;
END $$;

COMMIT;
