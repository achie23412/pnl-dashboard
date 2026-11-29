-- Wrong logins per IP address, for the limit in src/app/api/auth/login/route.ts
-- (max 5 wrong logins per IP in 15 minutes). Only the server (service role) uses this table.
create table if not exists public.login_attempts (
  id bigserial primary key,
  ip text not null,
  at timestamptz not null default now()
);
create index if not exists login_attempts_ip_at on public.login_attempts (ip, at);

alter table public.login_attempts enable row level security;
revoke all on public.login_attempts from anon, authenticated;
