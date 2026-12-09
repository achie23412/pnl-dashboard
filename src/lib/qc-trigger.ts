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

// Cron: products that just reached 5 sales get a "To check" row and one Slack message per run
export async function runQcTrigger(): Promise<Record<string, unknown>> {
  const db = getServiceClient()
  const { products, errors } = await qcProducts(QC_SALES)
  const { data: existing, error } = await db.from("cs_product_flags").select("store,product_title").eq("kind", "qc")
  if (error) return { error: error.message }
  const have = new Set((existing || []).map((r) => `${r.store}|${r.product_title}`))
  const fresh = products.filter((p) => !have.has(`${p.store}|${p.title}`))
  const firstRun = (existing || []).length === 0
  for (const p of fresh) {
    await db.from("cs_product_flags").upsert({
      kind: "qc", store: p.store, product_title: p.title.slice(0, 300), status: "open", note: null,
      data: { product_id: p.product_id, orders: p.orders, units: p.units, fifth_order: p.fifth_order, open_at: new Date().toISOString() },
      updated_at: new Date().toISOString(),
    }, { onConflict: "kind,store,product_title" })
  }
  const channel = process.env.SLACK_QC_CHANNEL
  let slack = "not sent: SLACK_QC_CHANNEL not set in Vercel"
  if (fresh.length && channel && process.env.SLACK_BOT_TOKEN) {
    const base = process.env.NEXT_PUBLIC_SITE_URL || "https://pnl-dashboard-rouge-six.vercel.app"
    const lines = fresh.slice(0, 25).map((p) => `• *${p.title}* (${p.store}): ${p.orders} sales`)
    const more = fresh.length > 25 ? `\n…and ${fresh.length - 25} more` : ""
    const head = firstRun
      ? `🔍 *Quality checks:* ${fresh.length} products already have ${QC_SALES}+ sales and no quality check yet.`
      : `🔍 *Quality check needed:* ${fresh.length} product${fresh.length > 1 ? "s" : ""} reached ${QC_SALES} sales.`
    const ask = "Ask the supplier for: fabric close-up, stitching photo, fabric video, size chart, on-model photo and their own recommendation (all 1080×1080)."
    await postText(channel, `${head}\n${lines.join("\n")}${more}\n${ask}\n<${base}/quality-checks|Open Quality Checks>`)
    slack = "sent"
  } else if (!fresh.length) slack = "nothing new"
  return { new: fresh.length, total_5_plus: products.length, slack, errors }
}
