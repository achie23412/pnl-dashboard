// Cached Find Competitors builds, shared by the API route and the to-do list.
// One build reads every competitor product seen in 60 days (100k+ rows) from Supabase. With a 1-hour cache and the
// hourly warm cron that was ~190 full reads a day and most of the Supabase egress (14 GB vs the 5 GB free quota,
// 15 Dec 2026). Competitor products only change once a day (cron/opportunities at 05:30 UTC), so the builds are kept
// 24 hours and that cron clears them right after its scan (revalidateTag("competitor-finder")).
import { unstable_cache } from "next/cache"
import { buildKeywords, buildCoverage, type MarketCode } from "@/lib/competitor-finder"

const DAY = 86400
export const cachedKeywords = unstable_cache((m: MarketCode) => buildKeywords(m), ["competitor-finder-v12"], { revalidate: DAY, tags: ["competitor-finder"] })
export const cachedCoverage = unstable_cache((m: MarketCode) => buildCoverage(m), ["competitor-coverage-v4"], { revalidate: DAY, tags: ["competitor-finder"] })
