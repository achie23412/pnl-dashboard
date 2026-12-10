// Cached Find Competitors builds (1 hour), shared by the API route and the to-do list.
import { unstable_cache } from "next/cache"
import { buildKeywords, buildCoverage, type MarketCode } from "@/lib/competitor-finder"

export const cachedKeywords = unstable_cache((m: MarketCode) => buildKeywords(m), ["competitor-finder-v11"], { revalidate: 3600 })
export const cachedCoverage = unstable_cache((m: MarketCode) => buildCoverage(m), ["competitor-coverage-v3"], { revalidate: 3600 })
