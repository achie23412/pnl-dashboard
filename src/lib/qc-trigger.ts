// Quality check after 5 sales (coach Kevin, 9 Dec 2026): every product that reaches 5 orders gets a
// supplier quality check (TSA SA-OPS-02: fabric close-up, stitching, fabric video, size chart, on-model
// photo, supplier's own recommendation). Sales = Shopify orders (not cancelled) that contain the product,
// last 180 days. Follow-up lives in cs_product_flags with kind "qc"; a daily cron posts new ones to Slack.
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"

import { QC_SALES, QC_LOOKBACK_DAYS, type QcProduct } from "./qc-constants"
export { QC_SALES, QC_LOOKBACK_DAYS, QC_STATUSES, type QcProduct } from "./qc-constants"

// Add-ons that aren't physical products (no quality check)
const NOT_A_PRODUCT = /insurance|protection|shipping|warranty|gift ?card|\btip\b|priority|express|skip the line|free gift/i

type Line = { product_id: number | null; title: string; quantity: number }
type Order = { id: number; created_at: string; cancelled_at: string | null; line_items: Line[] }

async function storeSales(store: string, domain: string, token: string, since: string): Promise<QcProduct[]> {
  const m = new Map<string, { title: string; orders: string[]; units: number }>()
  let url: string | null = `https://${domain}/admin/api/2024-10/orders.json?status=any&created_at_min=${since}T00:00:00Z&limit=250&order=created_at+asc&fields=id,created_at,cancelled_at,line_items`
  for (let page = 0; url && page < 20; page++) {
    const res: Response = await fetch(url, { headers: { "X-Shopify-Access-Token": token }, signal: AbortSignal.timeout(15000) })
    if (!res.ok) throw new Error(`${store}: Shopify orders HTTP ${res.status}`)
    const orders = ((await res.json()).orders || []) as Order[]
    for (const o of orders) {
      if (o.cancelled_at) continue
      const seen = new Set<string>()
      for (const li of o.line_items || []) {
        if (NOT_A_PRODUCT.test(li.title || "")) continue
        const id = li.product_id ? String(li.product_id) : `title:${li.title}`
        const x = m.get(id) || { title: li.title, orders: [], units: 0 }
        x.units += li.quantity
        if (!seen.has(id)) { x.orders.push(o.created_at); seen.add(id) }
        m.set(id, x)
      }
    }
    url = res.headers.get("link")?.match(/<([^>]+)>;\s*rel="next"/)?.[1] || null
  }
  return Array.from(m.entries()).map(([id, x]) => {
    const dates = x.orders.sort()
    return { store, product_id: id, title: x.title, orders: dates.length, units: x.units, first_order: dates[0].slice(0, 10), fifth_order: dates[QC_SALES - 1]?.slice(0, 10) || null }
  })
}

// Every product with at least `min` sales, per active store
export async function qcProducts(min = 1): Promise<{ products: QcProduct[]; errors: string[] }> {
  const since = new Date(Date.now() - QC_LOOKBACK_DAYS * 86400000).toISOString().slice(0, 10)
  const errors: string[] = []
  const lists = await Promise.all(Object.entries(SHOPIFY_STORES).filter(([s]) => !STOPPED_STORES[s]).map(async ([store, cfg]) => {
    try {
      const token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) { errors.push(`${store}: no Shopify token`); return [] }
      return await storeSales(store, cfg.domain, token, since)
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
      return []
    }
  }))
  return { products: lists.flat().filter((p) => p.orders >= min).sort((a, b) => b.orders - a.orders), errors }
}

// The supplier's #quality-check channel (USADROP section in Slack). Only the Google stores ship via
// USAdrop; Lumé ships via ShipGoods, so its products stay on the page only.
const QC_CHANNEL = process.env.SLACK_QC_CHANNEL || "C0CQ4GXPDU7"
const SUPPLIER_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const MAX_POSTS = 8 // per run, so the supplier isn't flooded; the rest go out the next mornings

async function productUrl(store: string, productId: string): Promise<string | null> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg || productId.startsWith("title:")) return null
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) return null
  const res = await fetch(`https://${cfg.domain}/admin/api/2024-10/products/${productId}.json?fields=handle,status`, { headers: { "X-Shopify-Access-Token": token }, signal: AbortSignal.timeout(10000) })
  if (!res.ok) return null
  const h = (await res.json()).product?.handle
  return h ? `https://${cfg.domain}/products/${h}` : null // myshopify.com redirects to the store's own domain
}

// Cron: products that reached 5 sales get a "To check" row; Google-store products are posted one per
// message in the supplier's #quality-check channel, so the supplier answers in that product's thread.
export async function runQcTrigger(): Promise<Record<string, unknown>> {
  const db = getServiceClient()
  const { products, errors } = await qcProducts(QC_SALES)
  const { data: existing, error } = await db.from("cs_product_flags").select("store,product_title,status,data").eq("kind", "qc")
  if (error) return { error: error.message }
  const have = new Map((existing || []).map((r) => [`${r.store}|${r.product_title}`, r]))
  let added = 0
  for (const p of products) {
    if (have.has(`${p.store}|${p.title.slice(0, 300)}`)) continue
    const row = {
      kind: "qc", store: p.store, product_title: p.title.slice(0, 300), status: "open", note: null,
      data: { product_id: p.product_id, orders: p.orders, units: p.units, fifth_order: p.fifth_order, open_at: new Date().toISOString() },
      updated_at: new Date().toISOString(),
    }
    const ins = await db.from("cs_product_flags").upsert(row, { onConflict: "kind,store,product_title" })
    if (!ins.error) { added++; have.set(`${row.store}|${row.product_title}`, row as never) }
  }

  // Post the open ones that haven't gone to the supplier yet (most sales first)
  if (!process.env.SLACK_BOT_TOKEN) return { added, posted: 0, slack: "SLACK_BOT_TOKEN not set", errors }
  const toPost = Array.from(have.values())
    .filter((r) => r.status === "open" && SUPPLIER_STORES.includes(r.store) && !(r.data as Record<string, unknown>)?.slack_ts)
    .sort((a, b) => Number((b.data as Record<string, unknown>)?.orders || 0) - Number((a.data as Record<string, unknown>)?.orders || 0))
    .slice(0, MAX_POSTS)
  let posted = 0
  const slackErrors: string[] = []
  for (const r of toPost) {
    const d = (r.data || {}) as Record<string, unknown>
    try {
      const url = await productUrl(r.store, String(d.product_id || "")).catch(() => null)
      const text = `*Quality check: ${r.product_title}* (${r.store}, ${d.orders} sales)${url ? `\n${url}` : ""}\nPlease reply in this thread within 48 hours with everything from the pinned checklist (photos 1080×1080, real stock).`
      const ts = await postText(QC_CHANNEL, text, true)
      await db.from("cs_product_flags").update({ status: "requested", data: { ...d, slack_ts: ts, requested_at: new Date().toISOString() }, updated_at: new Date().toISOString() })
        .eq("kind", "qc").eq("store", r.store).eq("product_title", r.product_title)
      posted++
    } catch (e) {
      slackErrors.push(e instanceof Error ? e.message : String(e))
      break // e.g. not_in_channel: stop, try again tomorrow
    }
  }
  return { added, total_5_plus: products.length, posted, waiting: Array.from(have.values()).filter((r) => r.status === "open" && SUPPLIER_STORES.includes(r.store) && !(r.data as Record<string, unknown>)?.slack_ts).length - posted, slack_errors: slackErrors, errors }
}
