-- USAdrop Issues (Supply Chain → USAdrop Issues): replaces the "Keano and USADOP forms" Google Sheet
-- (coach Kevin, 11 Dec 2026: "make a separate tab in your dashboard where they click store + item and add
-- their photos, and where you discuss order / supplier issues"). Run once in Supabase → SQL editor. Safe to run again.
create table if not exists supplier_issues (
  id bigserial primary key,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  supplier text not null default 'USAdrop',
  store text not null,
  product_name text not null,
  product_id text,                         -- Shopify product id (from the live store)
  variant text,                            -- e.g. "Grey / L"
  order_number text,                       -- e.g. "#1133"
  problem text not null,                   -- Colour difference | Different style | Size | Material | Out of stock | Other
  details text,
  alt_link text,                           -- 1688 link for the alternative
  photos jsonb not null default '[]',      -- [{ path, name, by, uploaded_at, kind: problem | alternative }] in the private bucket below
  supplier_done boolean not null default false, -- the sheet's "Supplier Response" tick: USAdrop handled it
  decision text not null default 'pending',-- pending | approved | rejected
  status text not null default 'waiting_owner', -- waiting_owner | waiting_supplier | resolved
  messages jsonb not null default '[]',    -- [{ by, text, at }]
  created_by text
);
alter table supplier_issues add column if not exists supplier_done boolean not null default false;
grant select, insert, update, delete on supplier_issues to service_role;
grant usage, select on sequence supplier_issues_id_seq to service_role;
alter table supplier_issues enable row level security;

-- Photos: private bucket, shown through short signed links
insert into storage.buckets (id, name, public) values ('supplier-issues', 'supplier-issues', false)
on conflict (id) do nothing;

-- The open rows from the sheet (11 Dec 2026), added once
insert into supplier_issues (store, product_name, variant, order_number, problem, alt_link, created_by)
select * from (values
  ('Walsh & Farley', 'Men''s Fisherman Rib Knit Sweater – Heavyweight, Crew Neck, Raglan', 'Grey / L', '#1133', 'Colour difference', null, 'USAdrop (sheet)'),
  ('Walsh & Farley', 'Men''s Quilted Front Zip Hoodie – Raglan Sleeves, Zip Pockets', 'Grey / M', '#1147', 'Colour difference', null, 'USAdrop (sheet)'),
  ('Susan & Allen', 'Women''s Cropped Knit Cardigan – Crew Neck, Button-Up, Long Sleeve', 'Dark Green / L', '#1161', 'Colour difference', 'https://detail.1688.com/offer/1079265850692.html', 'USAdrop (sheet)'),
  ('Carter & Collins', 'Men''s Velvet Look Blazer – Notch Lapel Single Breasted Evening', 'Grey / XL', '#1066', 'Other', null, 'USAdrop (sheet)'),
  ('Carter & Collins', 'Men''s Velvet Look Blazer – Notch Lapel Single Breasted Evening', 'Navy Blue / XL', '#1066', 'Colour difference', 'https://detail.1688.com/offer/1076533077759.html', 'USAdrop (sheet)')
) as v(store, product_name, variant, order_number, problem, alt_link, created_by)
where not exists (select 1 from supplier_issues s where s.created_by = 'USAdrop (sheet)' and s.order_number = v.order_number and s.variant = v.variant);

-- 15 Dec 2026: Keano's approve / disapprove on the product fixes found in an issue (src/lib/supplier-issues.ts productFixes)
alter table supplier_issues add column if not exists product_fixes jsonb not null default '{}'::jsonb;
