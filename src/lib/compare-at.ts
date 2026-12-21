// Compare-at ("was") price to go with a price change. Read live from each store's public products.json.
// Owner rule (11 Dec 2026): the compare-at moves with the price (same % off), max 70% off. Risk flag
// (MARKETING_PSYCHOLOGY.md, DP-05, High): a raised "was" price you never charged can break these rules:
// EU: the "was" price must be the lowest price of the 30 days before; US: a real former price.
// Google also flags a compare-at that isn't higher than the price (gmc-check.ts).
import { followCompareAt } from "@/lib/sale-cap"
import { SHOPIFY_STORES } from "@/lib/constants"
import { shopify } from "@/lib/gmc-health"

export const normTitle = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

type Live = { price: number; compareAt: number | null; id?: string; title?: string }

const liveOf = (v: { price: string; compare_at_price: string | null }[]): Live => {
  const prices = v.map((x) => Number(x.price)).filter((n) => n > 0)
  const cmps = v.map((x) => Number(x.compare_at_price)).filter((n) => n > 0)
  return { price: prices.length ? Math.min(...prices) : 0, compareAt: cmps.length ? Math.max(...cmps) : null }
}

// Renamed with the GMC SEO title (18 Dec 2026: three W&F Price Ladders held as "Compare-at not found" and never stepped):
// "Men's Slim Fit Stretch Shirt" is live as "Men's Slim Fit Stretch Shirt – Long Sleeve, Wrinkle Resistant". The short
// name finds it too, when exactly one live product has that name before " – " and no product is called just that (same
// rule as findProductIds, which already finds it for the Shopify write).
function addShortNames(out: Map<string, Live>, list: { title: string; live: Live }[]) {
  const short = (t: string) => normTitle(t.split(/\s[–—-]\s/)[0])
  const count = new Map<string, number>()
  for (const p of list) {
    const k = short(p.title)
    if (k && k !== normTitle(p.title)) count.set(k, (count.get(k) || 0) + 1)
  }
  for (const p of list) {
    const k = short(p.title)
    if (count.get(k) === 1 && !out.has(k)) out.set(k, p.live)
  }
}

// Live products from the store's Admin API (status active), paged by product id. Owner, 18 Dec 2026: the public
// products.json pages don't hold the same products on every read, so a third of W&F's price suggestions had no live
// price or compare-at (Relaxed Fit Cargo Trousers showed €36, the price it sold at, while it was live at €38.45).
async function adminProducts(store: string): Promise<Map<string, Live>> {
  const out = new Map<string, Live>()
  const all: { title: string; live: Live }[] = []
  let since = 0
  for (let i = 0; i < 40; i++) {
    const j = await shopify<{ products?: { id: number; title: string; variants?: { price: string; compare_at_price: string | null }[] }[] }>(
      store, `products.json?limit=250&status=active&since_id=${since}&fields=id,title,variants`)
    const list = j.products || []
    for (const p of list) {
      const live = { ...liveOf(p.variants || []), id: String(p.id), title: p.title }
      out.set(normTitle(p.title), live)
      all.push({ title: p.title, live })
    }
    if (list.length < 250) break
    since = list[list.length - 1].id
  }
  addShortNames(out, all)
  return out
}

// Public feed: only for a store without Admin access
async function storeProducts(domain: string): Promise<Map<string, Live>> {
  const out = new Map<string, Live>()
  const all: { title: string; live: Live }[] = []
  try {
    for (let page = 1; page <= 40; page++) {
      const res = await fetch(`https://${domain}/products.json?limit=250&page=${page}`, {
        headers: { "User-Agent": "Mozilla/5.0 (compatible; pnl-dashboard)" },
        cache: "no-store", // a page over 2 MB froze in the saved copy: see store-products.ts
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok) break
      const batch: { id: number; title: string; variants?: { price: string; compare_at_price: string | null }[] }[] = (await res.json()).products || []
      for (const p of batch) {
        const live = { ...liveOf(p.variants || []), id: String(p.id), title: p.title }
        out.set(normTitle(p.title), live)
        all.push({ title: p.title, live })
      }
      if (batch.length < 250) break
    }
  } catch { /* store unreachable: no compare-at info */ }
  addShortNames(out, all)
  return out
}

// store -> (normalised title -> live price and compare-at)
export async function liveCompareAt(stores: string[]): Promise<Map<string, Map<string, Live>>> {
  const uniq = Array.from(new Set(stores)).filter((s) => SHOPIFY_STORES[s])
  const maps = await Promise.all(uniq.map((s) => adminProducts(s).catch(() => storeProducts(SHOPIFY_STORES[s].domain))))
  return new Map(uniq.map((s, i) => [s, maps[i]]))
}

export interface CompareAtPlan { compare_at_now: number | null; compare_at_new: number | null; compare_at_note: string }

const r2 = (n: number) => Math.round(n * 100) / 100

// Owner (11 Dec 2026): the compare-at moves with the price so the "% off" stays the same, max 70% off.
export function compareAtPlan(now: number | null | undefined, newPrice: number, sign = "", oldPrice?: number): CompareAtPlan {
  if (now === undefined) return { compare_at_now: null, compare_at_new: null, compare_at_note: "Compare-at not found (product not in the live store feed): check it in Shopify." }
  if (!now || !oldPrice || now <= oldPrice) return { compare_at_now: now || null, compare_at_new: null, compare_at_note: "No compare-at." }
  const next = followCompareAt(oldPrice, now, newPrice)
  const off = Math.round((1 - oldPrice / now) * 100)
  if (next === null) return { compare_at_now: now, compare_at_new: null, compare_at_note: `Compare-at ${sign}${r2(now)} is cleared.` }
  const offNew = Math.round((1 - newPrice / next) * 100)
  return { compare_at_now: now, compare_at_new: next, compare_at_note: `Compare-at ${sign}${r2(now)} → ${sign}${r2(next)} (${offNew}% off${offNew < off - 1 ? `, capped at 70%; was ${off}%` : ", same as now"}).` }
}
