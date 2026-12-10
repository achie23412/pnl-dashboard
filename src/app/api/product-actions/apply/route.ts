// "Approve and apply" on Product Actions → To do: makes the approved fixes in Shopify in one go.
//  - draft:  product status → draft (Google stores go through requestChanges, so the 15%/20% feed rule counts it)
//  - price:  every variant to the new price; compare-at kept while higher, cleared once the new price reaches it
//            (never raised, lib/compare-at.ts); saved like Apply on the Prices tab (7-day wait, ladders)
//  - ladder: same price change to the ladder's next step, then the ladder moves one step
// Owner only. Google rejections and listing fixes are not in here: those need a person.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { shopify, requestChanges, feedRoom, logFeedChange, isGoogleStore } from "@/lib/gmc-health"
import type { ApplyPayload } from "@/lib/product-alerts"

export const maxDuration = 300

interface Item extends ApplyPayload { id: string; store: string; product: string | null; product_ids: string[] }
interface Result { id: string; ok: boolean; status: "applied" | "queued" | "failed"; msg: string }

const BY = "Product Actions (approved)"
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()

async function findProductIds(store: string, title: string | null, ids: string[]): Promise<string[]> {
  if (ids.length) return ids
  if (!title) return []
  const j = await shopify<{ products: { id: number; title: string; status: string }[] }>(store, `products.json?title=${encodeURIComponent(title)}&fields=id,title,status&limit=10`)
  const hits = (j.products || []).filter((p) => norm(p.title) === norm(title))
  const live = hits.filter((p) => p.status === "active")
  return (live.length ? live : hits).slice(0, 1).map((p) => String(p.id))
}

// x.95 ending for variants that had a different price than the product's main price
const scaled = (v: number, ratio: number) => Math.max(0.95, Math.round(v * ratio) - 0.05)

async function setPrice(store: string, pid: string, oldPrice: number, newPrice: number) {
  const j = await shopify<{ product: { variants: { id: number; price: string; compare_at_price: string | null }[] } }>(store, `products/${pid}.json?fields=id,variants`)
  const ratio = newPrice / oldPrice
  let cleared = 0
  for (const v of j.product?.variants || []) {
    const cur = Number(v.price)
    const np = Math.abs(cur - oldPrice) < 0.01 ? newPrice : scaled(cur, ratio)
    const cmp = Number(v.compare_at_price) || 0
    const clear = cmp > 0 && cmp <= np
    if (clear) cleared++
    if (Math.abs(cur - np) < 0.005 && !clear) continue
    await shopify(store, `variants/${v.id}.json`, { method: "PUT", body: { variant: { id: v.id, price: np.toFixed(2), ...(clear ? { compare_at_price: null } : {}) } } })
  }
  return cleared ? ` · compare-at cleared on ${cleared} variant${cleared === 1 ? "" : "s"}` : ""
}

async function internal(req: NextRequest, path: string, method: string, body: unknown) {
  const res = await fetch(`${req.nextUrl.origin}${path}`, {
    method, headers: { "Content-Type": "application/json", cookie: req.headers.get("cookie") || "" }, body: JSON.stringify(body), cache: "no-store",
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j.error || `${path} ${res.status}`)
  return j
}

async function applyOne(req: NextRequest, it: Item): Promise<Result> {
  const ids = await findProductIds(it.store, it.product, it.product_ids || [])
  if (!ids.length) return { id: it.id, ok: false, status: "failed", msg: "Product not found in Shopify by its title" }
  const google = isGoogleStore(it.store)

  if (it.kind === "draft") {
    if (google) {
      const r = await requestChanges(ids.map((pid) => ({ store: it.store, product_id: pid, title: it.product, kind: "draft" as const, reason: `Product Actions: ${it.rule || "draft"}` })), BY)
      const bad = r.find((x) => x.status === "failed")
      if (bad) return { id: it.id, ok: false, status: "failed", msg: bad.error || "Draft failed" }
      if (r.some((x) => x.status === "queued")) return { id: it.id, ok: true, status: "queued", msg: `Feed room used: queued for ${r[0].planned_for}` }
      return { id: it.id, ok: true, status: "applied", msg: "Set to draft" }
    }
    for (const pid of ids) await shopify(it.store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), status: "draft" } } })
    return { id: it.id, ok: true, status: "applied", msg: "Set to draft" }
  }

  const oldP = Number(it.old_price), newP = Number(it.new_price)
  if (!(oldP > 0) || !(newP > 0)) return { id: it.id, ok: false, status: "failed", msg: "Old and new price needed" }
  const pid = ids[0]
  if (google) {
    const room = await feedRoom(it.store, pid, "price")
    if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
  }
  const extra = await setPrice(it.store, pid, oldP, newP)
  if (it.kind === "ladder") {
    await internal(req, "/api/price-ladder", "PATCH", { ladder_id: it.ladder_id, action: "advance" })
  } else {
    const multi = (it.all_steps?.length || 0) > 1 && it.target_price
    await internal(req, "/api/price-suggestions", "POST", {
      product_name: it.product, store: it.store, old_price: oldP, new_price: newP,
      change_pct: Math.round(((newP - oldP) / oldP) * 1000) / 10, rule: it.rule_id || "manual",
      ...(multi ? { target_price: it.target_price, all_steps: it.all_steps } : {}),
    })
  }
  if (google) await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "price", old_value: oldP.toFixed(2), new_value: newP.toFixed(2), reason: it.kind === "ladder" ? "Price Ladder: next step" : `Price Suggestions: ${it.rule || it.rule_id}` }, BY)
  return { id: it.id, ok: true, status: "applied", msg: `Price ${oldP} → ${newP}${extra}` }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const items: Item[] = Array.isArray(body.items) ? body.items.slice(0, 200) : []
  if (!items.length) return NextResponse.json({ error: "Nothing selected" }, { status: 400 })
  const results: Result[] = []
  // One at a time: Shopify's rate limit, and the feed counter must see each change before the next
  for (const it of items) {
    try { results.push(await applyOne(req, it)) }
    catch (e) { results.push({ id: it.id, ok: false, status: "failed", msg: e instanceof Error ? e.message : String(e) }) }
  }
  return NextResponse.json({ results, applied: results.filter((r) => r.status === "applied").length, queued: results.filter((r) => r.status === "queued").length, failed: results.filter((r) => !r.ok).length })
}
