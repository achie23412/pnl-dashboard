"use client"
// Ready for quotation (Supply Chain). Coach Kevin (Slack, 12 Dec 2026): "volgende batches beste wel quoten… extra tab
// in dashboard met ready for quotation… extra channel in slack met een automatic alert… Selling price en compare at
// price aanpassen en heb: 1) goeie cogs 2) weet je of het product op voorraad is". Products for the next listing
// batches go here first; USAdrop (supplier login) fills in the price per item and stock; the quote sets the sale price
// (30% COGS) and compare-at, a listing can be a Shopify draft before that (competitor's price) and may go live before the
// quote too (owner, 17 Dec 2026); Check all quotes on Product Launch then sets the quote price.
import { LineIcon } from "@/components/icons"
import { storeLabel } from "@/lib/constants"
import { More, FoldLine } from "@/components/Section"
import { useCallback, useEffect, useMemo, useState } from "react"
import { useLiveReload, isUserEditing } from "@/lib/live"
import { reloadHeavy } from "@/lib/supplier-guards"
import { SlidingTabs, PickLine } from "@/components/motion"
import { PageShell } from "@/components/PageShell"
import { ResearchFlow } from "@/components/ResearchFlow"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { HeroCard } from "@/components/HeroCard"
import { downloadXlsx, type XlsxCell, type XlsxColumn } from "@/lib/xlsx-write"
import { readSheetFile, type SheetRows } from "@/lib/xlsx-read"
import { judgePrice, fixPlace, type OurPriceNow, type PriceAdvice } from "@/lib/price-now"
import type { QuoteProduct } from "@/lib/our-prices"
import { toQuote, type ToQuote } from "@/lib/to-quote"
import { typedPrice } from "@/lib/tidy-number"
import { QUOTE_COUNTRIES, COUNTRY_NAME, countryColumns, type QuoteCountry } from "@/lib/quote-countries"

type Pricing = { currency: string; cogs: number; sale: number; compare_at: number | null; off_pct: number | null; cogs_pct: number; rate_date: string }
type Item = {
  id: string; store: string; source_url: string; title: string; image: string | null; variants: string[]
  src_price?: number | null; src_compare_at?: number | null; added_at: string
  status: "waiting" | "quoted" | "no_stock"; unit_usd: number | null; in_stock: boolean | null; supplier_note: string
  size_chart?: string; photos?: string[]; chart_images?: string[]; prices?: Partial<Record<QuoteCountry, number>>
  quoted_at: string | null; quoted_by?: string; alerted_at?: string; listing_job_id?: number | null; pricing?: Pricing | null
}
const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const SYM: Record<string, string> = { EUR: "€", GBP: "£", USD: "$", AUD: "A$" }
const money = (n: number, c: string) => `${SYM[c] || ""}${n.toFixed(2)}`
const input = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
const STATUS = { waiting: { label: "Waiting for quote", tone: "amber" as const }, quoted: { label: "Quoted · in stock", tone: "green" as const }, no_stock: { label: "Not in stock", tone: "red" as const } }

// Owner, 14 Dec 2026: the ShipGoods quotation sheet's columns too: size chart (link + images) and product photos
type Extra = { size_chart?: string; photos?: string[]; chart_images?: string[] }
const imgUrl = (path: string) => `/api/quotations/image?path=${encodeURIComponent(path)}`
// Drop zone like the sheet's "Image of product" / "Size chart" cells: drag images in, or click to pick (owner, 14 Dec 2026)
function ImageDrop({ label, kind, paths, onChange, onError }: { label: string; kind: "product" | "size_chart"; paths: string[]; onChange: (p: string[]) => void; onError: (m: string) => void }) {
  const [busy, setBusy] = useState(false)
  const [over, setOver] = useState(false)
  const upload = async (files: FileList | File[]) => {
    const list = Array.from(files).filter((f) => f.type.startsWith("image/") || /\.(heic|jpe?g|png|webp|gif)$/i.test(f.name)).slice(0, 6 - paths.length)
    if (!list.length) return
    setBusy(true)
    const added: string[] = []
    for (const f of list) {
      const fd = new FormData(); fd.append("file", f); fd.append("kind", kind)
      const j = await fetch("/api/quotations/image", { method: "POST", body: fd }).then((r) => r.json()).catch((e) => ({ error: String(e) }))
      if (j.error) { onError(`${f.name}: ${j.error}`); continue }
      added.push(j.path)
    }
    setBusy(false)
    if (added.length) onChange([...paths, ...added])
  }
  return (
    <div className="flex items-center gap-1.5">
      {paths.map((p) => (
        <span key={p} className="relative">
          <a href={imgUrl(p)} target="_blank" rel="noreferrer"><img src={imgUrl(p)} alt="" className="w-10 h-10 rounded-md object-cover" /></a>
          <button type="button" onClick={() => onChange(paths.filter((x) => x !== p))} title="Remove" className="absolute -top-1.5 -right-1.5 w-4 h-4 rounded-full text-[10px] leading-none" style={{ background: "#333", color: "#fff" }}>×</button>
        </span>
      ))}
      {paths.length < 6 && (
        <label onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)} onDrop={(e) => { e.preventDefault(); setOver(false); upload(e.dataTransfer.files) }}
          className="h-10 px-2 rounded-md text-[11px] flex items-center cursor-pointer text-center leading-tight"
          style={{ border: `1px dashed ${over ? "#64b5ff" : "rgba(255,255,255,0.2)"}`, color: "var(--text-muted)", background: over ? "rgba(100,181,255,0.08)" : "transparent" }}
          title={`Drop ${label.toLowerCase()} images here, or click to pick (JPG, PNG, WEBP, HEIC, max 4 MB)`}>
          {busy ? "Uploading…" : `+ ${label}`}
          <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { if (e.target.files) upload(e.target.files); e.target.value = "" }} />
        </label>
      )}
    </div>
  )
}
// The inputs start from the saved quote. Each use passes a key made of the saved quote, so after a save, an Excel import
// or a reload with a new quote the cell starts again from the new values (Becky-USAdrop, 17 Dec 2026: "I upload one,
// but no price": the import had saved $20.90 but the box still showed the empty value it had before).
// Prices per country (owner, 17 Dec 2026: "make it so they can quote the price for US/UK/IRLAND/AUS"): the first box is
// the ship-to country's price (the quote), the other three are optional and kept for listing it in another store.
function QuoteCell({ title, unit0, stock0, note0, extra0 = {}, open, payload, onSaved, country, prices0 = {} }: { title: string; unit0: number | null; stock0: boolean | null; note0: string; extra0?: Extra; open: boolean; payload: Record<string, unknown>; onSaved: (msg: string, err?: boolean, warn?: boolean) => void; country?: string; prices0?: Partial<Record<QuoteCountry, number>> }) {
  const others = QUOTE_COUNTRIES.filter((c) => c !== country)
  const px0 = Object.fromEntries(others.map((c) => [c, prices0[c] != null ? String(prices0[c]) : ""])) as Record<string, string>
  const [px, setPx] = useState<Record<string, string>>(px0)
  const [unit, setUnit] = useState(unit0 != null ? String(unit0) : "")
  const [stock, setStock] = useState(stock0 !== false)
  const [note, setNote] = useState(note0 || "")
  const [chart, setChart] = useState(extra0.size_chart || "")
  const [photos, setPhotos] = useState<string[]>(extra0.photos || [])
  const [charts, setCharts] = useState<string[]>(extra0.chart_images || [])
  const [busy, setBusy] = useState(false)
  const [more, setMore] = useState(false)
  const filled = [note, chart, photos.length, charts.length, ...others.map((c) => px[c])].filter(Boolean).length
  const same = (a: string[], b?: string[]) => a.join("|") === (b || []).join("|")
  const changed = unit !== (unit0 != null ? String(unit0) : "") || stock !== (stock0 !== false) || note !== (note0 || "") || chart !== (extra0.size_chart || "") || !same(photos, extra0.photos) || !same(charts, extra0.chart_images) || others.some((c) => px[c] !== px0[c]) || open
  const save = async () => {
    setBusy(true)
    try {
      const r = await fetch("/api/quotations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, unit_usd: unit, in_stock: stock, note, size_chart: chart, photos, chart_images: charts, prices: px }) })
      const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      if (j.cogs_error) onSaved(`${title}: quote saved, cost not updated (${j.cogs_error}). "Check all quotes" on Product Launch tries again.`, false, true)
      else onSaved(`Saved: ${title}`)
    } catch (e) { onSaved(e instanceof Error ? e.message : String(e), true) }
    setBusy(false)
  }
  return (
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 min-w-[226px]">
      <div className="flex items-center gap-1 w-full">
        <span className="text-[12px]" style={{ color: "var(--text-muted)" }}>$</span>
        <input value={unit} onChange={(e) => setUnit(typedPrice(e.target.value))} placeholder="per item" inputMode="decimal" className="w-[78px] px-2 py-1 rounded-lg text-[13px]" style={input} title={country ? `Price per item incl. shipping to ${COUNTRY_NAME[country as QuoteCountry] || country} (USD)` : undefined} />
        {country && <span className="text-[11.5px] font-semibold">to {country}</span>}
      </div>
      <PickLine className="text-[12px] whitespace-nowrap" on={stock} onChange={setStock}>In stock</PickLine>
      <Button size="sm" variant={changed ? "primary" : "secondary"} disabled={busy || !changed} onClick={save}>{busy ? "Saving…" : open ? "Save quote" : "Update"}</Button>
      <button type="button" onClick={() => setMore(!more)} aria-expanded={more} className="text-[12px] hover:underline" style={{ color: "#64b5ff" }} title={`Note, prices for other countries, size chart and photos (all optional)${filled ? `: ${filled} filled in` : ""}`}>
        {more ? "Less" : filled ? `More (${filled})` : "More"}
      </button>
      {more && <div className="flex flex-wrap items-center gap-2 w-full">
        <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (optional)" className="w-[140px] px-2 py-1 rounded-lg text-[12px]" style={input} />
        {country && (
          <div className="flex flex-wrap items-center gap-2 w-full" title="Optional: the price per item incl. shipping (USD) to our other markets, so this product can be listed there too">
            <span className="text-[11px]" style={{ color: "var(--text-muted)" }}>Other countries (optional):</span>
            {others.map((c) => (
              <label key={c} className="flex items-center gap-1 text-[11.5px]">
                <span style={{ color: "var(--text-muted)" }}>{c} $</span>
                <input value={px[c] || ""} onChange={(e) => setPx({ ...px, [c]: typedPrice(e.target.value) })} inputMode="decimal" placeholder="–" className="w-[58px] px-2 py-0.5 rounded-lg text-[12px]" style={input} title={`Price per item incl. shipping to ${COUNTRY_NAME[c]} (USD)`} />
              </label>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 w-full">
          <input value={chart} onChange={(e) => setChart(e.target.value)} placeholder="Size chart link (optional)" title="Link to your size chart, or the sizes as text" className="w-[170px] px-2 py-1 rounded-lg text-[12px]" style={input} />
        </div>
        <div className="flex flex-wrap items-center gap-3 w-full">
          <ImageDrop label="Product photo" kind="product" paths={photos} onChange={setPhotos} onError={(m) => onSaved(m, true)} />
          <ImageDrop label="Size chart" kind="size_chart" paths={charts} onChange={setCharts} onError={(m) => onSaved(m, true)} />
        </div>
      </div>}
    </div>
  )
}

type Live = {
  store: string; id: string; title: string; url: string; image: string | null; variants: string[]
  status: "needs_quote" | "has_price" | "no_stock"; usadrop_usd: number | null; usadrop_source: "quote" | "billed" | "agreed" | null; usadrop_at: string | null
  in_stock: boolean | null; note: string; quoted_at: string | null; quoted_by: string | null; size_chart?: string; photos?: string[]; chart_images?: string[]; price?: number; compare_at?: number | null; cogs_pct?: number | null
  prices?: Partial<Record<QuoteCountry, number>>
  priority: "high" | "medium" | "low"; rank: number; sales_30d: number; spend_30d?: number; revenue_30d?: number
  listing_quote?: string | null // its new-listing quote that is still open: the answer goes there
}
type LiveAnswer = { rows?: Live[]; errors?: string[]; price_error?: string | null; error?: string }
// Where a live product's quote is saved: on its own listing when that one still waits (then both have it), else on the product
const livePayload = (r: Live) => (r.listing_quote ? { action: "quote", id: r.listing_quote } : { action: "quote_live", store: r.store, id: r.id, title: r.title })
const PRIO = { high: { label: "High", tone: "red" as const, tip: "Sold in the last 30 days" }, medium: { label: "Medium", tone: "amber" as const, tip: "Google ad spend in the last 30 days, no sale yet" }, low: { label: "Low", tone: "grey" as const, tip: "No sales and no ad spend in the last 30 days" } }
// The market USAdrop ships to for each store (the "Ship to" column of the supplier quote sheet)
const SHIP_TO: Record<string, string> = { "Walsh & Farley": "IE", "Carter & Collins": "UK", "Susan & Allen": "US", "Helen Downey": "AU" }
const CUR: Record<string, string> = { "Walsh & Farley": "EUR", "Carter & Collins": "GBP", "Susan & Allen": "USD", "Helen Downey": "AUD" }
const COUNTRY: Record<string, string> = { US: "United States", UK: "United Kingdom", IE: "Ireland", AU: "Australia" }

// Download as Excel (USAdrop, 17 Dec 2026: "Is it possible to export the detailed specifications for these items? …
// we need to download product link and shipping country"). The rows on screen with the filters set (all of them, not
// only the first 100 shown). Same columns for owner and supplier, and no sale prices, COGS % or ad spend, so the
// file can go to USAdrop as it is.
const ymd = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" }) : "")
// "Black / XS", "Black / S" → "Black | XS, S": each option's values, in the order the store lists them
const optionValues = (variants: string[]) => {
  const pos: string[][] = []
  for (const v of variants) v.split(" / ").forEach((x, i) => { const t = x.trim(); if (!t) return; (pos[i] ||= []); if (!pos[i].includes(t)) pos[i].push(t) })
  return pos.map((p) => p.join(", ")).join(" | ")
}
const link = (url: string | null | undefined): XlsxCell => (url ? { link: url } : "")
const stockCell = (answered: boolean, inStock: boolean | null) => (!answered || inStock == null ? "" : inStock ? "Yes" : "No")
const fileName = (tab: string, store: string) => `usadrop-quotation-${tab}${store !== "All" ? `-${store.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` : ""}-${ymd(new Date().toISOString())}`
const SPEC_COLS: XlsxColumn[] = [
  { header: "Product link", width: 60 }, { header: "Ship to country", width: 16 }, { header: "Country code", width: 8 }, { header: "Store", width: 16 },
  { header: "Product", width: 50 }, { header: "Number of variants", width: 10 }, { header: "Variants", width: 60 }, { header: "Options (colour | size)", width: 40 }, { header: "Product image", width: 40 },
]
const specCells = (url: string, store: string, title: string, image: string | null, variants: string[]): XlsxCell[] => [
  link(url), COUNTRY[SHIP_TO[store]] || "", SHIP_TO[store] || "", store, title, variants.length || 1, variants.join("; "), optionValues(variants), link(image),
]
// Prices to our other markets (optional), one column per country after the main price; the ship-to country's own
// column says to use the main price column
const COUNTRY_COLS: XlsxColumn[] = QUOTE_COUNTRIES.map((c) => ({ header: `Price to ${c === "US" || c === "UK" ? c : COUNTRY_NAME[c]} (USD, optional)`, width: 12 }))
const countryCells = (store: string, prices?: Partial<Record<QuoteCountry, number>>): XlsxCell[] =>
  QUOTE_COUNTRIES.map((c) => (c === SHIP_TO[store] ? "same as Price per item" : prices?.[c] ?? ""))
// Everything USAdrop still has to quote, in the order to quote it (lib/to-quote.ts). A live product whose listing still
// waits has the listing's link, so one filled-in row answers both.
function downloadToQuote(q: ToQuote<Live, Item>, store: string) {
  const cols: XlsxColumn[] = [{ header: "No.", width: 6 }, { header: "Type", width: 13 }, ...SPEC_COLS, { header: "Sales (30 days)", width: 9 },
    { header: "Price per item incl. shipping (USD)", width: 14 }, ...COUNTRY_COLS, { header: "In stock", width: 9 }, { header: "Note", width: 30 }, { header: "Size chart link", width: 40 }]
  const rows: XlsxCell[][] = [
    ...q.live.map(({ row: r, listing }): XlsxCell[] => ["Live product", ...specCells(listing?.source_url || r.url, r.store, r.title, r.image, r.variants), r.sales_30d, "", ...countryCells(r.store, listing?.prices || r.prices), "", "", ""]),
    ...q.fresh.map((it): XlsxCell[] => ["New listing", ...specCells(it.source_url, it.store, it.title, it.image, it.variants), "", "", ...countryCells(it.store, it.prices), "", "", ""]),
  ]
  downloadXlsx(fileName("to-quote", store), cols, rows.map((r, i) => [i + 1, ...r]), "To quote")
}
// Only the new listings on screen (Celine-USAdrop, 18 Dec 2026: "77 newly added products waiting for quotes, could you
// set it up so that we only export that portion?").
function downloadNew(list: Item[], store: string) {
  const cols: XlsxColumn[] = [{ header: "No.", width: 6 }, ...SPEC_COLS, { header: "Added", width: 11 }, { header: "Status", width: 18 },
    { header: "Price per item incl. shipping (USD)", width: 14 }, ...COUNTRY_COLS, { header: "In stock", width: 9 }, { header: "Note", width: 30 }, { header: "Size chart link", width: 40 }, { header: "Quoted on", width: 11 }]
  const rows = list.map((it, i): XlsxCell[] => [i + 1, ...specCells(it.source_url, it.store, it.title, it.image, it.variants), ymd(it.added_at), STATUS[it.status].label,
    it.unit_usd ?? "", ...countryCells(it.store, it.prices), stockCell(it.status !== "waiting", it.in_stock), it.supplier_note || "", it.size_chart || "", ymd(it.quoted_at)])
  downloadXlsx(fileName("new-listings", store), cols, rows, "To quote")
}
function downloadLive(list: Live[], store: string) {
  const cols: XlsxColumn[] = [{ header: "No.", width: 6 }, { header: "Priority", width: 9 }, { header: "Rank", width: 7 }, ...SPEC_COLS, { header: "Sales (30 days)", width: 9 },
    { header: "Status", width: 18 }, { header: "USAdrop price per item incl. shipping (USD)", width: 14 }, ...COUNTRY_COLS, { header: "Price from", width: 18 }, { header: "In stock", width: 9 },
    { header: "Note", width: 30 }, { header: "Size chart link", width: 40 }, { header: "Quoted on", width: 11 }]
  const rows = list.map((r, i): XlsxCell[] => [i + 1, PRIO[r.priority].label, r.rank, ...specCells(r.url, r.store, r.title, r.image, r.variants), r.sales_30d,
    LIVE_STATUS[r.status].label, r.usadrop_usd ?? "", ...countryCells(r.store, r.prices), r.usadrop_source ? SOURCE[r.usadrop_source] : "", stockCell(!!r.quoted_at, r.in_stock), r.note || "", r.size_chart || "", ymd(r.quoted_at)])
  downloadXlsx(fileName("live-products", store), cols, rows, "Live products")
}
const DL_TIP = "Download these products as an Excel file (the filters you set): product link, ship-to country, store, variants, options, photo link and the quote so far"

// Import the filled-in Excel (Becky-USAdrop, 17 Dec 2026: "include an import function? … fill in the prices in the
// exported file and then import it directly back into the dashboard, eliminating the need for manual, line-by-line
// entry"). The file is read here; the server checks every row with the same rules as USAdrop's sheet and shows what
// would happen (nothing saved), then Save saves it. Columns are found by their header, so either tab's file works,
// and a CSV or a sheet with only "Product link", "Store" and a price column works too.
type ImportRow = { row: number; link: string; country: string; price: string; note: string; in_stock: string; size_chart: string; prices?: Partial<Record<QuoteCountry, string>> }
type ImportResult = { rows: number; quoted: string[]; no_stock: string[]; live: string[]; countries?: string[]; problems: string[]; unchanged: number; empty: number; cogs?: number; cogs_error?: string }
const COUNTRY_CODE: Record<string, string> = { ireland: "IE", ie: "IE", "united kingdom": "UK", uk: "UK", gb: "UK", "great britain": "UK", "united states": "US", usa: "US", us: "US", australia: "AU", au: "AU" }
function importRows(sheet: SheetRows): { rows: ImportRow[]; error?: string } {
  const isLink = (c: string) => /^(product )?link$|product link/i.test(c)
  const hi = sheet.findIndex((r) => r.cells.some(isLink))
  if (hi < 0) return { rows: [], error: 'No "Product link" column in this file. Use Download Excel on this page, fill in the prices, and import that file.' }
  const h = sheet[hi].cells.map((c) => c.toLowerCase())
  const col = (...res: RegExp[]) => { for (const re of res) { const i = h.findIndex((c) => re.test(c)); if (i >= 0) return i } return -1 }
  const cLink = h.findIndex(isLink), cStore = col(/^store$/), cCode = col(/country code/), cCountry = col(/ship to/, /^country$/)
  // Prices to the four markets (optional columns, "Price to US (USD, optional)" …); the main price column is the other one
  const cCountries = countryColumns(sheet[hi].cells, [cLink, cStore, cCode, cCountry].filter((i) => i >= 0))
  const isCountryCol = (i: number) => Object.values(cCountries).includes(i)
  const cPrice = (() => { for (const re of [/price per item/, /price/]) { const i = h.findIndex((c, k) => re.test(c) && !isCountryCol(k)); if (i >= 0) return i } return -1 })()
  const cStock = col(/^in stock$/, /stock/), cNote = col(/^note/), cChart = col(/size chart/)
  if (cPrice < 0 && !Object.keys(cCountries).length) return { rows: [], error: 'No price column in this file ("Price per item incl. shipping (USD)").' }
  if (cStore < 0 && cCode < 0 && cCountry < 0) return { rows: [], error: 'No "Store" or "Country code" column in this file, so the ship-to country is unknown.' }
  const at = (cells: string[], i: number) => (i >= 0 ? (cells[i] || "").trim() : "")
  const rows = sheet.slice(hi + 1).map((r): ImportRow => {
    const store = at(r.cells, cStore), code = at(r.cells, cCode).toLowerCase(), country = at(r.cells, cCountry).toLowerCase()
    return {
      row: r.row, link: at(r.cells, cLink), country: SHIP_TO[store] || COUNTRY_CODE[code] || COUNTRY_CODE[country] || (code || country).toUpperCase(),
      price: at(r.cells, cPrice), note: at(r.cells, cNote), in_stock: at(r.cells, cStock), size_chart: at(r.cells, cChart),
      prices: Object.fromEntries(QUOTE_COUNTRIES.map((c) => [c, at(r.cells, cCountries[c] ?? -1)]).filter(([, v]) => v && /\d/.test(v))),
    }
  }).filter((r) => r.link)
  return rows.length ? { rows } : { rows, error: "No product rows found under the header." }
}
function ExcelImport({ setMsg, onSaved }: { setMsg: (m: { tone: "success" | "error" | "info"; text: string } | null) => void; onSaved: () => void }) {
  const [file, setFile] = useState<{ name: string; rows: ImportRow[] } | null>(null)
  const [res, setRes] = useState<ImportResult | null>(null)
  const [busy, setBusy] = useState<"" | "check" | "save">("")
  const send = async (rows: ImportRow[], dry: boolean) => {
    const r = await fetch("/api/quotations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "file_import", rows, dry }) })
    const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
    if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
    return j as ImportResult
  }
  const pick = async (f: File) => {
    setBusy("check"); setRes(null); setFile(null); setMsg(null)
    try {
      const { rows, error } = importRows(await readSheetFile(f))
      if (error) throw new Error(error)
      setFile({ name: f.name, rows })
      setRes(await send(rows, true))
    } catch (e) { setMsg({ tone: "error", text: `Import ${f.name}: ${e instanceof Error ? e.message : String(e)}` }) }
    setBusy("")
  }
  const n = res ? res.quoted.length + res.no_stock.length + res.live.length + (res.countries?.length || 0) : 0
  const save = async () => {
    if (!file) return
    setBusy("save")
    try {
      const r = await send(file.rows, false)
      const saved = r.quoted.length + r.no_stock.length + r.live.length + (r.countries?.length || 0)
      setMsg({ tone: r.problems.length || r.cogs_error ? "info" : "success", text: `Imported ${file.name}: ${saved} answer${saved === 1 ? "" : "s"} saved${r.quoted.length ? `, ${r.quoted.length} new listing quote${r.quoted.length === 1 ? "" : "s"}` : ""}${r.no_stock.length ? `, ${r.no_stock.length} not in stock` : ""}${r.live.length ? `, ${r.live.length} live product${r.live.length === 1 ? "" : "s"}` : ""}.${r.problems.length ? ` Not saved: ${r.problems.length} row${r.problems.length === 1 ? "" : "s"} (${r.problems.slice(0, 3).join(" · ")}${r.problems.length > 3 ? " …" : ""})` : ""}${r.cogs_error ? ` Cost not updated: ${r.cogs_error}.` : ""}` })
      setFile(null); setRes(null); onSaved()
    } catch (e) { setMsg({ tone: "error", text: `Not saved: ${e instanceof Error ? e.message : String(e)}` }) }
    setBusy("")
  }
  const List = ({ title, items, color, open }: { title: string; items: string[]; color: string; open?: boolean }) => !items.length ? null : (
    <FoldLine plain defaultOpen={open} color={color} title={title} count={items.length}>
      <ul className="mt-1 ml-4 space-y-0.5" style={{ color: "var(--text-muted)" }}>{items.slice(0, 300).map((t, i) => <li key={i} className="break-words">{t}</li>)}</ul>
    </FoldLine>
  )
  return (
    <>
      <label className="inline-flex items-center h-[34px] px-4 rounded-full text-[13px] font-medium cursor-pointer hover:opacity-90" style={{ background: "rgba(120,120,128,0.24)", color: "var(--text)", opacity: busy ? 0.6 : 1 }}
        title="Download Excel, fill in the price per item incl. shipping (USD), In stock (Yes/No) and Note, then import the file here. You see what will be saved before anything is saved.">
        {busy === "check" ? "Reading the file…" : "Import filled-in Excel"}
        <input type="file" accept=".xlsx,.csv" className="hidden" disabled={!!busy} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) pick(f) }} />
      </label>
      {file && res && (
        <div className="w-full">
          <Panel title={`Import: ${file.name}`} sub={`${res.rows} product row${res.rows === 1 ? "" : "s"} read. Nothing is saved yet: check the list, then Save.`} className="mt-3">
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12.5px] mb-2" style={{ color: "var(--text-muted)" }}>
              <span style={{ color: n ? "#30d158" : undefined }}>{n} to save</span>
              <span>{res.unchanged} unchanged</span>
              <span>{res.empty} without a price yet</span>
              {res.problems.length > 0 && <span style={{ color: "#ff9f0a" }}>{res.problems.length} not saved (see below)</span>}
            </div>
            <div className="space-y-1.5">
              <List title="New listings: quote" items={res.quoted} color="#30d158" />
              <List title="New listings: not in stock" items={res.no_stock} color="#ff6961" />
              <List title="Live products" items={res.live} color="#30d158" />
              <List title="Prices to other countries (US, UK, IE, AU)" items={res.countries || []} color="#64b5ff" />
              <List title="Not saved" items={res.problems} color="#ff9f0a" open />
            </div>
            <div className="flex gap-2 mt-3">
              <Button size="sm" variant="primary" disabled={!!busy || !n} onClick={save}>{busy === "save" ? "Saving…" : n ? `Save ${n} answer${n === 1 ? "" : "s"}` : "Nothing new to save"}</Button>
              <Button size="sm" disabled={!!busy} onClick={() => { setFile(null); setRes(null) }}>Cancel</Button>
            </div>
          </Panel>
        </div>
      )}
    </>
  )
}

const LIVE_STATUS = { needs_quote: { label: "Needs quote", tone: "amber" as const }, has_price: { label: "Has USAdrop price", tone: "green" as const }, no_stock: { label: "Not in stock", tone: "red" as const } }
const SOURCE = { quote: "quote", billed: "billed on an invoice", agreed: "agreed price" }

// Every live (published) product of the USAdrop stores: the ones without a USAdrop price still need a quote
function LiveTab({ role, setMsg, ver, onRead }: { role: string | null; setMsg: (m: { tone: "success" | "error" | "info"; text: string } | null) => void; ver: number; onRead: (j: LiveAnswer) => void }) {
  const [rows, setRows] = useState<Live[] | null>(null)
  const [errors, setErrors] = useState<string[]>([])
  const [store, setStore] = useState("All")
  const [status, setStatus] = useState("All")
  const [q, setQ] = useState("")
  const [prio, setPrio] = useState("All")
  const [shown, setShown] = useState(100)
  // Owner, 14 Dec 2026 (USAdrop: "I can't see anything"): retry a failed or timed-out load twice before showing an error.
  // silent = live reload: a failed read keeps the rows, no message, no retry (audit, 22 Dec 2026)
  const load = useCallback((attempt = 0, silent = false): Promise<void> => {
    const retry = (text: string) => {
      if (silent) return
      if (attempt < 2) { setTimeout(() => load(attempt + 1), 2000 * (attempt + 1)); return }
      setMsg({ tone: "error", text: `Couldn't load the live products: ${text}. Reload the page in a minute.` }); setRows([])
    }
    return fetch("/api/quotations?live=1", { cache: "no-store" }).then(async (r) => {
      const j = await r.json().catch(() => null)
      if (!j) throw new Error(`HTTP ${r.status}`)
      return j
    }).then((j) => {
      if (j.error) { retry(j.error); return }
      const rs: Live[] = j.rows || []
      const order = { needs_quote: 0, no_stock: 1, has_price: 2 }
      rs.sort((a, b) => order[a.status] - order[b.status] || a.rank - b.rank)
      onRead(j)
      setRows(rs); setErrors([...(j.errors || []), ...(j.price_error ? [j.price_error] : [])])
    }).catch((e) => retry(e instanceof Error ? e.message : String(e)))
  }, [setMsg, onRead])
  useEffect(() => { load() }, [load, ver])
  useLiveReload((reason) => (!reloadHeavy(reason) || isUserEditing() ? undefined : load(0, true)))
  const supplier = role === "supplier"
  const inStore = (rows || []).filter((r) => store === "All" || r.store === store)
  const list = inStore.filter((r) => (status === "All" || r.status === status) && (prio === "All" || r.priority === prio) && (!q || r.title.toLowerCase().includes(q.toLowerCase())))
  const n = (s: string) => inStore.filter((r) => r.status === s).length
  const total = inStore.length
  const done = n("has_price")
  if (!rows) return <Loading>Reading the live products of every store (a few seconds)…</Loading>
  return (
    <>
      {errors.map((e) => <Notice key={e} tone="warning">{e}</Notice>)}
      {/* Numbers only (owner, 17 Dec 2026): the status filter is the second pick in the filter row below */}
      <HeroCard ring={total ? done / total : 0} done={total > 0 && done === total} title="Live products that have a USAdrop price"
        kicker="Live products with a price" value={String(done)} label={`of ${total}`}
        tiles={(["needs_quote", "has_price", "no_stock"] as const).map((st) => ({ label: LIVE_STATUS[st].label, value: String(n(st)) }))} />
      <FilterBar right={<Button size="sm" disabled={!list.length} title={DL_TIP} onClick={() => downloadLive(list, store)}>Download Excel ({list.length})</Button>}>
        <input value={q} onChange={(e) => { setQ(e.target.value); setShown(100) }} placeholder="Search product" className="px-3 py-1.5 rounded-full text-[13px]" style={input} />
        <PillSelect value={store} onChange={(v) => { setStore(v); setShown(100) }} options={[{ value: "All", label: "All stores" }, ...STORES.map((s) => ({ value: s, label: s }))]} />
        <PillSelect value={status} onChange={(v) => { setStatus(v); setShown(100) }} options={[{ value: "All", label: "All live products" }, { value: "needs_quote", label: "Needs quote" }, { value: "has_price", label: "Has USAdrop price" }, { value: "no_stock", label: "Not in stock" }]} />
        <PillSelect value={prio} onChange={(v) => { setPrio(v); setShown(100) }} options={[{ value: "All", label: "All priorities" }, { value: "high", label: "High: sold (30d)" }, { value: "medium", label: "Medium: ad spend, no sale" }, { value: "low", label: "Low: no sales, no spend" }]} />
      </FilterBar>
      {!list.length ? <EmptyState title={status === "needs_quote" && !q ? "Every live product has a USAdrop price" : "Nothing with these filters"} /> : (
        <Panel pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full table-tight">
              <thead><tr>
                <th className={TH + " text-left"}>Priority</th>
                <th className={TH + " text-left"}>Date</th>
                <th className={TH + " text-left"}>Product link</th>
                <th className={TH + " text-left"}>Ship to</th>
                <th className={TH + " text-left"}>Product</th>
                <th className={TH + " text-left"}>Status</th>
                <th className={TH + " text-left"}>{supplier ? "Your price per item incl. shipping (USD)" : "USAdrop price per item (USD)"}</th>
                {!supplier && <th className={TH + " text-right"}>Our price</th>}
                {!supplier && <th className={TH + " text-right"}>COGS %</th>}
              </tr></thead>
              <tbody>
                {list.slice(0, shown).map((r) => (
                  <tr key={`${r.store}|${r.id}`} style={ROW_BORDER}>
                    <td className={TD + " whitespace-nowrap"}>
                      <div className="flex items-center gap-2"><span className="text-[12px] font-semibold" style={{ color: "var(--text-muted)" }}>#{r.rank}</span><Badge tone={PRIO[r.priority].tone} title={PRIO[r.priority].tip}>{PRIO[r.priority].label}</Badge></div>
                      <div className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>{r.sales_30d ? `${r.sales_30d} sale${r.sales_30d === 1 ? "" : "s"}` : "no sales"}{!supplier && r.spend_30d ? ` · €${r.spend_30d.toFixed(0)} ads` : ""} · 30d</div>
                    </td>
                    <td className={TD + " whitespace-nowrap text-[12px]"} style={{ color: "var(--text-muted)" }} title={r.quoted_at ? `Quoted ${day(r.quoted_at)}${r.quoted_by ? ` by ${r.quoted_by}` : ""}` : "Not quoted yet"}>{r.quoted_at ? day(r.quoted_at) : "–"}</td>
                    <td className={TD}><a href={r.url} target="_blank" rel="noreferrer" className="row-icon" title={`Open the product page: ${r.url}`} aria-label="Open the product page"><LineIcon name="open" /></a></td>
                    <td className={TD + " font-semibold whitespace-nowrap"}>{SHIP_TO[r.store]}<div className="text-[11px] font-normal" style={{ color: "var(--text-muted)" }}>{storeLabel(r.store)}</div></td>
                    <td className={TD}>
                      <div className="flex items-center gap-3 min-w-[210px]">
                        {r.image ? <img src={r.image} alt="" loading="lazy" className="w-12 h-12 rounded-lg object-cover flex-shrink-0" /> : <div className="w-12 h-12 rounded-lg flex-shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />}
                        <div className="min-w-0">
                          <a href={r.url} target="_blank" rel="noreferrer" className="font-medium hover:underline line-clamp-2">{r.title}</a>
                          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-muted)" }}>{r.variants.length ? `${r.variants.length} variant${r.variants.length === 1 ? "" : "s"}: ${r.variants.slice(0, 6).join(", ")}${r.variants.length > 6 ? "…" : ""}` : "One variant"}</div>
                        </div>
                      </div>
                    </td>
                    <td className={TD}>
                      <Badge tone={LIVE_STATUS[r.status].tone}>{LIVE_STATUS[r.status].label}</Badge>
                      {r.usadrop_usd != null && <div className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>${r.usadrop_usd.toFixed(2)} · {SOURCE[r.usadrop_source || "quote"]}{r.usadrop_at ? `, ${day(r.usadrop_at)}` : ""}</div>}
                    </td>
                    <td className={TD}>
                      <QuoteCell key={`${r.store}|${r.id}|${r.quoted_at || ""}|${r.usadrop_usd ?? ""}|${r.in_stock}|${JSON.stringify(r.prices || {})}`} country={SHIP_TO[r.store]} prices0={r.prices} title={r.title} unit0={r.quoted_at ? r.usadrop_usd : null} stock0={r.in_stock} note0={r.note} extra0={{ size_chart: r.size_chart, photos: r.photos, chart_images: r.chart_images }} open={r.status === "needs_quote"} payload={livePayload(r)} onSaved={(text, err) => { setMsg({ tone: err ? "error" : "success", text }); if (!err) load() }} />
                    </td>
                    {!supplier && <td className={TD + " text-right whitespace-nowrap"}>{r.price ? money(r.price, CUR[r.store]) : "–"}{r.compare_at ? <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>was {money(r.compare_at, CUR[r.store])}</div> : null}</td>}
                    {!supplier && <td className={TD + " text-right"} style={{ color: r.cogs_pct == null ? "var(--text-muted)" : r.cogs_pct > 32 ? "var(--red)" : r.cogs_pct >= 28 ? "var(--green)" : "var(--text)" }}>{r.cogs_pct != null ? `${r.cogs_pct}%` : "–"}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {list.length > shown && <div className="p-3 text-center"><Button size="sm" onClick={() => setShown(shown + 200)}>Show more ({list.length - shown} left)</Button></div>}
        </Panel>
      )}
    </>
  )
}

// Everything USAdrop still has to quote, one list in the order to quote it (owner, 24 Dec 2026)
function ToQuoteTab({ q, errors, store, setStore, supplier, onSaved }: { q: ToQuote<Live, Item> | null; errors: string[]; store: string; setStore: (s: string) => void; supplier: boolean; onSaved: (text: string, err?: boolean, warn?: boolean) => void }) {
  const [shown, setShown] = useState(50)
  const mine = (s: string) => store === "All" || s === store
  const live = (q?.live || []).filter((x) => mine(x.row.store)), fresh = (q?.fresh || []).filter((x) => mine(x.store))
  const rows = [
    ...live.map(({ row: r, listing: l }) => ({
      key: `${r.store}|${r.id}`, store: r.store, title: r.title, image: r.image, url: r.url, variants: r.variants, badge: "Live product", tone: "amber" as const,
      sub: r.sales_30d ? `${r.sales_30d} sold in 30 days` : !supplier && r.spend_30d ? `€${r.spend_30d.toFixed(0)} ads in 30 days, no sales` : "no sales in 30 days",
      prices: l?.prices || r.prices, extra: { size_chart: l?.size_chart || r.size_chart, photos: l?.photos || r.photos, chart_images: l?.chart_images || r.chart_images }, payload: livePayload(r) as Record<string, unknown>,
    })),
    ...fresh.map((i) => ({
      key: i.id, store: i.store, title: i.title, image: i.image, url: i.source_url, variants: i.variants, badge: "New listing", tone: "blue" as const, sub: `added ${day(i.added_at)}`,
      prices: i.prices, extra: { size_chart: i.size_chart, photos: i.photos, chart_images: i.chart_images }, payload: { action: "quote", id: i.id } as Record<string, unknown>,
    })),
  ]
  return (
    <>
      {errors.map((e) => <Notice key={e} tone="warning">{e}</Notice>)}
      <FilterBar right={<Button size="sm" variant={supplier ? "primary" : "secondary"} disabled={!rows.length} title={`${DL_TIP}. In this order: live products first, then the new listings`} onClick={() => downloadToQuote({ live, fresh }, store)}>Download Excel ({rows.length})</Button>}>
        <PillSelect value={store} onChange={(v) => { setStore(v); setShown(50) }} options={[{ value: "All", label: "All stores" }, ...STORES.map((s) => ({ value: s, label: s }))]} />
      </FilterBar>
      {!q ? (errors.length ? null : <Loading>Reading the live products of every store (a few seconds)…</Loading>) : !rows.length ? <EmptyState title="Nothing to quote right now" /> : (
        <Panel title="Quote from top to bottom" sub={`First ${live.length} live product${live.length === 1 ? "" : "s"} without a USAdrop price, best sellers on top. Then ${fresh.length} new listing${fresh.length === 1 ? "" : "s"}.`} pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full table-tight">
              <thead><tr>
                <th className={TH + " text-left"}>No.</th>
                <th className={TH + " text-left"}>Product</th>
                <th className={TH + " text-left"}>Ship to</th>
                <th className={TH + " text-left"}>Type</th>
                <th className={TH + " text-left"}>{supplier ? "Your quote (per item, incl. shipping)" : "USAdrop quote"}</th>
              </tr></thead>
              <tbody>
                {rows.slice(0, shown).map((r, i) => (
                  <tr key={r.key} style={ROW_BORDER}>
                    <td className={TD + " text-[12px] font-semibold"} style={{ color: "var(--text-muted)" }}>{i + 1}</td>
                    <td className={TD}>
                      <div className="flex items-center gap-3 min-w-[210px]">
                        {r.image ? <img src={r.image} alt="" loading="lazy" className="w-12 h-12 rounded-lg object-cover flex-shrink-0" /> : <div className="w-12 h-12 rounded-lg flex-shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />}
                        <div className="min-w-0">
                          <a href={r.url} target="_blank" rel="noreferrer" className="font-medium hover:underline line-clamp-2">{r.title}</a>
                          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-muted)" }}>{r.variants.length ? `${r.variants.length} variant${r.variants.length === 1 ? "" : "s"}: ${r.variants.slice(0, 6).join(", ")}${r.variants.length > 6 ? "…" : ""}` : "One variant"}</div>
                        </div>
                      </div>
                    </td>
                    <td className={TD + " font-semibold whitespace-nowrap"}>{SHIP_TO[r.store]}<div className="text-[11px] font-normal" style={{ color: "var(--text-muted)" }}>{storeLabel(r.store)}</div></td>
                    <td className={TD + " whitespace-nowrap"}><Badge tone={r.tone}>{r.badge}</Badge><div className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>{r.sub}</div></td>
                    <td className={TD}><QuoteCell key={`${r.key}|${JSON.stringify(r.prices || {})}`} country={SHIP_TO[r.store]} prices0={r.prices} title={r.title} unit0={null} stock0={null} note0="" extra0={r.extra} open payload={r.payload} onSaved={onSaved} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {rows.length > shown && <div className="p-3 text-center"><Button size="sm" onClick={() => setShown(shown + 100)}>Show more ({rows.length - shown} left)</Button></div>}
        </Panel>
      )}
    </>
  )
}

// Our price now: green = right, amber = too high or not in our format, red = too low (COGS over 32%)
const NOW_COLOR = { green: "var(--green)", amber: "var(--orange)", red: "var(--red)" }
const NOW_STATUS = { live: "Live", draft: "Draft" }
const verdictOf = (now: OurPriceNow | null | undefined, item: Item) =>
  now && "price" in now && item.status === "quoted" && item.pricing ? judgePrice(now.price, item.pricing.sale, item.pricing.cogs) : null
function OurPriceCell({ now, item, product, advice }: { now: OurPriceNow | null; item: Item; product?: QuoteProduct; advice: PriceAdvice | null }) {
  if (!now) return <span style={{ color: "var(--text-muted)" }} title="Reading Shopify">…</span>
  if (!("price" in now)) return <span className="text-[12px]" style={{ color: now.unread ? "var(--orange)" : "var(--text-muted)" }}>{now.note}</span>
  const p = now.price
  const cur = CUR[item.store]
  const v = verdictOf(now, item)
  // Where a wrong price gets fixed (owner, 23 Dec 2026)
  const fix = v && v.tone !== "green" && product ? fixPlace({ store: item.store, status: p.status, ...product }, advice) : null
  return (
    <div title={[v?.tip, p.compare_at ? `Compare-at now ${money(p.compare_at, cur)}` : "No compare-at now"].filter(Boolean).join(". ")}>
      <div className="font-semibold" style={{ color: v ? NOW_COLOR[v.tone] : undefined }}>{money(p.min, cur)}{p.max - p.min > 0.005 ? ` – ${money(p.max, cur)}` : ""}</div>
      <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>{NOW_STATUS[p.status]}{v ? ` · COGS ${v.pct}%, ${v.label}` : ""}</div>
      {fix && <a href={fix.href} title={fix.tip} className="text-[11px] hover:underline" style={{ color: "#64b5ff" }}>{fix.label}</a>}
    </div>
  )
}

export default function QuotationsPage() {
  const [items, setItems] = useState<Item[] | null>(null)
  const [role, setRole] = useState<string | null>(null)
  const [rateError, setRateError] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ tone: "success" | "error" | "info"; text: string } | null>(null)
  const [store, setStore] = useState("All")
  const [status, setStatus] = useState("All")
  const [addStore, setAddStore] = useState(STORES[0])
  const [urls, setUrls] = useState("")
  const [busy, setBusy] = useState("")
  const [tab, setTab] = useState<"quote" | "new" | "live">("quote")
  // ?tab=quote|new|live and ?store=… (links from Product Launch: "waiting for USAdrop's price")
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const t = sp.get("tab"), st = sp.get("store")
    if (t === "quote" || t === "new" || t === "live") setTab(t)
    if (st && (STORES as readonly string[]).includes(st)) setStore(st)
  }, [])
  const [ver, setVer] = useState(0)
  // The live products of every store. USAdrop's prices not read = which ones need a quote isn't known, so no To quote list
  // then (every product would look unquoted), only the reason.
  const [liveAll, setLiveAll] = useState<Live[] | null>(null)
  const [liveErrors, setLiveErrors] = useState<string[]>([])
  const onLiveRead = useCallback((j: LiveAnswer) => {
    setLiveAll(j.price_error ? null : j.rows || []); setLiveErrors([...(j.errors || []), ...(j.price_error ? [j.price_error] : [])])
  }, [])
  const loadLive = useCallback((silent = false) =>
    fetch("/api/quotations?live=1", { cache: "no-store" }).then((r) => r.json()).then((j: LiveAnswer) => {
      if (!Array.isArray(j.rows)) throw new Error(j.error || "no answer")
      onLiveRead(j)
    }).catch((e) => { if (!silent) setLiveErrors([`The live products couldn't be read: ${e instanceof Error ? e.message : String(e)}. Reload the page in a minute.`]) }), [onLiveRead]) // never a silent empty list (audit, 22 Dec 2026)
  useEffect(() => { if (tab !== "live") loadLive() }, [tab, ver, loadLive])
  const liveNeeds = (liveAll || []).filter((r) => r.status === "needs_quote").length
  const [sheetUrl, setSheetUrl] = useState<string | null>(null)
  const [usadropSync, setUsadropSync] = useState<{ login: boolean; last: { ran_at: string; ok: boolean; skipped?: string; error?: string } | null } | null>(null)

  // Our price now of each product, from Shopify (owner, 22 Dec 2026: "show our price and the price it should be also").
  // null = still reading. Read again when the list gets other products, and with the live products on a live reload.
  const [ours, setOurs] = useState<Record<string, OurPriceNow> | null>(null)
  const [oursError, setOursError] = useState<string | null>(null)
  const [products, setProducts] = useState<Record<string, QuoteProduct>>({})
  const loadOurs = useCallback((silent = false) =>
    fetch("/api/quotations?our_prices=1", { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (!j.prices) throw new Error(j.error || "no answer")
      setOurs(j.prices); setProducts(j.products || {}); setOursError(j.errors?.length ? j.errors.join("; ") : null)
    }).catch((e) => { if (silent) return; setOurs({}); setOursError(e instanceof Error ? e.message : String(e)) }), [])
  const listIds = useMemo(() => (items || []).map((i) => i.id).sort().join(" "), [items])
  useEffect(() => { if (tab === "new" && listIds && role && role !== "supplier") loadOurs() }, [tab, listIds, role, loadOurs])
  // What Product Actions and the Price Ladders do with the wrong ones; only read when a live product has a wrong price
  const [advice, setAdvice] = useState<PriceAdvice | null>(null)
  const wrongLive = useMemo(() => (items || []).filter((i) => {
    const now = ours?.[i.id], v = verdictOf(now, i)
    return !!v && v.tone !== "green" && !!now && "price" in now && now.price.status === "live"
  }).map((i) => i.id).join(" "), [items, ours])
  useEffect(() => {
    if (!wrongLive) return
    fetch("/api/price-suggestions", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => {
      if (Array.isArray(j?.suggestions) && Array.isArray(j.on_ladder)) setAdvice({ suggestions: j.suggestions, on_ladder: j.on_ladder, not_ready: j.not_ready })
    }).catch(() => {}) // not read: no line, never a guess
  }, [wrongLive])

  // silent = live reload: a failed read keeps the list and shows no message (audit, 22 Dec 2026)
  const load = useCallback((silent = false) =>
    fetch("/api/quotations", { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (j.error) { if (silent) return; setMsg({ tone: "error", text: j.error }); setItems([]); return }
      setItems(j.items || []); setRole(j.role); setRateError(j.rate_error || null); setSheetUrl(j.sheet_url || null); setUsadropSync(j.usadrop_sync || null)
    }).catch((e) => { if (silent) return; setMsg({ tone: "error", text: String(e) }); setItems([]) }), [])
  useEffect(() => { load() }, [load])
  // Not while a price is being typed. The live products (reloadHeavy) less often; the Live tab reads its own.
  useLiveReload((reason) => (isUserEditing() ? undefined : Promise.all([load(true), ...(tab !== "live" && reloadHeavy(reason) ? [loadLive(true), tab === "new" && role && role !== "supplier" ? loadOurs(true) : null] : [])])))

  const post = async (body: Record<string, unknown>, label: string) => {
    setBusy(label); setMsg(null)
    try {
      const r = await fetch("/api/quotations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      return j
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }); return null } finally { setBusy("") }
  }
  const added = (j: { added?: string[]; problems?: string[] } | null) => {
    if (!j) return
    setMsg({ tone: j.problems?.length ? "info" : "success", text: `Added ${j.added?.length || 0} product${j.added?.length === 1 ? "" : "s"}.${j.problems?.length ? ` Not added: ${j.problems.join(" · ")}` : ""}` })
    load()
  }

  const owner = role === "owner"
  const supplier = role === "supplier"
  const list = useMemo(() => (items || []).filter((i) => (store === "All" || i.store === store) && (status === "All" || i.status === status)), [items, store, status])
  const waiting = (items || []).filter((i) => i.status === "waiting").length
  const quoted = (items || []).filter((i) => i.status === "quoted").length
  const noStock = (items || []).filter((i) => i.status === "no_stock").length
  // What USAdrop still has to quote: live products without a price first, then the new listings (owner, 24 Dec 2026)
  const todo = useMemo(() => (items && liveAll ? toQuote(liveAll, items) : null), [items, liveAll])
  const todoN = todo ? todo.live.length + todo.fresh.length : 0
  // The menu shows this same number while the page is open (31 Dec 2026). role = the list was really read
  useEffect(() => { if (todo && role) window.dispatchEvent(new CustomEvent("quotations-count", { detail: todoN })) }, [todo, todoN, role])
  // USAdrop sees New listings on "Waiting for quote" first (Celine, 18 Dec 2026: the 77 waiting were the part they quote)
  useEffect(() => { if (supplier && tab === "new") setStatus("waiting") }, [supplier, tab])

  return (
    <PageShell
      title="Ready for Quotation"
      breadcrumb="Supply Chain → Ready for Quotation"
      description={supplier
        ? "To quote: everything we need a price for, in the order to quote it: first the products already on our stores without a price from you, then the new listings. Download Excel, fill it in and import it here, or fill in the prices on the page. Per product, please fill in the price per item including shipping (USD; different prices per variant = the highest) to the country shown, and if you can, the price to our other countries (US, UK, IE, AU), and tick whether it's in stock, then click Save quote."
        : "Products for the next listing batches, quoted by USAdrop before they're listed (coach Kevin). The quote sets the sale price at 30% COGS and the compare-at (the source's % off, max 70%). A listing can go into Shopify as a draft before it's quoted, at the competitor's price; once quoted, the quote is its COGS and Resync USAdrop quotes (Product Importer) puts the quote price on the draft. It may go live before the quote (at the competitor's price); Check all quotes on Product Launch then sets the quote price, also on the live product. Not in stock never goes live. Live products: every published product of the USAdrop stores, so all of them get a quote over time; a quote there becomes the product's USAdrop price at once. USAdrop quotes from the To quote list: live products without a USAdrop price first (most sales, then most ad spend), then the new listings. They download the Excel, fill it in and import it here, or fill in the prices on the page. Send to USAdrop posts it in Slack with a link to that list (also by itself, once a day at most, when there is something new)."}
      // Tiles are numbers only (owner, 17 Dec 2026): the status filter is in the filter row; "Waiting for quote" is left
      // out because the New listings tab already shows that count
      stats={tab !== "new" ? undefined : [
        { label: "Quoted · in stock", value: String(quoted) },
        { label: "Not in stock", value: String(noStock) },
      ]}
      // one place: Add from Listing Workflow fills the New listings list, so it sits right above that list (owner, 17 Dec 2026)
      actions={owner ? (
        <div className="flex flex-wrap gap-2">
          {sheetUrl && <a href={sheetUrl} target="_blank" rel="noreferrer" className="text-[12px] underline self-center" style={{ color: "#7dd3fc" }}>USAdrop&apos;s sheet ↗</a>}
          <Button size="sm" disabled={!!busy} onClick={async () => {
            // USAdrop quotes in their Google Sheet (17 Dec 2026): their answers become the quotes here
            const j = await post({ action: "sheet_import" }, "sheet")
            if (j) {
              const n = (j.quoted?.length || 0) + (j.no_stock?.length || 0) + (j.live?.length || 0) + (j.countries?.length || 0)
              setMsg({ tone: j.problems?.length || j.cogs_error ? "info" : "success", text: `USAdrop's sheet: ${j.rows} rows read, ${n} new answer${n === 1 ? "" : "s"}${j.quoted?.length ? ` · quoted: ${j.quoted.join(", ")}` : ""}${j.countries?.length ? ` · prices to other countries: ${j.countries.join(", ")}` : ""}${j.no_stock?.length ? ` · not in stock: ${j.no_stock.join(", ")}` : ""}${j.live?.length ? ` · live products: ${j.live.join(", ")}` : ""}${j.cogs ? ` · ${j.cogs} product${j.cogs === 1 ? "" : "s"} in Shopify got the quote as COGS` : ""}.${j.problems?.length ? ` Not read: ${j.problems.join(" · ")}` : ""}${j.cogs_error ? ` Cost not updated: ${j.cogs_error}.` : ""}` })
              load()
            }
          }}>{busy === "sheet" ? "Reading…" : "Read USAdrop's sheet"}</Button>
          <Button size="sm" disabled={!!busy || !usadropSync?.login} title={usadropSync?.login
            ? `USAdrop's orders (quotes, paid) are read every 2 hours${usadropSync.last ? `; last: ${new Date(usadropSync.last.ran_at).toLocaleString("en-GB", { timeZone: "Europe/Amsterdam", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}${usadropSync.last.ok ? "" : ` (${usadropSync.last.error || usadropSync.last.skipped})`}` : ""}`
            : "Add USADROP_EMAIL and USADROP_PASSWORD in Vercel first"} onClick={async () => {
            // USAdrop's own order data (owner, 17 Dec 2026): quotes and paid status, read with the owner's USAdrop login
            const j = await post({ action: "usadrop_orders" }, "orders")
            if (j) {
              setMsg({ tone: j.problems?.length ? "info" : "success", text: `USAdrop: ${j.read} orders read, ${j.quoted} quoted, ${j.saved} new or changed saved${j.paid ? `, ${j.paid} marked paid` : ""}${j.prices ? `, ${j.prices} new product price${j.prices === 1 ? "" : "s"}` : ""}.${j.problems?.length ? ` Not used: ${j.problems.join(" · ")}` : ""}` })
              load()
            }
          }}>{busy === "orders" ? "Syncing…" : "Sync USAdrop orders"}</Button>
          <Button size="sm" variant="primary" disabled={!!busy || !todoN} onClick={async () => {
            if (!todo || !window.confirm(`Post "${todoN} products ready for quotation, please quote them from top to bottom" in Slack #usadrop-price-deductions, with a link to the To quote list?\n\n1. The ${todo.live.length} live products without a USAdrop price (best sellers on top)\n2. Then the ${todo.fresh.length} new listings`)) return
            const j = await post({ action: "alert" }, "alert")
            if (j) { setMsg({ tone: j.sheet?.error ? "info" : "success", text: `Posted in Slack: ${j.posted} products ready for quotation.${j.sheet?.added ? ` ${j.sheet.added} row${j.sheet.added === 1 ? "" : "s"} added to USAdrop's sheet.` : ""}${j.sheet?.error ? ` ${j.sheet.error}.` : ""}` }); load() }
          }}>{busy === "alert" ? "Posting…" : `Send ${todoN || ""} to USAdrop in Slack`}</Button>
        </div>
      ) : undefined}
    >
      <ResearchFlow />
      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}
      {/* Row 1: tabs on the left, the tool for both lists (Import filled-in Excel) on the right */}
      <div className="flex flex-wrap items-center gap-3 mb-4">
        <SlidingTabs label="Ready for Quotation" value={tab} onChange={(k) => { setTab(k); setStatus("All"); setStore("All") }} tabs={[{ value: "quote", label: "To quote", count: todo ? todoN : undefined, title: "Everything USAdrop still has to quote, in order: live products without a price first, then the new listings. A product that is a draft again isn't asked" }, { value: "live", label: "Live products", count: liveAll ? liveNeeds : undefined, title: "Live products that still need a USAdrop price" }, { value: "new", label: "New listings", count: waiting, title: "New listings waiting for a quote" }]} />
        <span className="ml-auto" aria-hidden />
        {(owner || supplier) && <ExcelImport setMsg={setMsg} onSaved={() => { load(); setVer((v) => v + 1) }} />}
      </div>
      {tab === "live" ? <LiveTab role={role} setMsg={setMsg} ver={ver} onRead={onLiveRead} />
        : tab === "quote" ? <ToQuoteTab q={todo} errors={liveErrors} store={store} setStore={setStore} supplier={supplier} onSaved={(text, err, warn) => { setMsg({ tone: err ? "error" : warn ? "info" : "success", text }); if (!err) { load(); setVer((v) => v + 1) } }} /> : <>
      {!supplier && tab === "new" && oursError && <Notice tone="warning">Our prices couldn&apos;t all be read from Shopify: {oursError}</Notice>}
      {owner && rateError && <Notice tone="warning">Sale prices can&apos;t be worked out right now: {rateError}. No fallback rate is used.</Notice>}

      {owner && (
        <Panel title="Add products for quotation" sub="Paste the product links you want to list (one per line). The photo, variants and the source's price and compare-at are read from the link." className="mb-4">
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2 text-[13px]">Store <PillSelect value={addStore} onChange={setAddStore} options={STORES.map((s) => ({ value: s, label: s }))} /></div>
            <textarea value={urls} onChange={(e) => setUrls(e.target.value)} rows={4} placeholder="https://competitor.com/products/…" className="w-full px-3 py-2 rounded-xl text-[13px]" style={input} />
            <div><Button size="sm" variant="primary" disabled={!!busy || !urls.trim()} onClick={async () => { const j = await post({ action: "add", store: addStore, urls }, "add"); if (j) setUrls(""); added(j) }}>{busy === "add" ? "Adding…" : "Add to the list"}</Button></div>
          </div>
        </Panel>
      )}

      <FilterBar right={<>
        {owner && <Button size="sm" disabled={!!busy} onClick={async () => added(await post({ action: "sync" }, "sync"))}>{busy === "sync" ? "Adding…" : "Add from Listing Workflow"}</Button>}
        <Button size="sm" disabled={!list.length} title={`${DL_TIP}. Only the new listings in the list below`} onClick={() => downloadNew(list, store)}>Download Excel ({list.length})</Button>
      </>}>
        <PillSelect value={store} onChange={setStore} options={[{ value: "All", label: "All stores" }, ...STORES.map((s) => ({ value: s, label: s }))]} />
        <PillSelect value={status} onChange={setStatus} options={[{ value: "All", label: "All" }, { value: "waiting", label: "Waiting for quote" }, { value: "quoted", label: "Quoted · in stock" }, { value: "no_stock", label: "Not in stock" }]} />
      </FilterBar>

      {!items ? <Loading /> : !list.length ? (
        <EmptyState title={items.length ? "Nothing with these filters" : "No new listings to quote right now"}>
          {owner ? "Paste product links above, or add the products from the Listing Workflow." : "New products will show up here."}
          {(liveNeeds > 0 || supplier) && (
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              {items.length > 0 && (status !== "All" || store !== "All") && <Button size="sm" onClick={() => { setStatus("All"); setStore("All") }}>Show all new listings</Button>}
              <Button size="sm" variant="primary" onClick={() => { setTab("live"); setStatus("All"); setStore("All") }}>{liveNeeds ? `Open Live products: ${liveNeeds} need a quote` : "Open Live products"}</Button>
            </div>
          )}
        </EmptyState>
      ) : (
        <Panel pad={false}>
          <div className="overflow-x-auto">
            <table className="w-full table-tight">
              <thead><tr>
                <th className={TH + " text-left"}>Product</th>
                <th className={TH + " text-left"}>Ship to</th>
                <th className={TH + " text-left"}>Status</th>
                <th className={TH + " text-left"}>{supplier ? "Your quote (per item, incl. shipping)" : "USAdrop quote"}</th>
                {!supplier && <th className={TH + " text-right"} title="What the product costs in our store right now, read from Shopify">Our price now</th>}
                {!supplier && <th className={TH + " text-right"} title="The price USAdrop's quote gives: 30% COGS, ending in 4.95 or 9.95">Price it should be</th>}
                {!supplier && <th className={TH + " text-right"}>Compare-at</th>}
                {owner && <th className={TH}></th>}
              </tr></thead>
              <tbody>
                {list.map((it) => (
                  <tr key={it.id} style={ROW_BORDER}>
                    <td className={TD}>
                      <div className="flex items-center gap-3 min-w-[210px]">
                        {it.image ? <img src={it.image} alt="" className="w-12 h-12 rounded-lg object-cover flex-shrink-0" /> : <div className="w-12 h-12 rounded-lg flex-shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />}
                        <div className="min-w-0">
                          <a href={it.source_url} target="_blank" rel="noreferrer" className="font-medium hover:underline line-clamp-2">{it.title}</a>
                          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-muted)" }}>
                            {it.variants.length ? `${it.variants.length} variant${it.variants.length === 1 ? "" : "s"}: ${it.variants.slice(0, 6).join(", ")}${it.variants.length > 6 ? "…" : ""}` : "One variant"} · added {day(it.added_at)}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className={TD + " font-semibold whitespace-nowrap"}>{SHIP_TO[it.store]}<div className="text-[11px] font-normal" style={{ color: "var(--text-muted)" }}>{storeLabel(it.store)}</div></td>
                    <td className={TD}>
                      <Badge tone={STATUS[it.status].tone}>{STATUS[it.status].label}</Badge>
                      {it.quoted_at && <div className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>{it.quoted_by ? `${it.quoted_by}, ` : ""}{day(it.quoted_at)}</div>}
                      {owner && it.status === "waiting" && <div className="text-[11px] mt-1" style={{ color: "var(--text-muted)" }}>{it.alerted_at ? `Sent to USAdrop ${day(it.alerted_at)}` : "Not sent to USAdrop yet"}</div>}
                    </td>
                    <td className={TD}>
                      <QuoteCell key={`${it.id}|${it.quoted_at || ""}|${it.unit_usd ?? ""}|${it.status}|${JSON.stringify(it.prices || {})}`} country={SHIP_TO[it.store]} prices0={it.prices} title={it.title} unit0={it.unit_usd} stock0={it.in_stock} note0={it.supplier_note} extra0={{ size_chart: it.size_chart, photos: it.photos, chart_images: it.chart_images }} open={it.status === "waiting"} payload={{ action: "quote", id: it.id }} onSaved={(text, err, warn) => { setMsg({ tone: err ? "error" : warn ? "info" : "success", text }); if (!err) load() }} />
                    </td>
                    {!supplier && <td className={TD + " text-right whitespace-nowrap"}><OurPriceCell now={ours?.[it.id] || (ours && oursError ? { note: "Not read", unread: true } : null)} item={it} product={products[it.id]} advice={advice} /></td>}
                    {!supplier && (
                      <td className={TD + " text-right whitespace-nowrap"}>
                        {it.pricing && it.status === "quoted" ? (
                          <>
                            <div className="font-semibold">{money(it.pricing.sale, it.pricing.currency)}</div>
                            <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>COGS {money(it.pricing.cogs, it.pricing.currency)} = {it.pricing.cogs_pct}%</div>
                          </>
                        ) : <span style={{ color: "var(--text-muted)" }}>{it.status === "no_stock" ? "Don't list" : "After the quote"}</span>}
                      </td>
                    )}
                    {!supplier && (
                      <td className={TD + " text-right whitespace-nowrap"}>
                        {it.pricing && it.status === "quoted" ? (it.pricing.compare_at ? (
                          <>
                            <div>{money(it.pricing.compare_at, it.pricing.currency)}</div>
                            <div className="text-[11px]" style={{ color: "var(--text-muted)" }}>{it.pricing.off_pct}% off, like the source</div>
                          </>
                        ) : <span className="text-[12px]" style={{ color: "var(--text-muted)" }}>None (source has no sale)</span>) : "–"}
                      </td>
                    )}
                    {owner && (
                      <td className={TD}>
                        <button type="button" className="row-icon" data-danger title="Take it off the quotation list" aria-label="Remove" disabled={!!busy} onClick={async () => {
                          if (!window.confirm(`Take "${it.title}" off the quotation list?`)) return
                          const j = await post({ action: "remove", id: it.id }, "remove")
                          if (j) { if (j.sheet_error) setMsg({ tone: "error", text: j.sheet_error }); load() }
                        }}><LineIcon name="trash" /></button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Panel>
      )}

      </>}
      {owner && tab === "new" && <More label="How the prices are set" className="mt-3"><div>Our price now = what Shopify has at this moment: green = right (COGS 28-32%), red = too low, amber = too high. A wrong price goes to Product Actions by itself. Price it should be = USAdrop&apos;s price per item ÷ 0.30 in the store&apos;s currency at today&apos;s ECB rate, .95 ending; one price on every variant. Compare-at keeps the source product&apos;s % off (max 70% off). When the Listing Workflow makes the draft, the quote also becomes the product&apos;s USAdrop price for COGS.</div></More>}
    </PageShell>
  )
}
