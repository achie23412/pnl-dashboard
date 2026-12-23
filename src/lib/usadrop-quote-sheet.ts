// USAdrop's quotation Google Sheet (17 Dec 2026). Becky-USAdrop: "pls add product links and country in the sheet, we
// will check everyday. We can provide quotes for up to 10 quotes per day"; owner: "they want only to quote there and not
// in our dashboard". Columns: Date | Product link | Country | price($) | note.
// - addToQuoteSheet: the products we need a quote for go in as rows (date, link, country). Needs the sheet shared with
//   the dashboard's service account (GOOGLE_MERCHANT_SA_JSON) as editor, and the Google Sheets API on in its project.
// - importSheetQuotes: every price USAdrop filled in becomes the quote on Ready for quotation (new listings) or the live
//   product's USAdrop price, and drafts/live products made before the quote get it as COGS (quoteCogsForListings).
//   Reading needs no login: the sheet is shared as "anyone with the link can view".
// Never a guess: a price cell with more than one number, or a link/country we can't match, is listed as a problem.
import { googleToken, serviceAccountEmail } from "@/lib/merchant-api"
import {
  loadQuotes, saveQuoteChanges, quoteBase, quoteKey, linkKey, LIVE_STORES, fetchLiveProducts, loadLiveAnswers, saveLiveAnswers, quoteCogsForListings, type LiveAnswer,
  QUOTE_COUNTRIES, shareCountryPrices, type QuoteCountry, type CountryPrices,
} from "@/lib/product-quotes"
import { loadUsadropPrices } from "@/lib/usadrop-prices"
import { countryColumns } from "@/lib/quote-countries"
import { quoteRowsToAdd } from "@/lib/quote-rows"
import { loadUrlChanges, urlNow } from "@/lib/product-urls"

export const QUOTE_SHEET_ID = (process.env.USADROP_QUOTE_SHEET_ID || "1MdbTjx5THCWmCJWjIsJ51ufnDGF1HGTcPLxaSdAiZL4").trim()
export const QUOTE_SHEET_URL = `https://docs.google.com/spreadsheets/d/${QUOTE_SHEET_ID}/edit?gid=0#gid=0`

export const STORE_COUNTRY: Record<string, string> = { "Walsh & Farley": "IE", "Carter & Collins": "UK", "Susan & Allen": "US", "Helen Downey": "AU" }
const COUNTRY_OF = STORE_COUNTRY as Record<string, QuoteCountry>
const COUNTRY_STORE: Record<string, string> = { IE: "Walsh & Farley", UK: "Carter & Collins", GB: "Carter & Collins", US: "Susan & Allen", AU: "Helen Downey" }
const NO_STOCK = /no stock|out of stock|not in stock|sold out|unavailable|can'?t (?:find|source|get)|cannot (?:find|source|get)|无货|缺货|没货|找不到/i

export type SheetRow = { row: number; date: string; link: string; country: string; price: string; note: string; prices?: Partial<Record<QuoteCountry, string>> }

// Optional price columns per country next to the sheet's own columns (owner, 17 Dec 2026: "make it so they can quote
// the price for US/UK/IRLAND/AUS"), found by their header (countryColumns)

// CSV with quoted cells that may hold commas, quotes and line breaks
function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], cell = "", q = false
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') q = false
      else cell += c
    } else if (c === '"') q = true
    else if (c === ",") { row.push(cell); cell = "" }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      row.push(cell); rows.push(row); row = []; cell = ""
    } else cell += c
  }
  if (cell || row.length) { row.push(cell); rows.push(row) }
  return rows
}

const normLink = (u: string) => u.trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")

export async function readQuoteSheet(): Promise<SheetRow[]> {
  const res = await fetch(`https://docs.google.com/spreadsheets/d/${QUOTE_SHEET_ID}/export?format=csv&gid=0`, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(`USAdrop's sheet: HTTP ${res.status} (is it shared as "anyone with the link can view"?)`)
  const text = await res.text()
  if (/^\s*<!doctype html|<html/i.test(text)) throw new Error(`USAdrop's sheet isn't readable by link: share it as "anyone with the link can view"`)
  const rows = parseCsv(text)
  const extra = countryColumns(rows[0] || [], [0, 1, 2, 3, 4])
  return rows.slice(1).map((r, i) => {
    const prices: Partial<Record<QuoteCountry, string>> = {}
    for (const c of QUOTE_COUNTRIES) { const v = extra[c] != null ? (r[extra[c]!] || "").trim() : ""; if (v) prices[c] = v }
    return {
      row: i + 2, date: (r[0] || "").trim(), link: (r[1] || "").trim(), country: (r[2] || "").trim().toUpperCase(),
      price: (r[3] || "").trim(), note: (r[4] || "").trim(), ...(Object.keys(prices).length ? { prices } : {}),
    }
  }).filter((r) => r.link)
}

// The one price in a cell ("12.5", "$12.50", "12,50"); more than one number = not read (never a guess)
function priceOf(cell: string): { usd: number | null; problem?: string } {
  const nums = Array.from(new Set((cell.match(/\d+(?:[.,]\d+)?/g) || []).map((n) => Number(n.replace(",", ".")))))
  if (!nums.length) return { usd: null }
  if (nums.length > 1) return { usd: null, problem: `more than one number in price($): "${cell}"` }
  const usd = Math.round(nums[0] * 100) / 100
  return usd > 0 && usd < 1000 ? { usd } : { usd: null, problem: `price($) "${cell}" isn't a price per item` }
}

const amsterdamDay = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" })

// A link to one of our own products from before the dashboard changed its URL → the link it has now
async function linkNow(): Promise<(link: string) => string> {
  const changes = await loadUrlChanges()
  return (link) => {
    const m = link.match(/^https?:\/\/(?:www\.)?([^/]+)\/(?:.*\/)?products\/([^/?#]+)/i)
    const store = m && Object.keys(LIVE_STORES).find((s) => LIVE_STORES[s] === m[1].toLowerCase())
    const h = store ? urlNow(changes, store, m[2]) : ""
    return store && h !== m[2].toLowerCase() ? `https://${LIVE_STORES[store]}/products/${h}` : link
  }
}

// Add rows for products that aren't in the sheet yet: one row per product, whatever the number of stores it's listed in
// (quote-rows.ts, 18 Dec 2026). Returns what was added, or why it couldn't.
export async function addToQuoteSheet(items: { link: string; country: string }[]): Promise<{ added: number; missing: { link: string; country: string }[]; error?: string }> {
  // A row with the URL one of our products had before is still that product's row (product-urls.ts)
  const [rows, now] = await Promise.all([readQuoteSheet(), linkNow()])
  const missing = quoteRowsToAdd(rows.map((r) => ({ ...r, link: now(r.link) })), items)
  if (!missing.length) return { added: 0, missing: [] }
  try {
    const token = await googleToken("https://www.googleapis.com/auth/spreadsheets")
    const day = amsterdamDay()
    const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${QUOTE_SHEET_ID}/values/${encodeURIComponent("A1:E1")}:append?valueInputOption=USER_ENTERED`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ values: missing.map((m) => [day, m.link, m.country]) }),
      cache: "no-store", signal: AbortSignal.timeout(20000),
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) {
      const msg = String(j?.error?.message || res.status)
      const who = serviceAccountEmail()
      const hint = /has not been used|is disabled|SERVICE_DISABLED/i.test(msg) ? "turn on the Google Sheets API for the dashboard's Google Cloud project"
        : /permission|PERMISSION_DENIED/i.test(msg) ? `share the sheet with ${who || "the dashboard's service account"} as editor` : ""
      return { added: 0, missing, error: `Couldn't add rows to USAdrop's sheet: ${msg}${hint ? ` (${hint})` : ""}` }
    }
    return { added: missing.length, missing: [] }
  } catch (e) {
    return { added: 0, missing, error: `Couldn't add rows to USAdrop's sheet: ${e instanceof Error ? e.message : String(e)}` }
  }
}

// Rows of deleted products leave the sheet (lib/deleted-quotes.ts; owner, 22 Dec 2026). isDeleted(store, link): that store
// doesn't want the product any more. waiting(link): the countries of the stores that still wait for its quote: the row then
// goes to the first of them instead of being removed. A row USAdrop wrote anything in is never touched. Read back after.
export type SheetClean = { removed: number; moved: number; answered: string[] } // answered: deleted, but USAdrop answered it (quote ids)
export async function cleanQuoteSheet(isDeleted: (store: string, link: string) => boolean, waiting: (link: string) => string[]): Promise<SheetClean> {
  // The open link shows if there is anything to do, without a Google login
  const plan = (rows: { link: string; country: string; rest: string[] }[]) => {
    const out = { remove: [] as number[], move: [] as { i: number; country: string }[], answered: [] as string[] }
    rows.forEach((r, i) => {
      const store = COUNTRY_STORE[r.country.toUpperCase()]
      if (!r.link || !store || !isDeleted(store, r.link)) return
      if (r.rest.some(Boolean)) { out.answered.push(quoteKey(store, r.link)); return }
      const otherRow = rows.some((x) => x !== r && normLink(x.link) === normLink(r.link))
      const to = otherRow ? undefined : waiting(r.link)[0]
      if (to) out.move.push({ i, country: to })
      else out.remove.push(i)
    })
    return out
  }
  const open = plan((await readQuoteSheet()).map((r) => ({ link: r.link, country: r.country, rest: [r.price, r.note, ...Object.values(r.prices || {})] })))
  if (!open.remove.length && !open.move.length) return { removed: 0, moved: 0, answered: open.answered }

  const api = async (path: string, body?: unknown) => {
    const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${QUOTE_SHEET_ID}${path}`, {
      headers: { Authorization: `Bearer ${await googleToken("https://www.googleapis.com/auth/spreadsheets")}`, "Content-Type": "application/json" },
      ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), cache: "no-store", signal: AbortSignal.timeout(20000),
    })
    const j = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(`USAdrop's sheet couldn't be changed: ${j?.error?.message || res.status}`)
    return j
  }
  const tab = ((await api("?fields=sheets.properties(sheetId,title)")).sheets || []).find((s: { properties: { sheetId: number } }) => s.properties.sheetId === 0)
  if (!tab) throw new Error("USAdrop's sheet couldn't be changed: its first tab is gone")
  const range = encodeURIComponent(`'${String(tab.properties.title).replace(/'/g, "''")}'!A2:Z`)
  const read = async () => (((await api(`/values/${range}`)).values || []) as unknown[][]).map((v) => {
    const c = Array.from({ length: 26 }, (_, i) => String(v[i] ?? "").trim())
    return { link: c[1], country: c[2], rest: c.slice(3) }
  })
  // Read again right before the change: the row numbers must be the ones of this moment
  const rows = await read()
  const p = plan(rows)
  if (p.remove.length || p.move.length) {
    await api(":batchUpdate", { requests: [
      ...p.move.map((m) => ({ updateCells: { start: { sheetId: 0, rowIndex: m.i + 1, columnIndex: 2 }, rows: [{ values: [{ userEnteredValue: { stringValue: m.country } }] }], fields: "userEnteredValue" } })),
      // From the bottom up, so the rows above keep their number
      ...p.remove.slice().reverse().map((i) => ({ deleteDimension: { range: { sheetId: 0, dimension: "ROWS", startIndex: i + 1, endIndex: i + 2 } } })),
    ] })
    const key = (r: { link: string; country: string }) => `${normLink(r.link)}|${r.country.toUpperCase()}`
    const after = new Set((await read()).map(key))
    const moved = new Map(p.move.map((m) => [m.i, m.country]))
    const cut = new Set(p.remove)
    const missing = rows.filter((r, i) => r.link && !cut.has(i) && !after.has(key({ link: r.link, country: moved.get(i) ?? r.country })))
    if (missing.length) throw new Error(`USAdrop's sheet, read back: ${missing.length} row${missing.length === 1 ? " that should stay is" : "s that should stay are"} gone (${missing.slice(0, 3).map((r) => r.link).join(", ")}). Restore in the sheet: File → Version history`)
    const still = p.remove.filter((i) => after.has(key(rows[i])) && !rows.some((r, x) => !cut.has(x) && key(r) === key(rows[i])))
    if (still.length) throw new Error(`USAdrop's sheet, read back: ${still.length} deleted product${still.length === 1 ? " is" : "s are"} still in it`)
  }
  return { removed: p.remove.length, moved: p.move.length, answered: p.answered }
}

export type SheetImport = { rows: number; quoted: string[]; no_stock: string[]; live: string[]; countries: string[]; cogs: number; cogs_error?: string; problems: string[]; unchanged: number; empty: number }

// USAdrop's answers in the sheet → quotes (the 2-hourly run and the owner's "Read USAdrop's sheet")
export async function importSheetQuotes(): Promise<SheetImport> {
  return applyQuoteAnswers(await readQuoteSheet(), "USAdrop (sheet)")
}

// One answer: a product link, the country (IE, UK, US, AU) and USAdrop's price/stock/note. From the sheet or from the
// Ready for Quotation Excel file USAdrop filled in and imported (Becky-USAdrop, 17 Dec 2026: "include an import function?
// … fill in the prices in the exported file and then import it directly back into the dashboard").
export type QuoteAnswer = { row: number; link: string; country: string; price: string; note: string; in_stock?: string; size_chart?: string; prices?: Partial<Record<QuoteCountry, string>> }
const NOT_IN_STOCK_CELL = /^(no|n|false|0|not in stock|out of stock|sold out)$/i

// The same rules for every source. A new listing waiting for a quote gets it; a quote that is already in keeps it (one
// fixed price per product, coach Kevin 17 Dec 2026) and a different price is listed as a problem. A live product (our
// own store link) gets USAdrop's answer, and its first USAdrop price stays (locked, owner 13 Dec 2026): a different price
// for a product that already has one is listed, not saved. dry = only say what would happen, nothing is saved.
export async function applyQuoteAnswers(sheet: QuoteAnswer[], by: string, dry = false): Promise<SheetImport> {
  const out: SheetImport = { rows: sheet.length, quoted: [], no_stock: [], live: [], countries: [], cogs: 0, problems: [], unchanged: 0, empty: 0 }
  // Becky (USAdrop, 17 Dec 2026): "if something has no stock, what should we fill in the sheet? just fill 'no'?" → a
  // plain "no" / "n" / "x" in the price cell counts as not in stock too (a price cell is never "no" otherwise)
  const isNoStock = (r: QuoteAnswer) => NO_STOCK.test(r.note) || NO_STOCK.test(r.price) || /^(no|n|x|none|nostock)$/i.test(r.price.replace(/[\s.]/g, "")) || NOT_IN_STOCK_CELL.test((r.in_stock || "").trim())
  const hasExtra = (r: QuoteAnswer) => Object.values(r.prices || {}).some((v) => (v || "").trim())
  const answered = sheet.filter((r) => r.price || isNoStock(r) || hasExtra(r))
  out.empty = sheet.length - answered.length
  if (!answered.length) return out
  const items = await loadQuotes()
  // What was read: the save writes only this import's own changes, so listings added while the sheet and the stores'
  // feeds were read stay on Ready for Quotation (audit, 20 Dec 2026)
  const base = quoteBase(items)
  const byKey = new Map(items.map((q) => [q.id, q]))
  const ourHost = new Map(Object.entries(LIVE_STORES).map(([s, d]) => [d, s]))
  const nowLink = await linkNow()
  const liveByStore = new Map<string, Map<string, { id: string; title: string }>>()
  const answers = new Map((await loadLiveAnswers()).map((a) => [`${a.store}|${a.id}`, a]))
  const prices = (await loadUsadropPrices()).map
  const now = new Date().toISOString()
  const seen = new Set<string>()
  const liveSave: LiveAnswer[] = []
  let changed = false
  // A price for one country into a product's prices: one fixed price per product and country (a price already in stays,
  // a different one is listed). Returns what was added, or null when nothing changed.
  // (a product's own quote counts as its country's price already in)
  const own = (x: { store: string; unit_usd?: number | null; prices?: CountryPrices }): CountryPrices => {
    const c = COUNTRY_OF[x.store]
    return { ...(x.prices || {}), ...(c && x.unit_usd && x.unit_usd > 0 && x.prices?.[c] == null ? { [c]: x.unit_usd } : {}) }
  }
  const addPrices = (have: CountryPrices | undefined, add: CountryPrices, what: string, where: string): CountryPrices | null => {
    const next: CountryPrices = { ...(have || {}) }
    let added = false
    for (const c of QUOTE_COUNTRIES) {
      const v = add[c]
      if (v == null) continue
      const old = next[c]
      if (old != null) { if (Math.abs(old - v) >= 0.005) out.problems.push(`${where}: ${what} already has $${old} to ${c}; the new answer says $${v} (the first price stays)`); continue }
      next[c] = v; added = true
      out.countries.push(`${what}: ${c} $${v}`)
    }
    return added ? next : null
  }
  for (let r of answered) {
    const where = `row ${r.row}`
    const country = (r.country === "GB" ? "UK" : r.country) as QuoteCountry
    const store = COUNTRY_STORE[r.country]
    if (!store) { out.problems.push(`${where}: country "${r.country}" isn't one of our stores (IE, UK, US, AU)`); continue }
    // Prices to the other countries (optional columns): read each cell like the price cell
    const extra: CountryPrices = {}
    let bad = false
    for (const c of QUOTE_COUNTRIES) {
      const cell = (r.prices?.[c] || "").trim()
      if (!cell) continue
      const x = priceOf(cell)
      if (x.problem) { out.problems.push(`${where}: price to ${c} "${cell}" isn't one price per item`); bad = true } else if (x.usd != null) extra[c] = x.usd
    }
    if (bad) continue
    if (!r.price.trim() && extra[country] != null) r = { ...r, price: String(extra[country]) } // the ship-to country's price only in its country column
    const noStock = isNoStock(r)
    const p = noStock ? { usd: priceOf(r.price).usd } : priceOf(r.price)
    if (p.problem) { out.problems.push(`${where}: ${p.problem}`); continue }
    if (!noStock && p.usd != null && extra[country] != null && Math.abs(extra[country]! - p.usd) >= 0.005) {
      out.problems.push(`${where}: two different prices to ${country} ($${p.usd} and $${extra[country]}); fill in one`); continue
    }
    if (!noStock && p.usd != null) extra[country] = p.usd
    if (!noStock && p.usd == null) {
      // No price for the ship-to country: only the other countries' prices, for a product that is on Ready for Quotation
      const q0 = Object.keys(extra).length ? byKey.get(quoteKey(store, r.link)) || items.find((x) => linkKey(x.source_url) === linkKey(r.link)) : null
      if (!q0) { out.empty++; continue } // not answered yet
      if (seen.has(`${q0.id}|countries`)) continue
      seen.add(`${q0.id}|countries`)
      const next = addPrices(own(q0), extra, `${q0.store} · ${q0.title}`, where)
      if (next) { q0.prices = next; changed = true }
      if (!next) out.unchanged++
      continue
    }
    let host = ""
    try { host = new URL(r.link).hostname.replace(/^www\./, "").toLowerCase() } catch { out.problems.push(`${where}: "${r.link}" isn't a link`); continue }
    const note = r.note.slice(0, 500)
    const chart = (r.size_chart || "").trim().slice(0, 500)
    const ownStore = ourHost.get(host)
    if (ownStore) {
      // One of our live products
      if (!liveByStore.has(ownStore)) {
        const { products } = await fetchLiveProducts(ownStore)
        liveByStore.set(ownStore, new Map(products.map((x) => [normLink(x.url), { id: x.id, title: x.title }])))
      }
      const lp = liveByStore.get(ownStore)!.get(normLink(nowLink(r.link)))
      if (!lp) { out.problems.push(`${where}: not a live product of ${ownStore} any more`); continue }
      const k = `${ownStore}|${lp.id}`
      if (seen.has(k)) { out.problems.push(`${where}: ${lp.title} is in the file twice (the first row counts)`); continue }
      seen.add(k)
      const had = answers.get(k)
      const has = prices.get(k)
      const morePrices = noStock ? null : addPrices({ ...(has != null && COUNTRY_OF[ownStore] ? { [COUNTRY_OF[ownStore]]: has } : {}), ...(had ? own({ ...had, store: ownStore }) : {}) }, extra, `${ownStore} · ${lp.title}`, where)
      if (had && had.in_stock === !noStock && (noStock || had.unit_usd === p.usd) && (had.note || "") === note && (!chart || had.size_chart === chart) && !morePrices) { out.unchanged++; continue }
      if (!noStock && has != null) {
        if (Math.abs(has - p.usd!) >= 0.005) {
          out.problems.push(`${where}: ${lp.title} (${ownStore}) already has a USAdrop price of $${has}; the new answer says $${p.usd} (the first price stays)`)
          continue
        }
        if (!morePrices) { out.unchanged++; continue }
        if (had) { liveSave.push({ ...had, prices: morePrices }); continue } // only the other countries' prices are new
      }
      liveSave.push({ ...(had || {}), store: ownStore, id: lp.id, title: lp.title, unit_usd: p.usd, in_stock: !noStock, note, ...(chart ? { size_chart: chart } : {}), ...(morePrices ? { prices: morePrices } : {}), quoted_at: now, quoted_by: by })
      out.live.push(`${ownStore} · ${lp.title}${noStock ? " (not in stock)" : ` $${p.usd}`}`)
      continue
    }
    const q = byKey.get(quoteKey(store, r.link))
    if (!q) {
      // The same product listed for another store: this row's country price goes on it (and on a listing for that
      // country later, which then gets it as its quote at once)
      const other = noStock ? null : items.find((x) => linkKey(x.source_url) === linkKey(r.link))
      if (!other) { out.problems.push(`${where}: ${r.link} (${r.country}) isn't on Ready for Quotation`); continue }
      const next = addPrices(own(other), extra, `${other.store} · ${other.title}`, where)
      if (next) { other.prices = next; changed = true }
      if (!next) out.unchanged++
      continue
    }
    if (seen.has(q.id)) { out.problems.push(`${where}: ${q.title} is in the file twice (the first row counts)`); continue }
    seen.add(q.id)
    if (q.status !== "waiting") {
      const same = noStock ? q.status === "no_stock" : q.status === "quoted" && q.unit_usd === p.usd
      if (!same) { out.problems.push(`${where}: ${q.title} already has ${q.status === "no_stock" ? "not in stock" : `$${q.unit_usd}`}; the new answer says ${noStock ? "not in stock" : `$${p.usd}`} (kept the first answer)`); continue }
      const next = noStock ? null : addPrices(own(q), extra, `${q.store} · ${q.title}`, where)
      if (next) { q.prices = next; changed = true }
      if (!next) out.unchanged++
      continue
    }
    {
      // (dry: these are a fresh copy of the list that is never saved)
      q.status = noStock ? "no_stock" : "quoted"
      q.in_stock = !noStock
      q.unit_usd = p.usd
      q.supplier_note = note
      if (chart) q.size_chart = chart
      q.quoted_at = now
      q.quoted_by = by
      changed = true
    }
    if (!noStock) {
      const more = Object.fromEntries(Object.entries(extra).filter(([c]) => c !== country)) as CountryPrices
      const next = Object.keys(more).length ? addPrices(q.prices, more, `${q.store} · ${q.title}`, where) : null
      if (next) q.prices = { ...next, [country]: p.usd! }
    }
    ;(noStock ? out.no_stock : out.quoted).push(`${q.store} · ${q.title}${noStock ? "" : ` $${p.usd}`}`)
  }
  // A listing for another store waiting for a quote gets the price USAdrop gave for its country
  const shared = shareCountryPrices(items)
  if (shared.length) { changed = true; out.quoted.push(...shared) }
  if (changed && !dry) await saveQuoteChanges(base, items)
  if (!dry) await saveLiveAnswers(liveSave)
  // The answers are saved by now; a cost that couldn't be saved is reported, not hidden (audit, 22 Dec 2026)
  if (!dry && (changed || out.live.length)) out.cogs = await quoteCogsForListings(changed ? items : undefined)
    .catch((e) => { out.cogs_error = e instanceof Error ? e.message : String(e); return 0 })
  return out
}

// Read-only check that the service account can open the sheet (shared with it, Sheets API on). Nothing is written.
export async function checkSheetAccess(): Promise<{ ok: boolean; account: string | null; error?: string }> {
  const account = serviceAccountEmail()
  try {
    const token = await googleToken("https://www.googleapis.com/auth/spreadsheets")
    const res = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${QUOTE_SHEET_ID}/values/${encodeURIComponent("A1:E1")}`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store", signal: AbortSignal.timeout(15000) })
    if (res.ok) return { ok: true, account }
    const j = await res.json().catch(() => ({}))
    return { ok: false, account, error: String(j?.error?.message || res.status) }
  } catch (e) {
    return { ok: false, account, error: e instanceof Error ? e.message : String(e) }
  }
}
