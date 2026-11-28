-- Google Ads connection for the dashboard: the OAuth refresh token from "Connect Google Ads"
-- (Store Settings). Server only: no access for the browser's anon key.
create table if not exists app_secrets (
  key text primary key,
  value text not null,
  updated_at timestamptz not null default now()
);
alter table app_secrets enable row level security;
revoke all on app_secrets from anon, authenticated;
grant all on app_secrets to service_role;
