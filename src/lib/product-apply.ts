// Shopify changes for Product Actions (server only): used by "Approve and apply" (/api/product-actions/apply),
// Next step on the Price Ladder page, and the morning job that moves Price Ladders by itself
// (/api/cron/price-advance).
import { getServiceClient } from "@/lib/supabase"
import { shopify, feedRoom, logFeedChange, isGoogleStore } from "@/lib/gmc-health"
import { followCompareAt } from "@/lib/sale-cap"

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

export async function findProductIds(store: string, title: string | null, ids: string[]): Promise<string[]> {
  if (ids.length) return ids
  if (!title) return []
  const j = await shopify<{ products: { id: number; title: string; status: string }[] }>(store, `products.json?title=${encodeURIComponent(title)}&fields=id,title,status&limit=10`)
  const hits = (j.products || []).filter((p) => norm(p.title) === norm(title))
  const live = hits.filter((p) => p.status === "active")
  return (live.length ? live : hits).slice(0, 1).map((p) => String(p.id))
}

// EVERY variant to the same new price (owner, 11 Dec 2026: "when price change always change all variants the same
// time"; variants used to be scaled from their own price, which left e.g. red boots at $89.95 next to black at $49.95).
// Compare-at moves WITH the price so each variant keeps its "% off" (owner, 11 Dec 2026), at most 70% off; a variant
// with no sale now keeps none (lib/sale-cap.ts). oldPrice is only used in the callers' log message.
export async function setPrice(store: string, pid: string, _oldPrice: number, newPrice: number): Promise<string> {
  const j = await shopify<{ product: { variants: { id: number; price: string; compare_at_price: string | null }[] } }>(store, `products/${pid}.json?fields=id,variants`)
  let moved = 0, capped = 0
  // All variants in ONE call (was one call per variant: a 10-variant product hit Shopify's 2-calls-per-second limit).
  // Every variant id is sent, so none is removed; unchanged ones are sent with their id only.
  const out: { id: number; price?: string; compare_at_price?: string | null }[] = []
  let changes = 0
  for (const v of j.product?.variants || []) {
    const cur = Number(v.price)
    const cmp = Number(v.compare_at_price) || 0
    const want = followCompareAt(cur, cmp || null, newPrice)
    const cmpChange = Math.abs((want ?? 0) - cmp) > 0.005
    if (cmpChange) moved++
    if (want !== null && cmp > cur && Math.abs(want - Math.round(newPrice * (cmp / cur)) + 0.05) > 0.01) capped++
    if (Math.abs(cur - newPrice) < 0.005 && !cmpChange) continue
    out.push({ id: v.id, price: newPrice.toFixed(2), ...(cmpChange ? { compare_at_price: want === null ? null : want.toFixed(2) } : {}) })
    changes++
  }
  if (changes) {
    const done = new Set(out.map((x) => x.id))
    for (const v of j.product?.variants || []) if (!done.has(v.id)) out.push({ id: v.id })
    await shopify(store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), variants: out } } })
  }
  return `${moved ? ` · compare-at moved with the price on ${moved} variant${moved === 1 ? "" : "s"} (same % off)` : ""}${capped ? `, ${capped} held at max 70% off` : ""}`
}

type Ladder = { id: number; store: string; product_name: string; steps: number[]; current_step: number; status: string }

// Move a ladder one step in the database (log, price_changes for the 7-day wait, status)
export async function advanceLadderDb(ladder: Ladder, ordersDayBefore: number | null = null) {
  const sb = getServiceClient()
  const steps = ladder.steps || []
  const cur = ladder.current_step || 0
  const next = cur + 1
  const done = next >= steps.length - 1
  await sb.from("price_ladder_log").insert({ ladder_id: ladder.id, step_from: cur, step_to: next, old_price: steps[cur], new_price: steps[next], orders_day_before: ordersDayBefore })
  await sb.from("price_changes").insert({
    product_name: ladder.product_name, store: ladder.store, old_price: steps[cur], new_price: steps[next],
    change_pct: Math.round(((steps[next] - steps[cur]) / steps[cur]) * 1000) / 10, rule: "price_ladder", status: "applied", applied_at: new Date().toISOString(),
  }).then(() => {}, () => {})
  const { data, error } = await sb.from("price_ladders").update({
    current_step: next, status: done ? "completed" : "active", updated_at: new Date().toISOString(),
    ...(done ? { completed_at: new Date().toISOString() } : {}),
  }).eq("id", ladder.id).select().single()
  if (error) throw new Error(error.message)
  return { ladder: data, done, newPrice: steps[next] }
}

// One ladder step end to end: feed room, Shopify price, ladder moves, feed log
export async function applyLadderStep(ladder: Ladder, by: string, cap: "target" | "hard"): Promise<{ ok: boolean; msg: string }> {
  const steps = ladder.steps || []
  const cur = ladder.current_step || 0
  if (ladder.status !== "active") return { ok: false, msg: "Ladder is not active" }
  if (cur >= steps.length - 1) return { ok: false, msg: "Already at target price" }
  const oldP = steps[cur], newP = steps[cur + 1]
  const ids = await findProductIds(ladder.store, ladder.product_name, [])
  if (!ids.length) return { ok: false, msg: "Product not found in Shopify by its title" }
  if (isGoogleStore(ladder.store)) {
    const room = await feedRoom(ladder.store, ids[0], "price", cap)
    if (!room.ok) return { ok: false, msg: room.error }
  }
  const extra = await setPrice(ladder.store, ids[0], oldP, newP)
  const r = await advanceLadderDb(ladder)
  await logFeedChange({ store: ladder.store, product_id: ids[0], title: ladder.product_name, kind: "price", old_value: oldP.toFixed(2), new_value: newP.toFixed(2), reason: "Price Ladder: next step" }, by)
  return { ok: true, msg: `Price ${oldP} → ${newP}${extra}${r.done ? " · target reached" : ""}` }
}
