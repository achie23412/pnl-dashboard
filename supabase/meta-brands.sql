-- Meta Brands page (15 Dec 2026): branded dropship stores on Meta ads that we take inspiration from
-- (creatives, offers, product pages, branding). Separate from `competitors` (Google Shopping stores).
-- Run once in Supabase → SQL editor → Run. Safe to run again.
create table if not exists meta_brands (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  domain text not null unique,
  store_name text not null default '',
  niche text not null default '',
  markets text[] not null default '{}',
  for_store text not null default '',          -- which of our stores it inspires (Lumé, EB, GF, …)
  inspo text[] not null default '{}',          -- what to take from it: Creatives, Offer, Product page, …
  active_ads integer,                          -- active ads in Meta Ad Library, as counted on ads_checked
  ads_checked date,
  monthly_visits integer,
  tp_reviews integer,
  tp_rating numeric,
  tp_checked date,
  status text not null default 'watching',     -- watching | scaling | dead
  notes text not null default ''
);
alter table meta_brands enable row level security;
revoke all on meta_brands from anon, authenticated;
grant select, insert, update, delete on meta_brands to service_role;
grant usage, select on sequence meta_brands_id_seq to service_role;
notify pgrst, 'reload schema';
