-- USAdrop price per product (USD), entered in the dashboard (Product Actions → Numbers → Source → USAdrop $).
-- Owner (10 Dec 2026): the Google stores move to USAdrop, these are our COGS from now on: they win over ShipGoods
-- for the price rules and for the USAdrop order costs in the P&L. Run once in Supabase → SQL editor. Safe to run again.
create table if not exists usadrop_prices (
  store text not null,
  product_id text not null,          -- Shopify product id (numeric)
  title text,
  price_usd numeric not null check (price_usd > 0),
  updated_at timestamptz not null default now(),
  updated_by text,
  primary key (store, product_id)
);
alter table usadrop_prices enable row level security; -- only the server (service role) reads and writes it
grant select, insert, update, delete on table usadrop_prices to service_role; -- the dashboard's server key needs this on new Supabase projects
