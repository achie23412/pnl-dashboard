// Reads the owner's own drafts and every product's numbers per day, checks his drafting pattern against them (draft-pattern.ts)
// and saves the result in sync_status ("draft-pattern"). Runs every morning with the Drafting list; other limits than today's
// are only used after the owner's click. It changes nothing in Shopify.
import { getServiceClient } from "@/lib/supabase"
import { SHOPIFY_STORES } from "@/lib/constants"
import { STORE_CURRENCY, fetchLatestEurRatesStrict } from "@/lib/currency"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { storeOrders } from "@/lib/store-sales-server"
import { fetchGoogleProductDaily } from "@/lib/windsor"
import { productStatusMap } from "@/lib/feed-watch"
import { OUTSIDE_BY } from "@/lib/gmc-health"
import { INSIGHT_STORES } from "@/lib/insights-server"
import { LIFE_FROM, PATTERN_RULE } from "@/lib/product-alerts"
import { addDays, checkPattern, sameLimits, FIRST_LIMITS, type PatternEvent, type PatternLimits, type PatternProduct, type SavedPattern } from "@/lib/draft-pattern"

const KEY = "draft-pattern"
// His drafts of the last 4 weeks: how he drafts now. With the 30 days of numbers before the first one that is just inside the
// 60 days of orders Shopify gives: further back sales are missing, and a good seller would look like one that stopped.
const LEARN_DAYS = 29

export interface PatternState extends SavedPattern {
  turned_down?: PatternLimits | null // limits he said no to: not asked again
  history?: { at: string; from: PatternLimits; to: PatternLimits }[]
}

async function load(): Promise<PatternState> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KEY).maybeSingle()
  if (error) throw new Error(`the saved pattern was not read: ${error.message}`) // never the first limits instead of his own
  const s = data?.result as PatternState | undefined
  return s?.limits ? s : { limits: FIRST_LIMITS, check: null, checked_at: null }
}
async function save(s: PatternState) {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KEY, ran_at: new Date().toISOString(), ok: true, result: s }, { onConflict: "key" })
  if (error) throw new Error(`the pattern was not saved: ${error.message}`)
}
export const readPattern = load

// Products that went to draft or live. A size or colour the supplier can't make is logged as "draft" too, but the product stays
// live. Oldest first, 1,000 at a time
async function readEvents(since: string): Promise<PatternEvent[]> {
  const out: PatternEvent[] = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await getServiceClient().from("feed_changes").select("id, store, product_id, variant_id, kind, reason, created_by, created_at, applied_at")
      .eq("status", "applied").in("kind", ["draft", "publish"]).gte("created_at", `${since}T00:00:00Z`).order("created_at", { ascending: true }).order("id", { ascending: true }).range(from, from + 999)
    if (error) throw new Error(`the product changes were not read: ${error.message}`)
    for (const c of data || []) {
      const reason = String(c.reason || "")
      if (c.kind === "draft" && (c.variant_id || /^(Supplier out of stock: |Drafting SOP size check)/.test(reason))) continue
      out.push({
        store: c.store, id: String(c.product_id), at: c.applied_at || c.created_at, kind: c.kind === "draft" ? "draft" : "live",
        own: c.kind === "draft" && (c.created_by === OUTSIDE_BY || reason === `Product Actions: ${PATTERN_RULE}`),
      })
    }
    if (!data || data.length < 1000) return out
  }
}

/** Checks the pattern against everything he drafted and kept until now. Throws when a part can't be read: half the sales
 *  would look like products that stopped selling. The last good check then stays. */
export async function learnPattern(): Promise<PatternState> {
  const today = new Date().toISOString().slice(0, 10), yesterday = addDays(today, -1)
  const since = addDays(today, -LEARN_DAYS)
  const start = addDays(since, -30), from = start > LIFE_FROM ? start : LIFE_FROM
  const deadline = Date.now() + 40_000
  const [google, events, status, fx, ...orders] = await Promise.all([
    fetchGoogleProductDaily(from, yesterday), // € per product per day
    readEvents(since),
    productStatusMap(),
    fetchLatestEurRatesStrict(), // ECB, or an error
    ...INSIGHT_STORES.map(async (store) => {
      const cfg = SHOPIFY_STORES[store], token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) throw new Error(`${store}: no Shopify token`)
      return { store, copy: await storeOrders(store, cfg.domain, token, deadline) }
    }),
  ])
  if (!google.length) throw new Error("Google's ad spend per product was not read")
  const products = new Map<string, PatternProduct & { by: Map<string, PatternProduct["days"][number]> }>()
  const dayOf = (store: string, id: string, day: string) => {
    const k = `${store}|${id}`
    let p = products.get(k)
    if (!p) products.set(k, (p = { store, id, days: [], by: new Map() }))
    let d = p.by.get(day)
    if (!d) { p.by.set(day, (d = { day, spend: 0, units: 0, sales: 0 })); p.days.push(d) }
    return d
  }
  for (const g of google) if (INSIGHT_STORES.includes(g.store)) dayOf(g.store, g.productId, g.date).spend += g.spend
  for (const { store, copy } of orders) {
    const cur = STORE_CURRENCY[store] || "EUR", perEur = cur === "EUR" ? 1 : fx[cur as "USD" | "GBP" | "AUD"]
    for (const [, day, items] of copy.orders) {
      if (day < from || day > yesterday) continue
      for (const [p, qty, price, , off] of items) {
        const id = copy.products[p]?.[1]
        if (!id) continue
        const d = dayOf(store, id, day)
        d.units += qty; d.sales += (price * qty - (copy.net ? off || 0 : 0)) / perEur
      }
    }
  }
  const before = await load()
  const check = checkPattern({
    products: Array.from(products.values()), events, today, since, limits: before.limits,
    liveNow: new Set(Object.keys(status).filter((k) => status[k].status === "active")),
  })
  if (check?.next && before.turned_down && sameLimits(check.next.limits, before.turned_down)) check.next = null
  // Read again: his click during these seconds stays
  const last = await load()
  const next: PatternState = { ...last, check: sameLimits(last.limits, before.limits) ? check : last.check, checked_at: new Date().toISOString() }
  await save(next)
  return next
}

/** His answer on the offered limits. `limits` = the ones he saw: an older page never switches on something else. */
export async function answerPattern(use: boolean, limits: PatternLimits): Promise<PatternState> {
  const s = await load()
  const offered = s.check?.next
  if (!offered || !sameLimits(offered.limits, limits)) throw new Error("These limits are not offered any more. Refresh the page.")
  const check = { ...s.check!, next: null }
  const next: PatternState = use
    ? { ...s, limits: offered.limits, turned_down: null, check: { ...check, found: offered.found, kept: offered.kept, after: null }, history: [...(s.history || []), { at: new Date().toISOString(), from: s.limits, to: offered.limits }].slice(-20) }
    : { ...s, turned_down: offered.limits, check }
  await save(next)
  return next
}
