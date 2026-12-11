// Compare-at ("was") price to go with a price change. Read live from each store's public products.json.
// Honest rule (MARKETING_PSYCHOLOGY.md, DP-05, High risk): never raise or invent a compare-at price.
// EU: the "was" price must be the lowest price of the 30 days before; US: a real former price.
// Google also flags a compare-at that isn't higher than the price (gmc-check.ts).
import { compareAtCap } from "@/lib/sale-cap"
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

export function compareAtPlan(now: number | null | undefined, newPrice: number, sign = ""): CompareAtPlan {
  if (now === undefined) return { compare_at_now: null, compare_at_new: null, compare_at_note: "Compare-at not found (product not in the live store feed): check it in Shopify. It must be higher than the new price or empty." }
  if (!now) return { compare_at_now: null, compare_at_new: null, compare_at_note: "No compare-at price now: leave it empty." }
  if (now > compareAtCap(newPrice)) {
    const cap = compareAtCap(newPrice)
    return { compare_at_now: now, compare_at_new: cap, compare_at_note: `Lower compare-at ${sign}${r2(now)} to ${sign}${r2(cap)}: a sale may show at most 70% off (owner rule). Never raise it.` }
  }
  if (now > newPrice) {
    const off = Math.round((1 - newPrice / now) * 100)
    return { compare_at_now: now, compare_at_new: now, compare_at_note: `Keep compare-at ${sign}${r2(now)} (shows ${off}% off). Don't raise it.` }
  }
  return { compare_at_now: now, compare_at_new: null, compare_at_note: `Clear the compare-at price (${sign}${r2(now)} is not higher than the new price ${sign}${r2(newPrice)}). Don't raise it: a "was" price you never charged is a legal risk, and Google flags a compare-at that isn't higher.` }
}
