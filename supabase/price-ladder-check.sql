-- Price Ladder orders check: the daily cron (/api/cron/price-advance) no longer moves a ladder to the
-- next price. After 7 days on a step it compares orders per day on this step with the step before and
-- saves the result here ("ready" or "wait" + a short reason). The person clicks Next step on the page.
-- Run once in Supabase → SQL editor. Safe to run again.
alter table price_ladders add column if not exists check_status text;          -- 'ready' | 'wait'
alter table price_ladders add column if not exists check_reason text;
alter table price_ladders add column if not exists check_this_orders_day numeric;
alter table price_ladders add column if not exists check_prev_orders_day numeric;
alter table price_ladders add column if not exists check_change_pct numeric;
alter table price_ladders add column if not exists checked_at timestamptz;
