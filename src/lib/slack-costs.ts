// Supplier costs said in Slack (server only). Owner, 21 Dec 2026, on USAdrop's "#51124 … The COG for this product is
// $52.90, and the selling price is $59. Should we cancel the order?": "this in our slack channel we should then raise
// the price of this product".
// Learned by the channel reader (slack-channel-read.ts) from the supplier's own words about ONE order whose product is
// known exactly (the order's only item, or its title in the message). Used only by the price rules, and only for a
// product with no USAdrop price yet: the P&L COGS still come from USAdrop's order list, invoices and quote sheet.
// Saved in sync_status "slack-costs"; the newest answer per product wins.
import { revalidateTag } from "next/cache"
import { getServiceClient } from "./supabase"

export type SlackCost = { store: string; product_id: string; title: string; usd: number; order: string; at: string; supplier: string; link?: string }
export const SLACK_COSTS_KEY = "slack-costs"
type Saved = { items?: SlackCost[]; backfilled_at?: string }

export async function loadSlackCosts(): Promise<Saved & { items: SlackCost[] }> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", SLACK_COSTS_KEY).maybeSingle()
  if (error) throw new Error(`Slack costs: ${error.message}`)
  const r = (data?.result || {}) as Saved
  return { ...r, items: r.items || [] }
}

export async function saveSlackCosts(add: SlackCost[], backfilled = false): Promise<number> {
  if (!add.length && !backfilled) return 0
  const prev = await loadSlackCosts()
  const m = new Map(prev.items.map((c) => [`${c.store}|${c.product_id}`, c]))
  let n = 0
  for (const c of add) {
    const k = `${c.store}|${c.product_id}`
    const old = m.get(k)
    if (old && old.at >= c.at) continue
    m.set(k, c)
    n++
  }
  const result: Saved = { items: Array.from(m.values()), backfilled_at: backfilled ? new Date().toISOString() : prev.backfilled_at }
  const { error } = await getServiceClient().from("sync_status").upsert({ key: SLACK_COSTS_KEY, ran_at: new Date().toISOString(), ok: true, result }, { onConflict: "key" })
  if (error) throw new Error(`Slack costs: ${error.message}`)
  // A new cost shows in Product Actions at once, not after the price list's 30-minute cache
  if (n) { try { revalidateTag("price-suggestions") } catch { /* outside a request: the cache runs out by itself */ } }
  return n
}
