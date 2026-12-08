-- Real Results (Finance → Real Results): one row per month with every real bill, sorted into
-- departments, the income per store, the target split and the goals. Run once in Supabase → SQL editor.
-- Safe to run again.
create table if not exists real_results (
  month text primary key,               -- YYYY-MM
  data jsonb not null,                  -- see src/lib/real-results.ts (MonthData)
  updated_at timestamptz not null default now(),
  updated_by text
);
grant select, insert, update, delete on real_results to service_role;
alter table real_results enable row level security;
