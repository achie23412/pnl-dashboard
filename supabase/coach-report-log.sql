-- Coach Report (Finance → Coach Report): one row per image per day, so the daily Slack post can go
-- out one image per run, in order, without sending anything twice. Run once in Supabase → SQL editor.
-- Safe to run again.
create table if not exists coach_report_log (
  report_date text not null,            -- YYYY-MM-DD (Amsterdam)
  part text not null,                   -- "Main Hub", a store name, or "OAK: Walsh & Farley"
  status text not null,                 -- sending | sent | error
  attempts int not null default 1,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  error text,
  primary key (report_date, part)
);
grant select, insert, update, delete on coach_report_log to service_role;
alter table coach_report_log enable row level security;
