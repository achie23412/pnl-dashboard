// Is this title out of season in this store now? Asked right before a Shopify draft is made, wherever that happens: Approve
// in the Product Importer (Add a batch, Refill, pasted links, the Full process) and the direct import (owner, 30 Dec 2026:
// "make this also work in here"). The planner only had the competitor's title, which may not say what the product is.
// Season data not read = held too (owner, 30 Dec 2026: "fix this also"; it went through unchecked): asked 3 times, then no
// draft and unread = true, so it can simply be tried again. The owner can go on anyway (season_ok).
import type { NextRequest } from "next/server"
import { seasonFit, unclearSet, type SearchKind, type SeasonDates } from "@/lib/launch-fit"
import type { CategorySeason } from "@/lib/season-keywords"
import { scheduleFor } from "@/lib/season-schedule"
import { STORE_MARKET } from "@/lib/quote-countries"

// The rule itself, also for the label on the Product Importer
export function holdText(title: string, store: string, kinds: SearchKind[] | null | undefined, today: string): string | null {
  const country = STORE_MARKET[store]
  if (!country || !title) return null
  if (unclearSet(title)) return "Season not checked: the title doesn't say what this set is (add the skirt, trousers or dress to the title)"
  const fit = seasonFit({ title, kinds, dates: scheduleFor(country) as SeasonDates, today })
  return fit?.hold ? (fit.tag === "Season over" ? `${fit.tag}: ${fit.text}` : fit.text) : null
}

// The market's season data, asked up to 3 times. null = couldn't be read; empty kinds = nothing uploaded for this market
export type SeasonData = { kinds: SearchKind[]; categories: CategorySeason[] }
export async function loadSeason(country: string, origin = "", headers: Record<string, string> = {}): Promise<SeasonData | null> {
  for (const wait of [0, 500, 1500]) {
    if (wait) await new Promise((r) => setTimeout(r, wait))
    const s = await fetch(`${origin}/api/season?country=${country}&view=categories`, { headers, cache: "no-store", signal: AbortSignal.timeout(12_000) })
      .then((x) => (x.ok ? x.json() : null)).catch(() => null) as Partial<SeasonData> | null
    if (Array.isArray(s?.kinds) && Array.isArray(s?.categories)) return { kinds: s.kinds, categories: s.categories }
  }
  return null
}
export const NO_SEASON_DATA = "there is no season data for this market. Upload a Keyword Planner file on Seasons"

// Server only: asks our own /api/season with the caller's login
export async function seasonHold(req: NextRequest, store: string, title: string): Promise<{ text: string; unread: boolean } | null> {
  const country = STORE_MARKET[store]
  if (!country || !title) return null
  const headers: Record<string, string> = {}
  for (const h of ["cookie", "authorization"]) { const v = req.headers.get(h); if (v) headers[h] = v }
  const s = await loadSeason(country, req.nextUrl.origin, headers)
  const text = holdText(title, store, s?.kinds, new Date().toISOString().slice(0, 10))
  if (text) return { text, unread: false }
  if (!s) return { text: "Season not checked: the season data didn't load. Try again in a minute", unread: true }
  return s.kinds.length ? null : { text: `Season not checked: ${NO_SEASON_DATA}`, unread: false }
}
