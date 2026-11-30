-- Fast sync even when nobody has the dashboard open: Supabase calls /api/live-sync on a schedule.
--   Shopify (orders, revenue, refunds)   every 3 minutes
--   Google Ads spend (read-only)          every 5 minutes
--   GMC approvals/disapprovals (read-only, never applies feed changes) every 10 minutes
-- The route skips a run that comes too soon, so the open dashboard and this scheduler never double up.
-- Run once in Supabase → SQL editor → Run. Safe to run again.
--
-- The key: the database generates it itself and keeps it in app_secrets (service role only), so no
-- secret is ever copied or pasted anywhere. /api/live-sync reads the same row to check the call.
-- To stop the scheduler: select cron.unschedule(jobname) from cron.job where jobname like 'pnl-live-%';

create extension if not exists pg_cron with schema pg_catalog;
create extension if not exists pg_net with schema extensions;

insert into public.app_secrets (key, value)
values ('live-sync-key', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
on conflict (key) do nothing;

select cron.unschedule(jobname) from cron.job where jobname in ('pnl-live-shopify', 'pnl-live-google', 'pnl-live-gmc');

select cron.schedule('pnl-live-shopify', '*/3 * * * *', $$
  select net.http_post(
    url := 'https://pnl-dashboard-rouge-six.vercel.app/api/live-sync?what=shopify',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select value from public.app_secrets where key = 'live-sync-key'), 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
$$);

select cron.schedule('pnl-live-google', '*/5 * * * *', $$
  select net.http_post(
    url := 'https://pnl-dashboard-rouge-six.vercel.app/api/live-sync?what=google',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select value from public.app_secrets where key = 'live-sync-key'), 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
$$);

select cron.schedule('pnl-live-gmc', '*/10 * * * *', $$
  select net.http_post(
    url := 'https://pnl-dashboard-rouge-six.vercel.app/api/live-sync?what=gmc',
    headers := jsonb_build_object('Authorization', 'Bearer ' || (select value from public.app_secrets where key = 'live-sync-key'), 'Content-Type', 'application/json'),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
$$);

-- Check: select jobname, schedule, active from cron.job where jobname like 'pnl-live-%';
-- Last runs: select status_code, created from net._http_response order by created desc limit 10;
