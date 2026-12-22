// The reads behind product-match.ts. Every read that fails throws: "could not read" must never look like "no price changed
// this week" or "no ladder" (audit, 22 Dec 2026).
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { allIds, inList, nameIndex, sameProduct, WAIT_DAYS, type IdsOf, type PriceMove, type Who } from "@/lib/product-match"

// Ladders, price changes and copies are saved by product name. This finds the Shopify product id(s) behind each name, also
// for a name the product had before it was renamed.
export async function idsByName(rows: { store: string; name: string }[]): Promise<IdsOf> {
  const db = getServiceClient()
  const names = Array.from(new Set(rows.map((r) => r.name).filter(Boolean)))
  type Row = { id: number; store: string; product_id: string; title: string | null; old_value: string | null }
  const titled: Row[][] = [], renamed: Row[][] = [], today: Row[][] = []
  const jobs: Promise<unknown>[] = []
  for (let i = 0; i < names.length; i += 40) {
    const list = inList(names.slice(i, i + 40)) // 40 titles at a time: a longer address is refused
    jobs.push(
      selectAll<Row>(db, "feed_changes", "id,store,product_id,title", (q) => q.filter("title", "in", list), "id").then((x) => titled.push(x)),
      selectAll<Row>(db, "feed_changes", "id,store,product_id,old_value", (q) => q.eq("kind", "title").filter("old_value", "in", list), "id").then((x) => renamed.push(x)),
      selectAll<Row>(db, "feed_snapshot", "store,product_id,title", (q) => q.filter("title", "in", list), "product_id").then((x) => today.push(x)),
    )
  }
  await Promise.all(jobs)
  return nameIndex(
    [...titled.flat().map((r) => ({ store: r.store, name: r.title, id: r.product_id })), ...renamed.flat().map((r) => ({ store: r.store, name: r.old_value, id: r.product_id }))],
    today.flat().map((r) => ({ store: r.store, name: r.title, id: r.product_id })),
  )
}

// Every price change since then (one store, or all): the feed log has the product id (Google stores), price_changes only
// the name. `at` = when it reached Shopify: a queued change is made a day or more before it is applied.
export async function priceMoves(sinceIso: string, store?: string): Promise<PriceMove[]> {
  const db = getServiceClient()
  type Feed = { id: number; store: string; product_id: string; title: string | null; old_value: string | null; new_value: string | null; applied_at: string }
  type Log = { store: string; product_name: string; old_price: number | null; new_price: number | null; created_at: string }
  const mine = (q: any) => (store ? q.eq("store", store) : q)
  const [feed, log] = await Promise.all([
    selectAll<Feed>(db, "feed_changes", "id,store,product_id,title,old_value,new_value,applied_at", (q) => mine(q.eq("kind", "price").eq("status", "applied").gte("applied_at", sinceIso)), "id"),
    selectAll<Log>(db, "price_changes", "store,product_name,old_price,new_price,created_at", (q) => mine(q.eq("status", "applied").gte("created_at", sinceIso)), "created_at"),
  ])
  const ids = await idsByName(log.map((r) => ({ store: r.store, name: r.product_name })))
  const price = (n: number | null) => (n != null ? Number(n).toFixed(2) : null)
  return [
    ...feed.map((r) => ({ from: "feed" as const, store: r.store, name: r.title || "", ids: [String(r.product_id)], at: r.applied_at, old_value: r.old_value, new_value: r.new_value })),
    ...log.map((r) => ({ from: "prices" as const, store: r.store, name: r.product_name, ids: allIds(ids(r.store, r.product_name)), at: r.created_at, old_value: price(r.old_price), new_value: price(r.new_price) })),
  ]
}
export const weekAgo = () => new Date(Date.now() - WAIT_DAYS * 86400000).toISOString()

// The store's running (or also paused) Price Ladders of this product, whatever name they were saved under
export async function laddersOf(p: Who, statuses: string[]): Promise<{ id: number; product_name: string; status: string }[]> {
  const rows = await selectAll<{ id: number; store: string; product_name: string; status: string }>(getServiceClient(), "price_ladders", "id,store,product_name,status", (q) => q.eq("store", p.store).in("status", statuses), "id")
  const ids = await idsByName(rows.map((r) => ({ store: r.store, name: r.product_name })))
  return rows.filter((r) => sameProduct({ store: r.store, name: r.product_name, ids: allIds(ids(r.store, r.product_name)) }, p))
}

// The bestseller copies made so far (price_changes, rule "duplicate", under the original's name)
export const copiesMade = (store?: string) =>
  selectAll<{ store: string; product_name: string; created_at: string }>(getServiceClient(), "price_changes", "store,product_name,created_at", (q) => (store ? q.eq("store", store) : q).eq("rule", "duplicate"), "created_at")

// When a copy of this product was made, null = never
export async function copyMadeOn(p: Who): Promise<string | null> {
  const rows = await copiesMade(p.store)
  const ids = await idsByName(rows.map((r) => ({ store: r.store, name: r.product_name })))
  return rows.find((r) => sameProduct({ store: r.store, name: r.product_name, ids: allIds(ids(r.store, r.product_name)) }, p))?.created_at || null
}
