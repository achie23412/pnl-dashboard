// The Shopify product ID (the number) on every product message in the supplier Slack (Cici, ShipGoods, 17 Dec 2026:
// "Regarding the price, can the robot extract the product ID for me … an Arabic numeral product ID number"; owner:
// "go fix"). New messages get it when they're opened (price-slack.ts, qc-trigger.ts, case-costs.ts); messages that are
// already open get it here, then the quick case run edits the message (one edit, no new message, nothing while paused).
import { SHOPIFY_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { getServiceClient } from "./supabase"
import { openCases, patchCase, setCaseData, withProductId, isProductId } from "./slack-cases"

const KINDS = ["price", "qc", "cost", "sizing", "bad_item"] as const

async function shopifyGet(store: string, path: string): Promise<{ products?: { id: number; title?: string }[] } | null> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) return null
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) return null
  const res = await fetch(`https://${cfg.domain}/admin/api/2024-10/${path}`, { headers: { "X-Shopify-Access-Token": token }, signal: AbortSignal.timeout(10000) })
  return res.ok ? res.json() : null
}

// From the product link in the message (…/products/<handle>)
async function idByLink(store: string, link: string): Promise<string | null> {
  const handle = link.split("/products/")[1]?.split(/[?#/]/)[0]
  if (!handle) return null
  const j = await shopifyGet(store, `products.json?handle=${encodeURIComponent(handle)}&fields=id`)
  const ps = j?.products || []
  return ps.length === 1 ? String(ps[0].id) : null
}

// From the exact product title (messages without a link); only one exact match counts, never a guess
async function idByTitle(store: string, title: string): Promise<string | null> {
  const j = await shopifyGet(store, `products.json?title=${encodeURIComponent(title)}&fields=id,title&limit=5`)
  const ps = (j?.products || []).filter((p) => (p.title || "").trim().toLowerCase() === title.trim().toLowerCase())
  return ps.length === 1 ? String(ps[0].id) : null
}

// dry: only say what it would add (owner check), nothing is saved
// A case whose ID wasn't found is tried again after a day, not every 15 minutes (audit, 20 Dec 2026: the same Shopify
// lookups with 10 s timeouts ran for every product message without an ID on every run)
const RETRY_MS = 86400000
export async function addProductIds(dry = false): Promise<{ added: number; not_found: string[]; found?: string[] }> {
  const open = (await openCases([...KINDS])).filter((c) => c.store && !c.fields.some((f) => f.k === "Product ID") &&
    (dry || !c.data.product_id_tried_at || Date.now() - Date.parse(String(c.data.product_id_tried_at)) > RETRY_MS))
  if (!open.length) return { added: 0, not_found: [] }
  const { data } = await getServiceClient().from("cs_product_flags").select("kind,store,product_title,data").in("kind", ["price", "qc"])
  const fromFlag = new Map(((data || []) as { kind: string; store: string; product_title: string; data: { product_id?: string | number } | null }[])
    .map((r) => [`${r.kind}|${r.store}|${r.product_title}`, r.data?.product_id != null ? String(r.data.product_id) : null]))
  let added = 0
  const notFound: string[] = []
  const found: string[] = []
  for (const c of open) {
    try {
      let id: string | null = c.data.product_id != null ? String(c.data.product_id) : fromFlag.get(`${c.kind}|${c.key}`) || null
      if (!isProductId(id)) {
        const link = c.fields.find((f) => f.k === "Product" || f.k === "Link")?.v || ""
        id = /\/products\//.test(link) ? await idByLink(c.store!, link) : null
      }
      if (!isProductId(id) && c.product) id = await idByTitle(c.store!, c.product)
      if (!isProductId(id)) { notFound.push(c.title.slice(0, 80)); if (!dry) await setCaseData(c.id, { product_id_tried_at: new Date().toISOString() }); continue }
      if (dry) { found.push(`${c.title.slice(0, 60)}: ${id}`); added++; continue }
      await patchCase(c, { fields: withProductId(c.fields, id), data: { product_id: id } })
      added++
    } catch (e) {
      notFound.push(`${c.title.slice(0, 60)}: ${e instanceof Error ? e.message : String(e)}`)
      if (!dry) await setCaseData(c.id, { product_id_tried_at: new Date().toISOString() }).catch(() => null)
    }
  }
  return { added, not_found: notFound, ...(dry ? { found } : {}) }
}
