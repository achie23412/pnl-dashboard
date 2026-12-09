-- Refunds: "I refunded it" button. Who confirmed by hand that the money went back, and when.
-- Shopify stays the main check; this is the proof when Shopify can't be checked.
-- Run once in Supabase → SQL editor → Run. Safe to run again.
alter table cs_refunds add column if not exists refund_confirmed_by text;
alter table cs_refunds add column if not exists refund_confirmed_at timestamptz;
