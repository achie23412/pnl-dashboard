// Is this title out of season in this store now? Asked right before a Shopify draft is made, wherever that happens: Approve
// in the Product Importer (Add a batch, Refill, pasted links, the Full process) and the direct import (owner, 30 Dec 2026:
// "make this also work in here"). The planner only had the competitor's title, which may not say what the product is.
// Season data not read = not held here; Product Launch checks once more and never ticks it by itself. The owner can go on
// anyway (season_ok). Server only: it asks our own /api/season with the caller's login.
import type { NextRequest } from "next/server"
import { seasonFit, unclearSet, type SearchKind, type SeasonDates } from "@/lib/launch-fit"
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

export async function seasonHold(req: NextRequest, store: string, title: string): Promise<string | null> {
  const country = STORE_MARKET[store]
  if (!country || !title) return null
  const headers: Record<string, string> = {}
  for (const h of ["cookie", "authorization"]) { const v = req.headers.get(h); if (v) headers[h] = v }
  const s = await fetch(`${req.nextUrl.origin}/api/season?country=${country}&view=categories`, { headers, cache: "no-store", signal: AbortSignal.timeout(15_000) })
    .then((x) => (x.ok ? x.json() : null)).catch(() => null) as { kinds?: SearchKind[] } | null
  return holdText(title, store, s?.kinds, new Date().toISOString().slice(0, 10))
}
