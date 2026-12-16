-- Product Confirmations (supplier replies to confirm before shipping). The page was added on 4 Dec 2026 but this
-- table was never created, so the list stayed empty and adding one failed (dashboard check, 16 Dec 2026).
-- Run once in Supabase → SQL editor. Safe to run again.
create table if not exists product_confirmations (
  id bigserial primary key,
  pid text not null default '',
  product_title text not null default '',
  store text not null default '',
  variant text not null default '',
  supplier_message text not null default '',
  my_reply text not null default '',
  status text not null default 'pending' check (status in ('pending', 'replied', 'shipped')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
grant select, insert, update, delete on product_confirmations to service_role;
grant usage, select on sequence product_confirmations_id_seq to service_role;
alter table product_confirmations enable row level security; -- only the server (service role) reads and writes it
notify pgrst, 'reload schema';
