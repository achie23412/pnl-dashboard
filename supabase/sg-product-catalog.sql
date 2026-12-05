-- ShipGoods product catalog: per-product unit prices from /api/v1/shop/products.
-- Synced by the warm cron; used to calculate COGS for un-billed orders.
-- Run once in Supabase → SQL editor → Run.

create table if not exists sg_product_catalog (
  sg_product_id text not null,
  sg_variant_id text not null,
  name text not null,
  variant_name text,
  unit_price_usd numeric(10,2) not null,
  countries text[] not null default '{}',
  stock integer not null default 0,
  sg_updated_at timestamptz,
  synced_at timestamptz not null default now(),
  primary key (sg_product_id, sg_variant_id)
);

create index if not exists idx_sg_catalog_name on sg_product_catalog (name);

alter table sg_product_catalog enable row level security;
revoke all on sg_product_catalog from anon, authenticated;
grant select, insert, update, delete on sg_product_catalog to service_role;
grant select on sg_product_catalog to anon, authenticated;

notify pgrst, 'reload schema';
