// Compare-at ("was") price to go with a price change. Read live from each store's public products.json.
// Owner rule (11 Dec 2026): the compare-at moves with the price (same % off), max 70% off. Risk flag
// (MARKETING_PSYCHOLOGY.md, DP-05, High): a raised "was" price you never charged can break these rules:
// EU: the "was" price must be the lowest price of the 30 days before; US: a real former price.
// Google also flags a compare-at that isn't higher than the price (gmc-check.ts).
import { followCompareAt } from "@/lib/sale-cap"
import { SHOPIFY_STORES } from "@/lib/constants"

export const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

type Live = { price: number; compareAt: number | null }

async function storeProducts(domain: string): Promise<Map<string, Live>> {
  const out = new Map<string, Live>()
  try {
    for (let page = 1; page <= 40; page++) {
      const res = await fetch(`https://${domain}/products.json?limit=250&page=${page}`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; pnl-dashboard)" },
        next: { revalidate: 900 },
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) break
      const batch: { title: string; variants?: { price: string; compare_at_price: string | null }[] }[] = (await res.json()).products || []
      for (const p of batch) {
        const v = p.variants || []
        const prices = v.map((x) => Number(x.price)).filter((n) => n > 0)
        const cmps = v.map((x) => Number(x.compare_at_price)).filter((n) => n > 0)
        out.set(normTitle(p.title), { price: prices.length ? Math.min(...prices) : 0, compareAt: cmps.length ? Math.max(...cmps) : null })
      }
      if (batch.length < 250) break
    }
  } catch { /* store unreachable: no compare-at info */ }
  return out
}

// store -> (normalised title -> live price and compare-at)
export async function liveCompareAt(stores: string[]): Promise<Map<string, Map<string, Live>>> {
  const uniq = Array.from(new Set(stores)).filter((s) => SHOPIFY_STORES[s])
  const maps = await Promise.all(uniq.map((s) => storeProducts(SHOPIFY_STORES[s].domain)))
  return new Map(uniq.map((s, i) => [s, maps[i]]))
}

export interface CompareAtPlan { compare_at_now: number | null; compare_at_new: number | null; compare_at_note: string }

const r2 = (n: number) => Math.round(n * 100) / 100

// Owner (11 Dec 2026): the compare-at moves with the price so the "% off" stays the same, max 70% off.
export function compareAtPlan(now: number | null | undefined, newPrice: number, sign = "", oldPrice?: number): CompareAtPlan {
  if (now === undefined) return { compare_at_now: null, compare_at_new: null, compare_at_note: "Compare-at not found (product not in the live store feed): check it in Shopify." }
  if (!now || !oldPrice || now <= oldPrice) return { compare_at_now: now || null, compare_at_new: null, compare_at_note: "No sale now: the compare-at stays empty." }
  const next = followCompareAt(oldPrice, now, newPrice)
  const off = Math.round((1 - oldPrice / now) * 100)
  if (next === null) return { compare_at_now: now, compare_at_new: null, compare_at_note: `Compare-at ${sign}${r2(now)} is cleared.` }
  const offNew = Math.round((1 - newPrice / next) * 100)
  return { compare_at_now: now, compare_at_new: next, compare_at_note: `Compare-at moves with the price: ${sign}${r2(now)} → ${sign}${r2(next)} (${offNew}% off${offNew < off - 1 ? `, capped at 70%; was ${off}%` : ", same as now"}).` }
}
