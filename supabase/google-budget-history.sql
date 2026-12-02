-- Daily budget per Google Ads campaign per day, saved every hour by the Google Ads Scaling page
-- (src/lib/google-scaling.ts). Google keeps budget changes for 30 days only; this keeps them for good.
-- Run once in Supabase → SQL editor → Run.

create table if not exists google_budget_history (
  store text not null,
  campaign text not null,
  budget_date date not null,             -- day in the ad account's time zone
  budget numeric(12,2) not null,         -- daily budget in effect at the end of that day (account currency)
  updated_at timestamptz not null default now(),
  primary key (store, campaign, budget_date)
);

-- Server only (service role); closed to the public key like every other table
alter table google_budget_history enable row level security;
revoke all on google_budget_history from anon, authenticated;
grant select, insert, update, delete on google_budget_history to service_role;

notify pgrst, 'reload schema';
