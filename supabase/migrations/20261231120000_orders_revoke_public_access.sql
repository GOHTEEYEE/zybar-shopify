-- Make public.orders reachable only with the service role key (server.js).
--
-- DEPLOY FIRST. Admin builds from before /api/admin/orders read this table with
-- the public anon key and show no orders once this runs. Confirm with:
--   node scripts/verify-orders-access.js --deployed https://<store domain>
-- then run this file in the Supabase SQL Editor, then confirm the result with:
--   node scripts/verify-orders-access.js
--
-- The live table lets anon read every order although no policy in this repo
-- grants that, so policies are dropped by looking them up, not by name.
-- "authenticated" loses access too: the admin does not use Supabase Auth, and
-- rebuild-profiles.sql lets users update their own profile row, including role.

BEGIN;

ALTER TABLE public.orders ENABLE ROW LEVEL SECURITY;

DO $$
DECLARE
  p RECORD;
BEGIN
  FOR p IN
    SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'orders'
  LOOP
    RAISE NOTICE 'Dropping policy on public.orders: %', p.policyname;
    EXECUTE format('DROP POLICY %I ON public.orders', p.policyname);
  END LOOP;
END $$;

REVOKE ALL ON public.orders FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.orders TO service_role;

-- Roll everything back if either public role can still touch the table.
DO $$
DECLARE
  r TEXT;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    IF has_table_privilege(r, 'public.orders', 'SELECT, INSERT, UPDATE, DELETE')
      OR has_any_column_privilege(r, 'public.orders', 'SELECT, INSERT, UPDATE')
    THEN
      RAISE EXCEPTION 'Role % still has access to public.orders', r;
    END IF;
  END LOOP;
END $$;

COMMIT;
