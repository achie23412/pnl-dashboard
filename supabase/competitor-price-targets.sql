-- Competitor price targets (owner, 13 Dec 2026): "we need to be at the price range of our 500k+ / 1M monthly visitor
-- competitors ... check what competitors have and exact products". One row per product of ours that is the exact same
-- item (same product photo) as a product of a 500k+ competitor in the Competitor Tracker. target_price = the median of
-- those competitors' prices in our currency (ECB rate), ending in 4.95 / 9.95, never above it.
-- Price Suggestions turns a row into a "Match competitor price" raise; it reaches Shopify only via Approve and apply.
create table if not exists competitor_price_targets (
  id bigserial primary key,
  store text not null,                 -- "Susan & Allen"
  product_id text not null,            -- Shopify product id in our store
  title text not null,                 -- Shopify title (Approve and apply finds the product by it)
  price_at_check numeric not null,     -- our price when the competitors were read
  target_price numeric not null,       -- in the store currency, ends in 4.95 / 9.95
  competitor_median numeric not null,  -- in the store currency
  basis text not null,                 -- "all competitors" (owner, 13 Dec 2026: all 500k+ stores combined)
  matches jsonb not null default '[]'::jsonb, -- [{domain, currency, price, url, distance}]
  fx_date date,                        -- ECB rate used to convert
  checked_at timestamptz not null default now(),
  unique (store, product_id)
);
alter table competitor_price_targets enable row level security;
-- New tables get no API access here (see slack-cases.sql)
grant select, insert, update, delete on competitor_price_targets to service_role;
grant usage, select on sequence competitor_price_targets_id_seq to service_role;
