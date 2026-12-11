// "Approve and apply" on Product Actions → To do: makes the approved fixes in Shopify in one go.
//  - draft:  product status → draft (Google stores go through requestChanges, so the 15%/20% feed rule counts it)
//  - price:  every variant to the new price; compare-at kept while higher, cleared once the new price reaches it
//            (moves with the price, same % off, max 70%: lib/sale-cap.ts); saved like Apply on the Prices tab (7-day wait, ladders)
//  - ladder: same price change to the ladder's next step, then the ladder moves one step
//  - variants: every variant to one price, compare-at lowered to max 70% off (owner, 11 Dec 2026)
//  - duplicate: a bestseller copied into a new DRAFT product at ~30% COGS (lib/product-duplicate.ts, Kevin)
// Owner only. Google rejections and listing fixes are not in here: those need a person.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { shopify, requestChanges, feedRoom, logFeedChange, isGoogleStore } from "@/lib/gmc-health"
import { findProductIds, setPrice, applyLadderStep } from "@/lib/product-apply"
import { createBestsellerDuplicate } from "@/lib/product-duplicate"
import { getServiceClient } from "@/lib/supabase"
import type { ApplyPayload } from "@/lib/product-alerts"

export const maxDuration = 300

interface Item extends ApplyPayload { id: string; store: string; product: string | null; product_ids: string[] }
interface Result { id: string; ok: boolean; status: "applied" | "queued" | "failed"; msg: string }

const BY = "Product Actions (approved)"

async function internal(req: NextRequest, path: string, method: string, body: unknown) {
  const res = await fetch(`${req.nextUrl.origin}${path}`, {
    method, headers: { "Content-Type": "application/json", cookie: req.headers.get("cookie") || "" }, body: JSON.stringify(body), cache: "no-store",
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j.error || `${path} ${res.status}`)
  return j
}

async function applyOne(req: NextRequest, it: Item): Promise<Result> {
  if (it.kind === "duplicate") {
    if (!isGoogleStore(it.store) || !it.product || !(Number(it.new_price) > 0)) return { id: it.id, ok: false, status: "failed", msg: "Duplicates are for Google store products with a price" }
    const ids0 = await findProductIds(it.store, it.product, [])
    if (ids0.length) {
      const room = await feedRoom(it.store, ids0[0], "publish", "target")
      if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
    }
    const d = await createBestsellerDuplicate(it.store, it.product, Number(it.new_price))
    // A duplicate takes 1 place in the day's 15% (owner): logged, so the batch is rebuilt with the room that's left
    await logFeedChange({ store: it.store, product_id: d.url.split("/").pop() || it.id, title: d.title, kind: "publish", old_value: null, new_value: String(it.new_price), reason: "Bestseller duplicate made (draft)" }, BY).catch(() => {})
    return { id: it.id, ok: true, status: "applied", msg: `Draft made: ${d.title}${d.aiPhotos ? ` · + ${d.aiPhotos} new angle${d.aiPhotos === 1 ? "" : "s"} by ${d.aiBy}` : ""}${d.aiNote ? ` · ${d.aiNote}` : ""} · ${d.url}` }
  }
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

  if (it.kind === "ladder") {
    const { data: ladder } = await getServiceClient().from("price_ladders").select("*").eq("id", it.ladder_id).single()
    if (!ladder) return { id: it.id, ok: false, status: "failed", msg: "Ladder not found" }
    const r = await applyLadderStep(ladder, BY, "target")
    return { id: it.id, ok: r.ok, status: r.ok ? "applied" : "failed", msg: r.msg }
  }

  if (it.kind === "variants") {
    const target = Number(it.new_price)
    if (!(target > 0)) return { id: it.id, ok: false, status: "failed", msg: "No price to set" }
    const pid = ids[0]
    if (google) {
      const room = await feedRoom(it.store, pid, "price", "target")
      if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
    }
    const extra = await setPrice(it.store, pid, Number(it.old_price) || target, target)
    if (google) await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "price", old_value: it.old_price ? Number(it.old_price).toFixed(2) : null, new_value: target.toFixed(2), reason: "One price for every variant, max 70% off" }, BY)
    return { id: it.id, ok: true, status: "applied", msg: `All variants → ${target}${extra}` }
  }

  const oldP = Number(it.old_price), newP = Number(it.new_price)
  if (!(oldP > 0) || !(newP > 0)) return { id: it.id, ok: false, status: "failed", msg: "Old and new price needed" }
  const pid = ids[0]
  if (google) {
    // Batches never go over the store's 15% target (owner, 10 Dec 2026), not even up to the 20% maximum
    const room = await feedRoom(it.store, pid, "price", "target")
    if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
  }
  const extra = await setPrice(it.store, pid, oldP, newP)
  {
    const multi = (it.all_steps?.length || 0) > 1 && it.target_price
    await internal(req, "/api/price-suggestions", "POST", {
      product_name: it.product, store: it.store, old_price: oldP, new_price: newP,
      change_pct: Math.round(((newP - oldP) / oldP) * 1000) / 10, rule: it.rule_id || "manual",
      ...(multi ? { target_price: it.target_price, all_steps: it.all_steps } : {}),
    })
  }
  if (google) await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "price", old_value: oldP.toFixed(2), new_value: newP.toFixed(2), reason: `Price Suggestions: ${it.rule || it.rule_id}` }, BY)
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
