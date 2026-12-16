-- Supabase Disk IO budget (11 Dec 2026): the busiest full-table scans get an index.
-- season_keywords: newest upload per country (To-do, every load) scanned all 38k keywords each time.
create index if not exists season_keywords_country_uploaded on season_keywords (country, uploaded_at desc);
-- gmc_issues: open issues per store (every 10-minute GMC sync and every GMC Health / to-do read).
create index if not exists gmc_issues_store_open on gmc_issues (store, offer_id, issue_code) where resolved_on is null;
-- refresh_log: newest runs first (status checks on every page).
create index if not exists refresh_log_started on refresh_log (started_at desc);
create index if not exists refresh_log_completed on refresh_log (completed_at desc) where status in ('success','partial');
-- 15 Dec 2026 (the lines above were never run until today; run this whole file once, safe to run again):
-- gmc_issues: open disapproved rows (sidebar, Product Actions, Listings, GMC Health) and each store's first sync day.
create index if not exists gmc_issues_open_disapproved on gmc_issues (store, offer_id, issue_code) where resolved_on is null and severity = 'DISAPPROVED';
create index if not exists gmc_issues_store_first_seen on gmc_issues (store, first_seen);
-- 16 Dec 2026 (run in Supabase on 16 Dec): Product Ideas "To review" list, top 1,000 per priority by score. Without it
-- every page load sorted the whole opportunities table 4 times (~10 MB read per load). Now ~2 ms.
create index if not exists idx_opp_review_order on opportunities (priority, commercial_score desc nulls last, evidence_score desc nulls last, id);
-- Also run once on 16 Dec 2026: "vacuum full analyze opportunities" (227 MB → 67 MB; 56 MB of ideas, the rest was empty
-- space left by the 47k → 20k ideas cleanup and that day's repeated rebuilds). Locks the table a few seconds.
