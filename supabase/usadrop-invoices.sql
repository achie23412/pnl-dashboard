-- USAdrop invoices: what USAdrop actually billed per order (Product Actions → Numbers → Upload USAdrop invoice).
-- Owner (12 Dec 2026): a billed order uses this exact amount as its COGS; orders without an invoice keep the
-- per-product USAdrop price (usadrop_prices) or the store average. Run once in Supabase → SQL editor. Safe to run again.
create table if not exists usadrop_invoice_orders (
  store text not null,
  order_key text not null,           -- order number digits only (#51057 → 51057)
  order_name text not null,          -- as on the invoice, e.g. #51057
  order_date date,
  paid_date date,
  billed_usd numeric not null check (billed_usd >= 0),
  billed_eur numeric,                -- when the invoice was in EUR (converted at the ECB rate of the paid date)
  currency text not null,            -- currency the invoice used: USD or EUR
  vat numeric,                       -- VAT shown on the invoice (included in the amount)
  products text,                     -- product names on the invoice, for reference
  lines jsonb,                       -- per product: title, qty, unit_usd (checked against USAdrop's agreed prices)
  file text,
  uploaded_at timestamptz not null default now(),
  primary key (store, order_key)
);
alter table usadrop_invoice_orders enable row level security; -- only the server (service role) reads and writes it
grant select, insert, update, delete on table usadrop_invoice_orders to service_role;
alter table usadrop_invoice_orders add column if not exists lines jsonb;
