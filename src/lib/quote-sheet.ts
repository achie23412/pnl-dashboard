// Quoted COGS per product. Sources, first match wins:
//  1. the ShipGoods quotation sheet (SG_QUOTE_SHEET_ID), matched by product link: the standard
//  2. the per-store launch sheets (column "COG $ (USD)")
//  3. the "Quotation Sheet" tab of the launch-sheet file
// Used as the COGS of the Google stores and to compare with what ShipGoods charged.
import { COGS_SHEET_ID, STORE_SHEET_TAB, SG_QUOTE_SHEET_ID, SG_QUOTE_SHEET_GID, SHOPIFY_ACCOUNT_MAP } from "@/lib/constants"
import { loadUrlChanges, urlNow, type UrlChange } from "@/lib/product-urls"

export interface Quote {
  store: string
  product_name: string
  handle: string | null // from the product link
  cog_usd: number
  source?: "shipgoods_sheet" | "launch_sheet" | "quotation_tab"
  date?: string | null // ShipGoods sheet: the row's date (DD-MM-YYYY), shown on credit lines
}

// Product-link host -> store, for the ShipGoods quotation sheet
const QUOTE_HOST_STORE: Record<string, string> = {
  ...SHOPIFY_ACCOUNT_MAP,
  "walshandfarley.com": "Walsh & Farley",
  "carterandcollins.com": "Carter & Collins",
  "susanandallen.com": "Susan & Allen",
  "helendowney.com": "Helen Downey",
  "maeveandshelby.com": "Helen Downey",
}

function parseCsvRow(row: string): string[] {
  const out: string[] = []
  let cur = ""
  let q = false
  for (let i = 0; i < row.length; i++) {
    const ch = row[i]
    if (ch === '"') {
      if (q && row[i + 1] === '"') {
        cur += '"'
        i++
      } else q = !q
    } else if (ch === "," && !q) {
      out.push(cur)
      cur = ""
    } else cur += ch
  }
  out.push(cur)
  return out
}

// "$12,80" / "$1.234,50" -> 12.8 / 1234.5 (sheet uses comma decimals)
export function parseMoney(v: string): number {
  const s = v.replace(/[^0-9.,-]/g, "")
  if (!s) return 0
  const normalized = s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s
  return parseFloat(normalized) || 0
}

export function normalizeTitle(t: string): string {
  return t
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[–—-]/g, " ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
}

function handleFrom(link: string): string | null {
  const m = link.match(/\/products\/([^/?#]+)/)
  return m ? m[1].toLowerCase() : null
}

async function fetchLaunchQuotes(store: string): Promise<Quote[]> {
  const tab = STORE_SHEET_TAB[store]
  if (!tab) return []
  const url = `https://docs.google.com/spreadsheets/d/${COGS_SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tab)}&range=A1:O800`
  const res = await fetch(url, { next: { revalidate: 900 }, signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`Quote sheet (${tab}): HTTP ${res.status}`)
  const rows = (await res.text()).split("\n").filter((r) => r.trim())
  const out: Quote[] = []
  for (let i = 1; i < rows.length; i++) {
    const c = parseCsvRow(rows[i])
    const name = (c[1] || "").trim()
    const cog = parseMoney(c[9] || "")
    if (!name || cog <= 0) continue
    out.push({ store, product_name: name, handle: handleFrom(c[6] || ""), cog_usd: cog, source: "launch_sheet" })
  }
  return out
}

// "Quotation Sheet" tab: the supplier fills in COG $ per market (J UK, K US, L Poland,
// M Australia, N Europe). Read straight from there so nobody has to retype it onto the
// launch sheet. Ireland and Blinky use the Europe column.
const QUOTATION_TAB = "Quotation Sheet"
const QUOTATION_COL: Record<string, number> = {
  "Carter & Collins": 9,
  "Susan & Allen": 10,
  "Walsh & Farley": 13,
  "Helen Downey": 12, // M = Australia
  Blinky: 13,
}

async function fetchQuotationQuotes(store: string): Promise<Quote[]> {
  const col = QUOTATION_COL[store]
  if (col == null) return []
  const url = `https://docs.google.com/spreadsheets/d/${COGS_SHEET_ID}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(QUOTATION_TAB)}&range=A1:O3000`
  const res = await fetch(url, { next: { revalidate: 900 }, signal: AbortSignal.timeout(8000) })
  if (!res.ok) throw new Error(`Quotation sheet: HTTP ${res.status}`)
  const out: Quote[] = []
  for (const row of (await res.text()).split("\n")) {
    const c = parseCsvRow(row)
    if (!/^\d+$/.test((c[0] || "").trim())) continue // product rows start with a product number
    const name = (c[1] || "").trim()
    const cog = parseMoney(c[col] || "")
    if (!name || cog <= 0) continue
    out.push({ store, product_name: name, handle: null, cog_usd: cog, source: "quotation_tab" })
  }
  return out
}

// The sheets keep the link a product had when it was quoted. Its URL changed since (product-urls.ts) = the same quote is
// also found under the URL it has now, or its costs would fall back to what was billed (23 Dec 2026)
export function withNewUrls(quotes: Quote[], changes: UrlChange[]): Quote[] {
  if (!changes.length) return quotes
  const has = new Set(quotes.map((q) => `${q.store}|${q.handle}`))
  return [...quotes, ...quotes.flatMap((q) => {
    const now = q.handle ? urlNow(changes, q.store, q.handle) : null
    return now && now !== q.handle && !has.has(`${q.store}|${now}`) ? [{ ...q, handle: now }] : []
  })]
}

// ShipGoods quotation sheet: B = product link, I = Price ($). Read once for all stores.
let sgSheet: { at: number; rows: Promise<Quote[]> } | null = null
export function fetchShipgoodsSheet(): Promise<Quote[]> {
  if (sgSheet && Date.now() - sgSheet.at < 10 * 60_000) return sgSheet.rows
  const rows = (async () => {
    const url = `https://docs.google.com/spreadsheets/d/${SG_QUOTE_SHEET_ID}/gviz/tq?tqx=out:csv&gid=${SG_QUOTE_SHEET_GID}&range=A5:L5000`
    const [res, changes] = await Promise.all([fetch(url, { cache: "no-store", signal: AbortSignal.timeout(8000) }), loadUrlChanges()])
    if (!res.ok) throw new Error(`ShipGoods quotation sheet: HTTP ${res.status}`)
    const out: Quote[] = []
    for (const row of (await res.text()).split("\n")) {
      const c = parseCsvRow(row)
      const link = (c[1] || "").trim()
      const handle = handleFrom(link)
      const host = (link.match(/^https?:\/\/(?:www\.)?([^/]+)/i)?.[1] || "").toLowerCase()
      const store = QUOTE_HOST_STORE[host]
      const cog = parseMoney(c[8] || "")
      if (!handle || !store || cog <= 0) continue
      const date = (c[0] || "").trim()
      out.push({ store, product_name: handle.replace(/-/g, " "), handle, cog_usd: cog, source: "shipgoods_sheet", date: /^\d{1,2}-\d{1,2}-\d{4}$/.test(date) ? date : null })
    }
    return withNewUrls(out, changes)
  })()
  const entry = { at: Date.now(), rows }
  sgSheet = entry
  rows.catch(() => { if (sgSheet === entry) sgSheet = null })
  return rows
}

// Quotes for a store: the ShipGoods quotation sheet first (by product link), then the launch
// sheet's COG $, then the launch file's Quotation Sheet tab, for products not quoted earlier.
export async function fetchQuotes(store: string): Promise<Quote[]> {
  const [sg, launch, quotation] = await Promise.all([
    fetchShipgoodsSheet().then((r) => r.filter((q) => q.store === store)),
    fetchLaunchQuotes(store).then(async (r) => withNewUrls(r, await loadUrlChanges())).catch(() => [] as Quote[]),
    fetchQuotationQuotes(store).catch(() => [] as Quote[]),
  ])
  const handles = new Set(sg.map((q) => q.handle))
  const out = [...sg, ...launch.filter((q) => !q.handle || !handles.has(q.handle))]
  const seen = new Set(out.map((q) => normalizeTitle(q.product_name)))
  return [...out, ...quotation.filter((q) => !seen.has(normalizeTitle(q.product_name)))]
}

// Find the quote for an invoice line by product title (exact, then prefix).
export function findQuote(quotes: Quote[], title: string): Quote | null {
  const t = normalizeTitle(title)
  if (!t) return null
  let best: Quote | null = null
  for (const q of quotes) {
    const n = normalizeTitle(q.product_name)
    if (n === t) return q
    if (!best && n.length > 12 && (n.startsWith(t) || t.startsWith(n))) best = q
  }
  return best
}

// Charged above quote counts when it's more than $0.50 (owner, 15 Dec 2026: the 3% part dropped).
export const OVER_QUOTE_ABS = 0.5
export function isOverQuote(charged: number, quoted: number): boolean {
  return charged - quoted > OVER_QUOTE_ABS
}
// Same tolerance the other way: billed clearly below the quote (quote or bill is wrong).
export function isUnderQuote(charged: number, quoted: number): boolean {
  return quoted - charged > OVER_QUOTE_ABS
}
