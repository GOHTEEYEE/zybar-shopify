-- Admin replies to contact inquiries. The reply email still sends if this
-- migration has not been applied; only the "Replied" stamp is skipped.
ALTER TABLE public.contact_inquiries
  ADD COLUMN IF NOT EXISTS replied_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS last_reply TEXT;

COMMENT ON COLUMN public.contact_inquiries.replied_at IS 'When an admin last emailed a reply from the dashboard';
COMMENT ON COLUMN public.contact_inquiries.last_reply IS 'Text of the last reply sent from the dashboard';
