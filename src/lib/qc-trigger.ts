// Quality check after 5 sales (coach Kevin, 9 Dec 2026): every product that reaches 5 orders gets a
// supplier quality check (TSA SA-OPS-02: fabric close-up, stitching, fabric video, size chart, on-model
// photo, supplier's own recommendation). Sales = Shopify orders (not cancelled) that contain the product,
// last 180 days. Follow-up lives in cs_product_flags with kind "qc"; a daily cron posts new ones to Slack.
import { productKeys } from "./slack-words"
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { getShopifyToken } from "./shopify-sessions"
import { getServiceClient } from "./supabase"
import { storeName } from "./slack-format"
import { openCase, patchCase, getCase, getCaseById, syncToSlack, promiseStands, withProductId, SUPPLIER_NAME, type Case, type Supplier as CaseSupplier } from "./slack-cases"

import { loadUsadropSwitch, hasSwitched } from "./usadrop-switch"
import { fetchUsadropQuotes, usadropQuoteForHandle } from "./usadrop-cogs"
import { STORE_CURRENCY } from "./currency"
import { usdRates } from "./product-quotes"
import { QC_SALES, QC_LOOKBACK_DAYS, QC_CHECKLIST, QC_CHECKLIST_GLASSES, qcFromCase, type QcProduct, type QcData } from "./qc-constants"
export { QC_SALES, QC_LOOKBACK_DAYS, QC_STATUSES, type QcProduct } from "./qc-constants"

// Add-ons that aren't physical products (no quality check)
export const NOT_A_PRODUCT = /insurance|protection|shipping|warranty|gift ?card|\btip\b|priority|express|skip the line|free gift|breakage|care plan|lumé care|lume care/i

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
    const weekAgo = new Date(Date.now() - 7 * 86400000).toISOString()
    return { store, product_id: id, title: x.title, orders: dates.length, orders7: dates.filter((d) => d >= weekAgo).length, units: x.units, first_order: dates[0].slice(0, 10), fifth_order: dates[QC_SALES - 1]?.slice(0, 10) || null }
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

const GOOGLE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"] // posted first

// The product's public link and main photo, for the Slack message
export async function productInfo(store: string, productId: string): Promise<{ url: string | null; image: string | null }> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg || productId.startsWith("title:")) return { url: null, image: null }
  const token = await getShopifyToken(cfg.domain, cfg.envKey)
  if (!token) return { url: null, image: null }
  const res = await fetch(`https://${cfg.domain}/admin/api/2024-10/products/${productId}.json?fields=handle,image`, { headers: { "X-Shopify-Access-Token": token }, signal: AbortSignal.timeout(10000) })
  if (!res.ok) return { url: null, image: null }
  const p = (await res.json()).product
  return { url: p?.handle ? `https://${cfg.domain}/products/${p.handle}` : null, image: p?.image?.src || null } // myshopify.com redirects to the store's own domain
}

// W5 (slack-workflows.md, improvement 2): a quality check only for products that are taking off: 5 sales within 7 days
// (TSA SA-OPS-02: check before scaling). At most 3 new checks per supplier per day. One case per product in
// #quality-check (slack-cases.ts): the message is edited as photos and answers come in, never re-posted.
const QC_PER_DAY = 3
// Clothes (USAdrop, Google stores) or glasses (ShipGoods, Lumé)
const checklistLine = (sup: CaseSupplier) => (sup === "shipgoods"
  ? ["What we need from you:", ...QC_CHECKLIST_GLASSES.map((x, i) => `${i + 1}. ${x}`),
    "", "Send the photos, the video and the measurements here, then answer:", "Fit: normal / small / wide", "Material: metal frame, UV400 lenses, not polarised", "Matches our image: yes / no", "Better price: 4.90 / no", "Returns: none / the reason"]
  : ["What we need from you:", ...QC_CHECKLIST.map((x, i) => `${i + 1}. ${x}`),
    "", "Send the photos, the video and the size chart here, then answer:", "True to size: yes / no", "Material: 70% wool, 30% polyester", "Matches our image: yes / no", "Better price: 16.90 / no", "Returns: none / the reason"]
).join("\n")

type FlagRow = { store: string; product_title: string; status: string; data: QcData | null }
const now = () => new Date().toISOString()

// Products with 5 sales in the last 7 days get a "Needs QC" row (no Slack post yet)
async function addNewRows(): Promise<{ added: number; total: number; errors: string[] }> {
  const db = getServiceClient()
  const { products, errors } = await qcProducts(QC_SALES)
  const { data: existing, error } = await db.from("cs_product_flags").select("store,product_title,data").eq("kind", "qc")
  if (error) throw new Error(error.message)
  // Same product = same Shopify product id or the same title apart from case/punctuation ("Semi" and "Semi.", 17 Dec 2026)
  const have = new Set(((existing || []) as { store: string; product_title: string; data: { product_id?: string } | null }[]).flatMap((r) => productKeys(r.store, r.product_title, r.data?.product_id)))
  let added = 0
  for (const p of products.filter((x) => (x.orders7 || 0) >= QC_SALES)) {
    const title = p.title.slice(0, 300)
    const keys = productKeys(p.store, title, p.product_id)
    if (keys.some((k) => have.has(k))) continue
    const data: QcData = { product_id: p.product_id, orders: p.orders, units: p.units, fifth_order: p.fifth_order, open_at: now(), orders7: p.orders7 } as QcData
    const ins = await db.from("cs_product_flags").upsert({ kind: "qc", store: p.store, product_title: title, status: "open", note: null, data, updated_at: now() }, { onConflict: "kind,store,product_title" })
    if (ins.error) throw new Error(`Couldn't save quality check rows: ${ins.error.message}${/check constraint/.test(ins.error.message) ? " (run supabase/qc-kind.sql in Supabase)" : ""}`)
    added++; for (const k of keys) have.add(k)
  }
  return { added, total: products.length, errors }
}

// Open the "Needs QC" rows as cases: Google stores first, most sales first, max 3 new per supplier per day and never more than 3 waiting
export async function postOpenToSlack(max = QC_PER_DAY): Promise<{ posted: number; waiting: number; slack_errors: string[] }> {
  const db = getServiceClient()
  const { data, error } = await db.from("cs_product_flags").select("store,product_title,status,data").eq("kind", "qc").eq("status", "open")
  if (error) throw new Error(error.message)
  // A product that already has a check (posted, or done) is never posted twice, even when it has two rows
  const { data: all } = await db.from("cs_product_flags").select("store,product_title,status,data").eq("kind", "qc")
  const checked = new Set(((all || []) as FlagRow[]).filter((r) => r.status !== "open" || (r.data as { case_id?: number } | null)?.case_id)
    .flatMap((r) => productKeys(r.store, r.product_title, (r.data as { product_id?: string } | null)?.product_id)))
  const seen = new Set<string>()
  const open = ((data || []) as FlagRow[]).filter((r) => !(r.data as { case_id?: number } | null)?.case_id && SHOPIFY_STORES[r.store] && !STOPPED_STORES[r.store])
    .filter((r) => {
      const keys = productKeys(r.store, r.product_title, (r.data as { product_id?: string } | null)?.product_id)
      if (keys.some((k) => checked.has(k) || seen.has(k))) return false
      for (const k of keys) seen.add(k)
      return true
    })
    .sort((a, b) => Number(GOOGLE_STORES.includes(b.store)) - Number(GOOGLE_STORES.includes(a.store)) || Number(b.data?.orders || 0) - Number(a.data?.orders || 0))
  const sw = await loadUsadropSwitch()
  const since = new Date(Date.now() - 86400000).toISOString()
  const { data: today } = await db.from("slack_cases").select("supplier").eq("kind", "qc").gte("opened_at", since)
  const used: Record<CaseSupplier, number> = { usadrop: 0, shipgoods: 0 }
  for (const r of (today || []) as { supplier: CaseSupplier }[]) used[r.supplier]++
  // Never more than 3 checks waiting at one supplier (owner, 24 Dec 2026: "don't spam"; 53 were sent in 12 days, 10
  // answered). The next one goes out when one is answered, or closed after 72 hours without an answer.
  const { data: waits, error: waitError } = await db.from("slack_cases").select("supplier").eq("kind", "qc").eq("status", "waiting_supplier").is("closed_at", null)
  if (waitError) throw new Error(`the open checks couldn't be read: ${waitError.message}`)
  for (const s of ["usadrop", "shipgoods"] as CaseSupplier[]) used[s] = Math.max(used[s], ((waits || []) as { supplier: CaseSupplier }[]).filter((r) => r.supplier === s).length)
  let posted = 0
  const slackErrors: string[] = []
  for (const r of open) {
    const sup: CaseSupplier = hasSwitched(sw, r.store) ? "usadrop" : "shipgoods"
    if (used[sup] >= max) continue
    try {
      await postRow(r, sup)
      used[sup]++
      posted++
    } catch (e) {
      slackErrors.push(e instanceof Error ? e.message : String(e))
      break
    }
  }
  return { posted, waiting: open.length - posted, slack_errors: slackErrors }
}

// "Your price" (USAdrop's quote, the only COGS source for the Google stores) and "Sells for" (Shopify), plus the cost share
// at today's ECB rate. Missing data = the line is left out, never guessed.
async function priceLines(store: string, url: string | null, sup: CaseSupplier): Promise<{ k: string; v: string }[]> {
  const out: { k: string; v: string }[] = []
  const handle = url?.split("/products/")[1]?.split(/[?#]/)[0]
  if (!handle) return out
  let unit: number | null = null
  if (sup === "usadrop") {
    const quotes = await fetchUsadropQuotes().catch(() => null)
    unit = quotes ? usadropQuoteForHandle(quotes, store, handle) : null
    out.push({ k: "Quotation", v: unit != null ? `$${unit.toFixed(2)}` : "missing" })
  }
  const cfg = SHOPIFY_STORES[store]
  const res = cfg ? await fetch(`https://${cfg.domain}/products/${handle}.js`, { signal: AbortSignal.timeout(8000) }).catch(() => null) : null
  const p = res?.ok ? ((await res.json().catch(() => null)) as { price?: number } | null) : null
  if (p?.price) {
    const cur = STORE_CURRENCY[store] || "USD"
    const sale = p.price / 100
    out.push({ k: "Price", v: `${cur === "GBP" ? "£" : cur === "EUR" ? "€" : "$"}${sale.toFixed(2)}` })
    if (unit != null) {
      const rates = await usdRates().catch(() => null)
      const rate = cur === "USD" ? 1 : rates ? (rates as unknown as Record<string, number>)[cur] : null
      if (rate) out.push({ k: "Cost of goods", v: `${Math.round(((unit * rate) / sale) * 100)}%` })
    }
  }
  return out
}

// One product → its quality-check case (Slack follows from the case engine), row marked "requested"
async function postRow(r: FlagRow, sup: CaseSupplier, click = false): Promise<Case> {
  const db = getServiceClient()
  const d = r.data || {}
  const info = await productInfo(r.store, String(d.product_id || "")).catch(() => ({ url: null, image: null }))
  const S = SUPPLIER_NAME[sup]
  const o7 = (d as { orders7?: number }).orders7
  const res = await openCase({
    kind: "qc", key: `${r.store}|${r.product_title}`, supplier: sup, store: r.store, product: r.product_title,
    title: `${r.product_title.slice(0, 150)} (${storeName(r.store)}) — Best seller`,
    fields: withProductId([
      { k: "Sold", v: o7 ? `${o7} times in the last 7 days` : `${d.orders || 5} times` }, ...(info.url ? [{ k: "Link", v: info.url }] : []),
      ...(await priceLines(r.store, info.url, sup)),
      { k: "Photos", v: "0" }, { k: "Video", v: "0" }, { k: sup === "shipgoods" ? "Fit" : "True to size", v: "-" }, { k: "Material", v: "-" }, { k: "Matches our image", v: "-" }, { k: "Better price", v: "-" }, { k: "Returns", v: "-" },
      { k: "Action required", v: `${S}, send what's in the thread and answer the 5 lines` },
    ], d.product_id != null ? String(d.product_id) : null),
    firstLines: [checklistLine(sup)],
  })
  await syncToSlack(res.case, click).catch(() => null) // by itself in the supplier's working day, the owner's own Send at once
  const c = (await getCase("qc", `${r.store}|${r.product_title}`)) || res.case
  const next = { ...d, case_id: c.id, slack_channel: c.channel || undefined, slack_ts: c.ts || undefined, requested_at: now(), replies: 0 } as QcData
  const up = await db.from("cs_product_flags").update({ status: "requested", data: next, updated_at: now() }).eq("kind", "qc").eq("store", r.store).eq("product_title", r.product_title)
  if (up.error) throw new Error(`Saved the case, but couldn't save the status: ${up.error.message}`)
  return c
}

// "Send" on one row of the Quality Checks page: save the row if the cron hasn't yet, then open its case now
export async function sendOneToSlack(p: { store: string; product_title: string; product_id?: string; orders?: number; units?: number; fifth_order?: string | null }): Promise<{ ts: string }> {
  if (!SHOPIFY_STORES[p.store]) throw new Error(`Unknown store: ${p.store}`)
  const db = getServiceClient()
  const title = p.product_title.slice(0, 300)
  const { data: prev, error } = await db.from("cs_product_flags").select("store,product_title,status,data").eq("kind", "qc").eq("store", p.store).eq("product_title", title).maybeSingle()
  if (error) throw new Error(error.message)
  if ((prev?.data as { case_id?: number } | null)?.case_id) throw new Error("Already sent")
  const data: QcData = { ...((prev?.data as QcData) || {}), product_id: p.product_id, orders: p.orders, units: p.units, fifth_order: p.fifth_order ?? null, open_at: (prev?.data as QcData | null)?.open_at || now() }
  if (!prev) {
    const ins = await db.from("cs_product_flags").insert({ kind: "qc", store: p.store, product_title: title, status: "open", note: null, data, updated_at: now() })
    if (ins.error) throw new Error(`Couldn't save the quality check: ${ins.error.message}${/check constraint/.test(ins.error.message) ? " (run supabase/qc-kind.sql in Supabase)" : ""}`)
  }
  const sw = await loadUsadropSwitch()
  const c = await postRow({ store: p.store, product_title: title, status: "open", data }, hasSwitched(sw, p.store) ? "usadrop" : "shipgoods", true)
  return { ts: c.ts || "" }
}

// Case → Quality Checks page: the case's answers and status onto the row. No answer 72 h after the post = "Unverified,
// do not scale" (TSA SA-OPS-02). Reading Slack and reminders are done by the case engine.
const NO_ANSWER = "No answer in 72 h: do not scale"
export async function syncQcSlack(): Promise<{ checked: number; done: number; problems: number; unverified: number }> {
  const db = getServiceClient()
  const { data } = await db.from("cs_product_flags").select("store,product_title,status,data").eq("kind", "qc").in("status", ["requested", "problem"])
  let checked = 0, done = 0, problems = 0, unverified = 0
  for (const r of (data || []) as FlagRow[]) {
    const id = (r.data as { case_id?: number } | null)?.case_id
    if (!id) continue
    let c = await getCaseById(id)
    if (!c) continue
    checked++
    // Closed as "no answer" while they had promised the photos: open again, asked once about their promise, then closed for good
    if (c.status === "unverified" && !c.data.chased && Date.now() - Date.parse(c.closed_at || "") < 14 * 86400000 && promiseStands(c)) c = await patchCase(c, { status: "waiting_supplier", note: null, overdue: false, log: "they promised it: asked about it once before it closes" })
    if (c.overdue && c.status === "waiting_supplier") { c = await patchCase(c, { status: "unverified", note: "no answer in 72 h" }); unverified++ }
    const m = qcFromCase(c, r.status, SUPPLIER_NAME[c.supplier])
    const next = { ...(r.data || {}), ...m.data, slack_channel: c.channel || undefined, slack_ts: c.ts || undefined, synced_at: now(), ...(c.status === "unverified" ? { note: NO_ANSWER } : (r.data as { note?: string } | null)?.note === NO_ANSWER ? { note: undefined } : {}) } as QcData
    if (m.status === "ok") done++
    if (m.status === "problem") problems++
    const same = (k: keyof QcData) => JSON.stringify(next[k] ?? null) === JSON.stringify(r.data?.[k] ?? null)
    if (m.status === r.status && same("slack_ts") && (Object.keys(m.data) as (keyof QcData)[]).every(same)) continue
    await db.from("cs_product_flags").update({ status: m.status, data: next, updated_at: now() }).eq("kind", "qc").eq("store", r.store).eq("product_title", r.product_title)
  }
  return { checked, done, problems, unverified }
}

// Cron (7 a day): new 5-in-7-days rows, open the next cases (max 3 per supplier per day, max 3 waiting), then copy case answers to the page
export async function runQcTrigger(): Promise<Record<string, unknown>> {
  const added = await addNewRows()
  const slack = await postOpenToSlack()
  const sync = await syncQcSlack()
  return { added: added.added, total_5_plus: added.total, ...slack, sync, errors: added.errors }
}
