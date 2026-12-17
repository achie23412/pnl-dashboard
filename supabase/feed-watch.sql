-- Feed watch: the last known state of every Shopify product, checked every hour. A change made outside
-- the dashboard (Shopify admin, Kopy, an app) is found by comparing with this, and logged in
-- feed_changes (created_by "Shopify (outside dashboard)") so it counts toward the 10% daily feed limit.
-- The status also lets alerts close by themselves once a product is drafted. Safe to run again.
create table if not exists feed_snapshot (
  store text not null,
  product_id text not null,
  status text not null,          -- active / draft / archived
  title text,
  price_sig text,                -- every variant price, sorted
  image text,                    -- main image URL
  status_changed_at timestamptz, -- when the status last changed (first seen = null)
  checked_at timestamptz not null default now(),
  primary key (store, product_id)
);
grant select, insert, update, delete on feed_snapshot to service_role;
alter table feed_snapshot enable row level security;

-- feed_changes also logs photo changes
alter table feed_changes drop constraint if exists feed_changes_kind_check;
alter table feed_changes add constraint feed_changes_kind_check check (kind in ('price', 'title', 'draft', 'publish', 'image', 'settings'));
-- 'settings' (17 Dec 2026): size settings on a live product (charge taxes / continue selling) count toward the feed limit
