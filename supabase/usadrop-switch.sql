-- USAdrop switch per store: the first order fulfilled by USAdrop. Orders with this number and higher
-- are costed from the USAdrop quote sheet and their quality checks go to #usadrop-quality-check;
-- older orders stay ShipGoods. Set it on Store Settings. Run once in Supabase → SQL editor. Safe to run again.
alter table store_settings add column if not exists usadrop_from_order text; -- e.g. "#1234"; null = still ShipGoods
alter table store_settings add column if not exists usadrop_from_date date;  -- that order's day (store's timezone), filled in by the dashboard
