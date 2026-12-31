-- Product management extensions for admin upload form.
-- Run this in Supabase SQL editor once.
-- Note: columns keep *_rm names for backward compatibility in codebase,
-- but values can store USD prices.

-- 1) Add richer product fields.
ALTER TABLE public.products
  ADD COLUMN IF NOT EXISTS price_rm NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS price_30x45_rm NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS price_40x60_rm NUMERIC(10,2),
  ADD COLUMN IF NOT EXISTS description TEXT,
  ADD COLUMN IF NOT EXISTS image_url TEXT,
  ADD COLUMN IF NOT EXISTS inventory INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';

-- Optional status constraint for consistent values.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'products_status_check'
  ) THEN
    ALTER TABLE public.products
      ADD CONSTRAINT products_status_check CHECK (status IN ('active', 'deactive'));
  END IF;
END $$;

-- 2) The admin writes products and images through server.js with the service role
-- key. Never add insert, update or delete policies for anon here: that key is public.
-- See migrations/20261231130000_catalog_revoke_public_writes.sql.

-- 3) Create storage bucket for product images (public).
INSERT INTO storage.buckets (id, name, public)
VALUES ('product-images', 'product-images', true)
ON CONFLICT (id) DO NOTHING;

-- 4) Storage policy for reading product images.
DROP POLICY IF EXISTS "Public can read product images" ON storage.objects;
CREATE POLICY "Public can read product images"
  ON storage.objects
  FOR SELECT
  USING (bucket_id = 'product-images');
