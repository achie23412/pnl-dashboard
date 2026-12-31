// Shopify changes for Product Actions (server only): used by "Approve and apply" (/api/product-actions/apply),
// Next step on the Price Ladder page, and the morning job that moves Price Ladders by itself
// (/api/cron/price-advance).
import { getServiceClient } from "@/lib/supabase"
import { shopify, shopifyGql, feedRoom, logFeedChange, isGoogleStore } from "@/lib/gmc-health"
import { followCompareAt, cappedCompareAt, alignedCompareAt } from "@/lib/sale-cap"
import { ladderStepsRounded } from "@/lib/price-ladder-steps"
import { movedPrice, movedText, usPriceOnly, US_ONLY } from "@/lib/price-ladder-check"
import { selectAll } from "@/lib/opportunity-db"
import { allIds, samePrices } from "@/lib/product-match"
import { idsByName } from "@/lib/product-match-server"

const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

export async function findProductIds(store: string, title: string | null, ids: string[]): Promise<string[]> {
  if (ids.length) return ids
  if (!title) return []
  const j = await shopify<{ products: { id: number; title: string; status: string }[] }>(store, `products.json?title=${encodeURIComponent(title)}&fields=id,title,status&limit=10`)
  const hits = (j.products || []).filter((p) => norm(p.title) === norm(title))
  const live = hits.filter((p) => p.status === "active")
  if (hits.length) return (live.length ? live : hits).slice(0, 1).map((p) => String(p.id))
  // Renamed with the GMC SEO title (owner, 15 Dec 2026: W&F raises "not found in Shopify"): "Men's Leather Cowboy Ankle
  // Boots" is now "Men's Leather Cowboy Ankle Boots – Pointed Toe, Western Stitching". Match the part before " – " in
  // the store's feed snapshot; only when exactly one product (active first) matches, never a guess between two.
  const { data } = await getServiceClient().from("feed_snapshot").select("product_id,title,status").eq("store", store).ilike("title", `${title.replace(/[%_]/g, "")}%`).limit(20)
  const base = (t: string) => norm(t.split(/\s[–—-]\s/)[0])
  const same = (data || []).filter((p) => p.title && base(p.title) === norm(title))
  const act = same.filter((p) => p.status === "active")
  const pick = act.length ? act : same
  if (pick.length) return pick.length === 1 ? [String(pick[0].product_id)] : []
  // Another title altogether by now: the feed log still has its product id under this name (audit, 22 Dec 2026)
  const { logged } = (await idsByName([{ store, name: title }]))(store, title)
  return logged.length === 1 ? logged : []
}

// EVERY variant to the same new price (owner, 11 Dec 2026: "when price change always change all variants the same
// time"; variants used to be scaled from their own price, which left e.g. red boots at $89.95 next to black at $49.95).
// Compare-at moves WITH the price so each variant keeps its "% off" (owner, 11 Dec 2026), at most 70% off; a variant
// with no sale now keeps none (lib/sale-cap.ts). oldPrice is only used in the callers' log message.
// Compare-at: every variant gets the same one, the product's original % off scaled to the new price (alignedCompareAt);
// fixedCompare overrides it (null = no sale), still max 70% off.
export async function setPrice(store: string, pid: string, _oldPrice: number, newPrice: number, fixedCompare?: number | null): Promise<string> {
  // GraphQL: works for any number of variants (REST stops at 100) and only touches the variants that change
  type V = { id: string; price: string; compareAtPrice: string | null }
  const all: V[] = []
  let after: string | null = null
  for (let page = 0; page < 10; page++) {
    const d: { product: { variants: { nodes: V[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null } = await shopifyGql(store,
      `query($id: ID!, $after: String) { product(id: $id) { variants(first: 250, after: $after) { nodes { id price compareAtPrice } pageInfo { hasNextPage endCursor } } } }`,
      { id: `gid://shopify/Product/${pid}`, after })
    if (!d.product) throw new Error("Product not found in Shopify")
    all.push(...d.product.variants.nodes)
    if (!d.product.variants.pageInfo.hasNextPage) break
    after = d.product.variants.pageInfo.endCursor
  }
  let moved = 0, capped = 0
  // Every price change also aligns the compare-at: one "% off" for all variants, the product's original % (owner, 13 Dec 2026)
  const aligned = fixedCompare !== undefined ? cappedCompareAt(newPrice, fixedCompare) : alignedCompareAt(all.map((v) => ({ price: Number(v.price), compareAt: Number(v.compareAtPrice) || null })), newPrice)
  const out: { id: string; price: string; compareAtPrice?: string | null }[] = []
  for (const v of all) {
    const cur = Number(v.price)
    const cmp = Number(v.compareAtPrice) || 0
    const want = aligned
    const cmpChange = Math.abs((want ?? 0) - cmp) > 0.005
    if (cmpChange) moved++
    if (want !== null && cmp > cur && Math.abs(want - Math.round(newPrice * (cmp / cur)) + 0.05) > 0.01) capped++
    if (Math.abs(cur - newPrice) < 0.005 && !cmpChange) continue
    out.push({ id: v.id, price: newPrice.toFixed(2), ...(cmpChange ? { compareAtPrice: want === null ? null : want.toFixed(2) } : {}) })
  }
  // Up to 250 variants per call
  for (let i = 0; i < out.length; i += 250) {
    const d: { productVariantsBulkUpdate: { userErrors: { field: string[] | null; message: string }[] } } = await shopifyGql(store,
      `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { userErrors { field message } } }`,
      { productId: `gid://shopify/Product/${pid}`, variants: out.slice(i, i + 250) })
    const errs = d.productVariantsBulkUpdate.userErrors
    if (errs.length) throw new Error(`Shopify: ${errs.map((e) => e.message).join("; ").slice(0, 200)}`)
  }
  // Check it really landed: read the variants back; every one must have the new price (else it counts as failed)
  if (out.length) {
    const want = new Map(out.map((x) => [x.id, x]))
    let wrong = 0
    let after2: string | null = null
    for (let page = 0; page < 10; page++) {
      const d: { product: { variants: { nodes: V[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } | null } = await shopifyGql(store,
        `query($id: ID!, $after: String) { product(id: $id) { variants(first: 250, after: $after) { nodes { id price compareAtPrice } pageInfo { hasNextPage endCursor } } } }`,
        { id: `gid://shopify/Product/${pid}`, after: after2 })
      for (const v of d.product?.variants.nodes || []) {
        const w = want.get(v.id)
        if (Math.abs(Number(v.price) - newPrice) > 0.005) wrong++
        else if (w && "compareAtPrice" in w && Math.abs((Number(v.compareAtPrice) || 0) - (Number(w.compareAtPrice) || 0)) > 0.005) wrong++
      }
      if (!d.product?.variants.pageInfo.hasNextPage) break
      after2 = d.product.variants.pageInfo.endCursor
    }
    if (wrong) throw new Error(`Only partly changed in Shopify: ${wrong} variant${wrong === 1 ? "" : "s"} not at ${newPrice.toFixed(2)} yet. Apply it again.`)
  }
  return `${moved ? ` · compare-at moved with the price on ${moved} variant${moved === 1 ? "" : "s"} (same % off)` : ""}${capped ? `, ${capped} held at max 70% off` : ""}${usPriceOnly(store) ? ` · ${US_ONLY}` : ""}`
}

// product_id: the live product syncGoogleLadders found for it, so the step goes to the product it was worked out on
type Ladder = { id: number; store: string; product_name: string; steps: number[]; current_step: number; status: string; product_id?: string }

// Move a ladder one step in the database (log, price_changes for the 7-day wait, status)
export async function advanceLadderDb(ladder: Ladder, ordersDayBefore: number | null = null) {
  const sb = getServiceClient()
  const steps = ladderStepsRounded(ladder.steps)
  const cur = ladder.current_step || 0
  const next = cur + 1
  const done = next >= steps.length - 1
  // The 7-day clock reads this log: unsaved, the next morning would see the old step's 7+ days and step again (two steps
  // in two days), so the ladder doesn't move on without it (audit, 20 Dec 2026)
  const { error: logErr } = await sb.from("price_ladder_log").insert({ ladder_id: ladder.id, step_from: cur, step_to: next, old_price: steps[cur], new_price: steps[next], orders_day_before: ordersDayBefore })
  if (logErr) throw new Error(`Ladder step not saved (price log: ${logErr.message})`)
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
  const steps = ladderStepsRounded(ladder.steps)
  const cur = ladder.current_step || 0
  if (ladder.status !== "active") return { ok: false, msg: "Ladder is not active" }
  if (cur >= steps.length - 1) return { ok: false, msg: "Already at target price" }
  const oldP = steps[cur], newP = steps[cur + 1]
  const ids = await findProductIds(ladder.store, ladder.product_name, ladder.product_id ? [ladder.product_id] : [])
  if (!ids.length) return { ok: false, msg: "Product not found in Shopify by its title" }
  if (isGoogleStore(ladder.store)) {
    const room = await feedRoom(ladder.store, ids[0], "price", cap)
    if (!room.ok) return { ok: false, msg: room.error }
  } else {
    // Google ladders are aimed from the live price each time (syncGoogleLadders); nothing did that for the other stores
    const { product } = await shopify<{ product?: { variants?: { price: string }[] } }>(ladder.store, `products/${ids[0]}.json?fields=id,variants`)
    const live = (product?.variants || []).map((v) => Number(v.price)).filter((p) => p > 0)
    if (!live.length) return { ok: false, msg: "No step made: the live price couldn't be read in Shopify" }
    const moved = movedPrice(steps, cur, live)
    if (moved != null) return { ok: false, msg: movedText(moved) }
  }
  const log = () => logFeedChange({ store: ladder.store, product_id: ids[0], title: ladder.product_name, kind: "price", old_value: oldP.toFixed(2), new_value: newP.toFixed(2), reason: "Price Ladder: next step" }, by)
  const extra = await setPriceLogged(ladder.store, ids[0], oldP, newP, log)
  // Logged as soon as Shopify has it, so the feed % counts it even when saving the ladder step fails (audit, 20 Dec 2026)
  await log()
  const r = await advanceLadderDb(ladder)
  return { ok: true, msg: `Price ${oldP} → ${newP}${extra}${r.done ? " · target reached" : ""}` }
}

// setPrice, and when Shopify took only part of it ("Only partly changed") the feed change is logged before the error
// goes on: some variants are at the new price, so the Google feed changed (audit, 20 Dec 2026; the read-back marks the
// mixed prices)
export async function setPriceLogged(store: string, pid: string, oldPrice: number, newPrice: number, log: () => Promise<unknown>, fixedCompare?: number | null): Promise<string> {
  try {
    return await setPrice(store, pid, oldPrice, newPrice, fixedCompare)
  } catch (e) {
    if (/^Only partly changed/.test(e instanceof Error ? e.message : String(e))) await log().catch(() => undefined)
    throw e
  }
}

// Per Google ladder: the newest price change of its product made outside the ladder in the last 30 days (GMC Health, a
// change in Shopify admin found by the hourly check, a Product Actions variant fix), from the feed log (audit, 20 Dec
// 2026). The product's ids come from the feed log and the feed snapshot under the ladder's name, also when it was renamed.
// Used by the 07:45 run and the Price Ladder page (lib/price-ladder-check.ts clockStart), so both count the same 7 days.
export async function outsidePriceChanges(ladders: { id: number; store: string; product_name: string }[]): Promise<Map<number, string>> {
  const out = new Map<number, string>()
  const g = ladders.filter((l) => isGoogleStore(String(l.store)))
  if (!g.length) return out
  const since = new Date(Date.now() - 30 * 86400000).toISOString()
  const names = await idsByName(g.map((l) => ({ store: l.store, name: String(l.product_name) })))
  const idsOf = new Map(g.map((l) => [l.id, new Set(allIds(names(l.store, String(l.product_name))))]))
  const all = Array.from(new Set(Array.from(idsOf.values()).flatMap((x) => Array.from(x))))
  if (!all.length) return out
  const rows = await selectAll<{ store: string; product_id: string; applied_at: string | null; created_at: string; reason: string | null; old_value: string | null; new_value: string | null }>(
    getServiceClient(), "feed_changes", "id,store,product_id,applied_at,created_at,reason,old_value,new_value",
    (q) => q.eq("kind", "price").eq("status", "applied").in("product_id", all).gte("created_at", since), "id")
  for (const l of g) {
    const mine = idsOf.get(l.id)!
    for (const r of rows) {
      if (r.store !== l.store || !mine.has(String(r.product_id))) continue
      if (String(r.reason || "").startsWith("Price Ladder")) continue // its own steps: already in its log
      if (samePrices(r.old_value, r.new_value)) continue
      const at = r.applied_at || r.created_at
      if (!out.has(l.id) || Date.parse(at) > Date.parse(out.get(l.id)!)) out.set(l.id, at)
    }
  }
  return out
}
