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
-- New tables don't give the service role access by itself in this project (run 2026-11-29: 403 without this)
grant select, insert, delete on public.login_attempts to service_role;
grant usage, select on sequence public.login_attempts_id_seq to service_role;
notify pgrst, 'reload schema';
