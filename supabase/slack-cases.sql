-- Supplier cases: one row per case = one message in the supplier's Slack chat (owner, 13 Dec 2026: "fully sync our
-- dashboard with Slack … the dashboard communicates with the fulfilment centre via Slack"). See slack-workflows.md.
-- unique (kind, key): the same case can never be posted twice, even when two runs happen at the same time.
create table if not exists slack_cases (
  id bigserial primary key,
  kind text not null,              -- not_shipped | stuck | address | change | qc | bad_item | sizing | price | quote | credits | question | announcement
  key text not null,               -- "Walsh & Farley|1145", "Walsh & Farley|product title", "usadrop|2026-W50", …
  supplier text not null,          -- usadrop | shipgoods
  store text,
  order_number text,
  product text,
  title text not null,             -- "Order #1145 (Walsh & Farley) — Not shipped"
  fields jsonb not null default '[]'::jsonb,   -- [{"k":"Order date","v":"10 Dec"}, …] in the order shown in Slack
  status text not null default 'waiting_supplier',
  channel text,                    -- Slack channel id
  ts text,                         -- Slack message ts (null = not posted yet: paused, capped or failed)
  opened_at timestamptz not null default now(),
  reminders int not null default 0,
  last_reminder_at timestamptz,
  supplier_replied_at timestamptz, -- first reply by the supplier (scorecard)
  overdue boolean not null default false,       -- last reminder passed without an answer → Keano's list
  needs_look boolean not null default false,    -- a reply that matched no fill-in line
  closed_at timestamptz,
  data jsonb not null default '{}'::jsonb,
  history jsonb not null default '[]'::jsonb,   -- [{"at","by","text"}]
  updated_at timestamptz not null default now(),
  unique (kind, key)
);
create index if not exists slack_cases_open on slack_cases (closed_at) where closed_at is null;
create index if not exists slack_cases_thread on slack_cases (channel, ts);
alter table slack_cases enable row level security;
-- API access: this project doesn't grant new tables to the API roles automatically (only the server role uses it)
grant select, insert, update, delete on slack_cases to service_role;
grant usage, select on sequence slack_cases_id_seq to service_role;

-- Every 15 minutes: read the supplier's replies, deadlines, Slack in line with the table (/api/cases/run). Uses the same
-- scheduler key as supabase/live-sync-schedule.sql (run that one first if you haven't). Safe to run again.
select cron.unschedule(jobname) from cron.job where jobname = 'pnl-slack-cases';
select cron.schedule('pnl-slack-cases', '*/15 * * * *', $$
  select net.http_post(
    url := 'https://pnl-dashboard-rouge-six.vercel.app/api/cases/run',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select value from public.app_secrets where key = 'live-sync-key'), 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 120000
  )
$$);
