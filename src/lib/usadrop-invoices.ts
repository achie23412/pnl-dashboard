// USAdrop invoices (server only). Owner (12 Dec 2026): upload USAdrop's invoice export (.xlsx or .csv) and each billed
// order's real amount becomes its COGS, replacing the estimate (per-product USAdrop price × qty, or the store average).
// Table usadrop_invoice_orders (supabase/usadrop-invoices.sql), one row per store + order, amounts in USD.
//
// The invoice (columns Order Number | Order Date | Payment Date | Product Name | Quantity | Product Price | Recipient |
// Shipping Address | Tracking Number | VAT | Order Cost | Order Amount($) | Order Amount(€) | Discount):
//  - one row per product; the order's total (Order Amount) and VAT are repeated on each row → taken once per order
//  - amounts in USD or EUR, whichever "Order Amount" column is filled. EUR is converted to USD at the ECB rate of
//    the payment date (the invoice's euros are USAdrop's dollar prices converted, ~1.083 in Dec 2026).
//  - the store comes from the order number (each store's USAdrop switch order) and, when two stores fit, the
//    shipping country (UK → Carter & Collins, Ireland → Walsh & Farley, US → Susan & Allen, Australia → Helen Downey).
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { readXlsx, excelDate } from "@/lib/xlsx-lite"
import { parseCsvRow } from "@/lib/launch-sheet-cogs"
import { loadUsadropSwitch, isUsadropOrder } from "@/lib/usadrop-switch"
import { fetchEurRates, toEur } from "@/lib/currency"
import { STORE_MARKET } from "@/lib/constants"
import { creditSaved, groupInvoiceRows } from "@/lib/supplier-guards"

export type InvoiceOrder = {
  store: string; order_key: string; order_name: string; order_date: string | null; paid_date: string | null
  billed_usd: number; billed_eur: number | null; currency: "USD" | "EUR"; vat: number | null; products: string; file: string
  lines?: InvoiceLine[] // per product: unit price in USD (VAT incl., converted like the order total)
}
export type InvoiceLine = { title: string; qty: number; unit_usd: number }
// Money USAdrop took off on an invoice: the Discount column of an order, or a row with a negative amount.
// This is how a credit we asked for (#usadrop-supplier-payments) shows up; the credit check reads it back.
export type InvoiceCredit = { order: string; store: string | null; usd: number; kind: "discount" | "negative" }
export type InvoiceProblem = { order: string; reason: string }

const r2 = (n: number) => Math.round(n * 100) / 100
const num = (v: string | undefined) => {
  const n = Number(String(v ?? "").replace(/[^\d.,-]/g, "").replace(",", "."))
  return Number.isFinite(n) ? n : 0
}
const digits = (s: string) => String(s || "").replace(/\D/g, "")

// Order matters: Australia before UK ("New South Wales"), UK before Ireland ("Northern Ireland")
const COUNTRY_MARKET: [RegExp, string][] = [
  [/australia/i, "AU"],
  [/united states|\busa\b/i, "US"],
  [/united kingdom|england|scotland|wales|northern ireland|\buk\b|great britain/i, "UK"],
  [/ireland|éire/i, "IE"],
]
const marketOf = (address: string) => (COUNTRY_MARKET.find(([re]) => re.test(address)) || [])[1] || null

// USAdrop's "Product Price" on a line with quantity 2+ is the LINE TOTAL, not the price per item (invoice-3, order
// #1153: €21.44 + €48.61 for 2 pairs = €70.05 = the order cost). Decided per order from the real totals: items add up to
// the order total as price x qty → per unit; as plain prices → line totals (÷ qty); neither → no item prices (unknown).
export function unitLines(lines: InvoiceLine[], orderTotal: number): InvoiceLine[] {
  if (!lines.length) return lines
  if (!lines.some((l) => l.qty > 1)) return lines
  const asUnit = lines.reduce((s, l) => s + l.unit_usd * l.qty, 0)
  const asLine = lines.reduce((s, l) => s + l.unit_usd, 0)
  const near = (a: number) => Math.abs(a - orderTotal) <= Math.max(0.03, orderTotal * 0.002)
  if (near(asUnit)) return lines
  if (near(asLine)) return lines.map((l) => ({ ...l, unit_usd: l.unit_usd / l.qty }))
  return []
}

function rowsOf(file: Buffer, name: string): string[][] {
  if (/\.csv$/i.test(name)) return file.toString("utf8").split(/\r?\n/).filter((l) => l.trim()).map(parseCsvRow)
  return readXlsx(file)
}

export async function parseInvoice(file: Buffer, fileName: string): Promise<{ orders: InvoiceOrder[]; problems: InvoiceProblem[]; credits: InvoiceCredit[] }> {
  const rows = rowsOf(file, fileName)
  const head = (rows[0] || []).map((h) => h.trim().toLowerCase())
  const col = (re: RegExp) => head.findIndex((h) => re.test(h))
  const c = {
    order: col(/^order (number|no)/), date: col(/^order date/), paid: col(/^payment date/), product: col(/^product name/),
    qty: col(/^quantity/), price: col(/^product price/), address: col(/shipping address/), vat: col(/^vat/),
    usd: col(/order amount.*\$/), eur: col(/order amount.*€/), disc: col(/^discount/),
  }
  if (c.order < 0 || (c.usd < 0 && c.eur < 0)) throw new Error("This doesn't look like a USAdrop invoice (needs the columns Order Number and Order Amount($) or Order Amount(€))")

  // Group the product rows per order
  type G = { name: string; date: string | null; paid: string | null; address: string; usd: number; eur: number; vat: number; disc: number; products: string[]; priceSum: number; raw: { title: string; qty: number; unit: number }[] }
  // Per order number AND ship-to country: two stores can have the same number on one invoice, and the second store's bill
  // disappeared (audit, 22 Dec 2026)
  const body = rows.slice(1)
  const groups = groupInvoiceRows(body.map((r) => ({ order: digits(r[c.order] || ""), address: r[c.address] || "", market: marketOf(r[c.address] || "") }))).map(({ order: key, rows: list }): [string, G] => {
    const first = body[list[0]], name = (first[c.order] || "").trim()
    const g: G = { name: name.startsWith("#") ? name : `#${key}`, date: excelDate(first[c.date]), paid: excelDate(first[c.paid]), address: list.map((i) => body[i][c.address] || "").find((a) => a.trim()) || "", usd: 0, eur: 0, vat: 0, disc: 0, products: [], priceSum: 0, raw: [] }
    for (const r of list.map((i) => body[i])) {
      // Order-level values repeat on each product row: keep the first filled one
      if (!g.usd && c.usd >= 0) g.usd = num(r[c.usd])
      if (!g.eur && c.eur >= 0) g.eur = num(r[c.eur])
      if (!g.vat && c.vat >= 0) g.vat = num(r[c.vat])
      if (!g.disc && c.disc >= 0) g.disc = num(r[c.disc])
      if (c.product >= 0 && r[c.product]) g.products.push(`${r[c.product]}${c.qty >= 0 && num(r[c.qty]) > 1 ? ` ×${num(r[c.qty])}` : ""}`)
      if (c.price >= 0) g.priceSum += num(r[c.price]) * (c.qty >= 0 ? num(r[c.qty]) || 1 : 1)
      if (c.product >= 0 && c.price >= 0 && r[c.product] && num(r[c.price]) > 0) g.raw.push({ title: String(r[c.product]).trim(), qty: (c.qty >= 0 ? num(r[c.qty]) : 1) || 1, unit: num(r[c.price]) })
    }
    return [key, g]
  })

  const sw = await loadUsadropSwitch()
  const days = groups.map(([, g]) => g.paid || g.date).filter(Boolean).sort() as string[]
  const rates = days.length ? await fetchEurRates(days[0], days[days.length - 1]) : null
  const orders: InvoiceOrder[] = []
  const problems: InvoiceProblem[] = []
  const credits: InvoiceCredit[] = []
  for (const [key, g] of groups) {
    // Which store: the order number must be a USAdrop order of that store; the shipping country decides a tie
    const day = g.date || g.paid || new Date().toISOString().slice(0, 10)
    const fits = Object.keys(sw).filter((s) => isUsadropOrder(sw, s, day, g.name))
    const market = marketOf(g.address)
    const byCountry = fits.filter((s) => STORE_MARKET[s] === market)
    const store = byCountry.length === 1 ? byCountry[0] : fits.length === 1 && !market ? fits[0] : null
    // A credit row (negative amount): only USD, or EUR at the ECB rate of its day; never guessed
    if (g.usd < 0 || (!g.usd && g.eur < 0)) {
      const u = g.usd < 0 ? -g.usd : rates && !rates.fallback ? -g.eur / toEur(1, "USD", g.paid || day, rates) : null
      if (u != null) credits.push({ order: g.name, store, usd: r2(u), kind: "negative" })
      else problems.push({ order: g.name, reason: "credit row in EUR, but the ECB rate couldn't be loaded; try again" })
      continue
    }
    if (!store) {
      problems.push({ order: g.name, reason: fits.length ? `can't tell the store (${fits.join(" or ")}; shipping country ${market || "unknown"})` : "not a USAdrop order of any store (before every store's switch order)" })
      continue
    }
    // Same store and number twice (two addresses without a known country): say so, only one can be saved
    if (orders.some((o) => o.store === store && o.order_key === key)) { problems.push({ order: g.name, reason: `twice on this invoice for ${store}; only the first is saved` }); continue }
    // Amount: USD column first; EUR converted at the ECB rate of the paid day; last resort the product prices
    let currency: "USD" | "EUR" = "USD", usd = g.usd, eur: number | null = null
    if (!(usd > 0)) {
      const e = g.eur > 0 ? g.eur : g.priceSum
      if (e > 0 && c.eur >= 0 && rates && !rates.fallback) {
        currency = "EUR"; eur = r2(e)
        usd = r2(e / toEur(1, "USD", g.paid || day, rates)) // toEur(1 USD) = EUR per USD → USD = EUR ÷ that
      } else if (c.eur >= 0 && e > 0) {
        problems.push({ order: g.name, reason: "the ECB rate couldn't be loaded to convert EUR to USD; try again" })
        continue
      } else usd = g.priceSum
    }
    if (!(usd > 0)) { problems.push({ order: g.name, reason: "no amount on the invoice" }); continue }
    // Item prices are in the invoice's currency: convert with the same factor as the order total
    const f = currency === "EUR" && eur ? usd / eur : 1
    const lines = unitLines(g.raw.map((l) => ({ title: l.title, qty: l.qty, unit_usd: l.unit * f })), usd).map((l) => ({ ...l, unit_usd: r2(l.unit_usd) }))
    if (Math.abs(g.disc) > 0.005) credits.push({ order: g.name, store, usd: r2(Math.abs(g.disc) * f), kind: "discount" })
    orders.push({ store, order_key: key, order_name: g.name, order_date: g.date, paid_date: g.paid, billed_usd: r2(usd), billed_eur: eur, currency, vat: g.vat || null, products: g.products.join(" | ").slice(0, 2000), file: fileName.slice(0, 200), lines })
  }
  return { orders, problems, credits }
}

// Credits seen on uploaded invoices, kept in sync_status (one list, no new table). Same file + order is kept once.
const CREDITS_KEY = "usadrop-invoice-credits"
export type SavedCredit = InvoiceCredit & { file: string; at: string }
export async function readInvoiceCredits(): Promise<SavedCredit[]> {
  // A failed read is an error, never an empty list: saving after one dropped every earlier credit (audit, 22 Dec 2026)
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", CREDITS_KEY).maybeSingle()
  if (error) throw new Error(`Invoice credits couldn't be read: ${error.message}`)
  return ((data?.result as { credits?: SavedCredit[] } | null)?.credits || []) as SavedCredit[]
}
export async function saveInvoiceCredits(file: string, credits: InvoiceCredit[]): Promise<void> {
  const prev = await readInvoiceCredits()
  const at = new Date().toISOString()
  const add = credits.filter((c) => !creditSaved(prev, file, c)).map((c) => ({ ...c, file: file.slice(0, 200), at }))
  if (!add.length) return
  const { error } = await getServiceClient().from("sync_status").upsert({ key: CREDITS_KEY, ran_at: at, ok: true, result: { credits: [...prev, ...add] } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
}

// Storage: table usadrop_invoice_orders when it exists; until then (supabase/usadrop-invoices.sql not run yet)
// the orders are kept as one JSON list in sync_status (key "usadrop-invoice-orders"), so uploads work right away.
const KV_KEY = "usadrop-invoice-orders"
const missingTable = (msg: string) => /relation|does not exist|schema cache/i.test(msg)
export type SavedInvoiceOrder = InvoiceOrder & { uploaded_at: string }

export async function readInvoiceOrders(): Promise<{ orders: SavedInvoiceOrder[]; store: "table" | "kv" }> {
  const db = getServiceClient()
  // Every row, 1,000 per page in primary-key order (audit, 20 Dec 2026): a plain select stopped at 1,000 rows, so billed
  // orders lost their invoice COGS and a re-uploaded invoice could save an order a second time
  const t = await selectAll<SavedInvoiceOrder>(db, "usadrop_invoice_orders", "*", (q) => q.order("store").order("order_key"))
    .then((data) => ({ data, error: null as { message: string } | null }), (e) => ({ data: null, error: { message: e instanceof Error ? e.message : String(e) } }))
  const fix = (o: SavedInvoiceOrder): SavedInvoiceOrder => ({ ...o, lines: o.lines ? unitLines(o.lines, Number(o.billed_usd)).map((l) => ({ ...l, unit_usd: r2(l.unit_usd) })) : o.lines })
  if (t.error && !missingTable(t.error.message)) throw new Error(t.error.message)
  const kv = await db.from("sync_status").select("result").eq("key", KV_KEY).maybeSingle()
  if (kv.error) throw new Error(kv.error.message)
  const kvOrders = ((kv.data?.result as { orders?: SavedInvoiceOrder[] } | null)?.orders || []).map(fix)
  if (t.error) return { orders: kvOrders, store: "kv" }
  // Table exists: the orders saved in sync_status before it was created still count (first invoice wins, so a table
  // row for the same order is the later copy and the saved one stays). Without this, running the SQL file would have
  // dropped every invoice uploaded so far from COGS (dashboard check, 16 Dec 2026).
  const tableOrders = ((t.data || []) as SavedInvoiceOrder[]).map((o) => fix({ ...o, billed_usd: Number(o.billed_usd), billed_eur: o.billed_eur != null ? Number(o.billed_eur) : null }))
  const seen = new Set(kvOrders.map((o) => `${o.store}|${o.order_key}`))
  return { orders: [...kvOrders, ...tableOrders.filter((o) => !seen.has(`${o.store}|${o.order_key}`))], store: "table" }
}

// First invoice wins (owner, 12 Dec 2026: "never take duplicate orders, only note the first one"): an order already
// saved from an earlier invoice is skipped, its first amount stays. Returned so the upload can show what was skipped.
export type DuplicateOrder = { store: string; order_name: string; billed_usd: number; first_usd: number; first_file: string; first_uploaded: string }
export async function splitNewOrders(orders: InvoiceOrder[]): Promise<{ fresh: InvoiceOrder[]; duplicates: DuplicateOrder[] }> {
  const { orders: prev } = await readInvoiceOrders()
  const seen = new Map(prev.map((o) => [`${o.store}|${o.order_key}`, o]))
  const fresh: InvoiceOrder[] = []
  const duplicates: DuplicateOrder[] = []
  for (const o of orders) {
    const first = seen.get(`${o.store}|${o.order_key}`)
    if (first) duplicates.push({ store: o.store, order_name: o.order_name, billed_usd: o.billed_usd, first_usd: Number(first.billed_usd), first_file: first.file, first_uploaded: first.uploaded_at })
    else fresh.push(o)
  }
  return { fresh, duplicates }
}

export async function saveInvoiceOrders(orders: InvoiceOrder[]): Promise<void> {
  if (!orders.length) return
  const now = new Date().toISOString()
  const rows = orders.map((o) => ({ ...o, uploaded_at: now }))
  const db = getServiceClient()
  // ignoreDuplicates: an order already in the table keeps its first amount (never overwritten)
  let { error } = await db.from("usadrop_invoice_orders").upsert(rows, { onConflict: "store,order_key", ignoreDuplicates: true })
  if (error && /lines/.test(error.message) && !missingTable(error.message)) {
    ({ error } = await db.from("usadrop_invoice_orders").upsert(rows.map(({ lines: _l, ...r }) => r), { onConflict: "store,order_key", ignoreDuplicates: true }))
  }
  if (error && !missingTable(error.message)) throw new Error(error.message)
  if (error) {
    // No table yet: merge into the JSON list (same order again = the first amount stays)
    const { orders: prev } = await readInvoiceOrders()
    const m = new Map(prev.map((o) => [`${o.store}|${o.order_key}`, o]))
    for (const r of rows) if (!m.has(`${r.store}|${r.order_key}`)) m.set(`${r.store}|${r.order_key}`, r)
    const up = await db.from("sync_status").upsert({ key: KV_KEY, ran_at: now, ok: true, result: { orders: Array.from(m.values()) } }, { onConflict: "key" })
    if (up.error) throw new Error(up.error.message)
  }
  clearInvoiceCache()
}

// store|order digits → billed USD (cached 1 minute). Throws when the invoices can't be read: an empty list cached for a
// minute made every billed order fall back to its quote, with no error (audit, 20 Dec 2026)
let cache: { at: number; map: Map<string, number>; sig: string } | null = null
export const clearInvoiceCache = () => { cache = null }
export async function loadInvoiceBilled(): Promise<{ map: Map<string, number>; sig: string }> {
  if (cache && Date.now() - cache.at < 60 * 1000) return cache
  const map = new Map<string, number>()
  let last = ""
  const { orders } = await readInvoiceOrders()
  for (const r of orders) {
    map.set(`${r.store}|${r.order_key}`, Number(r.billed_usd))
    if (r.uploaded_at > last) last = r.uploaded_at
  }
  cache = { at: Date.now(), map, sig: `${map.size}:${last}` }
  return cache
}
export const invoiceKey = (store: string, orderName: string) => `${store}|${digits(orderName)}`
