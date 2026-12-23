// Daily PRICES list (server only). Owner, 13 Dec 2026: "use it exact same" as Arthur & Bryan (YouTube "How I Turned Claude
// Into My Dropshipping Assistant"): every morning one list per store of every product we sell whose quotation is too high,
// so the supplier can say "this I can change, this I can't because …" (3:04–4:13), plus "quotation needed": every item that
// sold 5+ times in the last 7 days without a quotation (5:32–6:08).
// Threshold: the owner's own rule (COGS 28–32%, aim 30%: google-price-rules) → flagged above 32%. The video uses 35%.
// Costs: Google stores = USAdrop's quote only (owner rule, never an estimate); Lumé = ShipGoods' billed cost (supplier-data).
// Sale price: the live store. Currency: today's ECB rate; no rate = the product is skipped, never guessed.
// Each product is one "cost" case = one line "P57 · Wool Coat · Walsh & Farley – …" in the daily list (slack-lists.ts).
import { STOPPED_STORES } from "./constants"
import { STORE_CURRENCY } from "./currency"
import { LIVE_STORES, fetchLiveProducts, usdRates } from "./product-quotes"
import { fetchUsadropQuotes, usadropQuoteForHandle, usadropProductUnits } from "./usadrop-cogs"
import { loadUsadropSwitch, hasSwitched } from "./usadrop-switch"
import { cogsHighProducts, type IssueInput } from "./issue-todos"
import { openCase, patchCase, openCases, getCase, type Supplier } from "./slack-cases"
import { loadQuotes, saveQuoteChanges, quoteBase } from "./product-quotes"
import { slackPaused, postText } from "./coach-report"
import { channelId } from "./slack-channels"
import { getServiceClient } from "./supabase"
import { loadUsadropPrices, clearUsadropPrices } from "./usadrop-prices"
import { revalidateTag } from "next/cache"
import { NextRequest } from "next/server"
import { kickPnl } from "./pnl-refresh"
import { isNewQuote } from "./sale-cap"
import { dropDeletedQuotes } from "./deleted-quotes"
import { addToQuoteSheet, importSheetQuotes, QUOTE_SHEET_URL, STORE_COUNTRY, type SheetImport } from "./usadrop-quote-sheet"
import { liveQuoteRows, soldNeedingQuote } from "./live-quote-rows"
import { oldQuoteFor, oldTotalUsd, oldQuoteText } from "./shipgoods-old-quotes"
import { costCaseChecked } from "./supplier-guards"

export const COST_LIMIT_PCT = 32
const TARGET = 0.30
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)
const sym = (c: string) => (c === "GBP" ? "£" : c === "EUR" ? "€" : c === "AUD" ? "A$" : "$")
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ")
const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const brand = (s: string) => BRAND[s] || s

// A closed line comes back (fix 13 Dec 2026: before, a closed case was never opened again):
// closed by the run itself (price fell under the limit, quotation came in, sheet updated) = back as soon as it's over again;
// closed by Keano (keep / raise our price / drop) = quiet for 30 days, then checked again.
const QUIET_DAYS = 30
const AUTO_NOTE = /^(cost share now|price is in|sheet updated)/
type Want = { key: string; supplier: Supplier; store: string; title: string; mode: "high" | "quote" | "shipgoods"; fields: { k: string; v: string }[]; pct?: number }

export async function syncCostCases(origin: string, headers: Record<string, string>): Promise<{ high: number; quote: number; closed: number; alert?: { posted: boolean; why: string } | null; sheet?: SheetImport | null; errors: string[] }> {
  const errors: string[] = []
  // USAdrop quotes in their Google Sheet now (17 Dec 2026): their new answers first, so quoted products drop off the alert
  const sheetIn = await importSheetQuotes().catch((e) => { errors.push(`USAdrop's sheet: ${e instanceof Error ? e.message : String(e)}`); return null })
  if (sheetIn?.problems.length) errors.push(...sheetIn.problems.slice(0, 20).map((p) => `USAdrop's sheet ${p}`))
  if (sheetIn?.cogs_error) errors.push(`USAdrop's sheet: quotes saved, listing costs not updated: ${sheetIn.cogs_error}`)
  // Deleted products leave Ready for Quotation and the sheet before new rows go in (owner, 22 Dec 2026)
  const dropped = await dropDeletedQuotes({ answersRead: !!sheetIn }).catch((e) => { errors.push(`Deleted products on Ready for Quotation: ${e instanceof Error ? e.message : String(e)}`); return null })
  if (dropped?.sheet_error) errors.push(dropped.sheet_error)
  // New quotes reach COGS, price rules and Product Actions now, the same as the "Import sheet" button (quotations route).
  // Audit, 20 Dec 2026: the 2-hourly import left them waiting for the caches to run out, and the price list read just
  // below could still be its 60-second copy from before the import.
  if (sheetIn && (sheetIn.quoted.length || sheetIn.no_stock.length)) try { revalidateTag("price-suggestions") } catch { /* outside a request */ }
  if (sheetIn && (sheetIn.cogs || sheetIn.live.length)) {
    clearUsadropPrices()
    try { revalidateTag("product-catalog"); revalidateTag("price-suggestions") } catch { /* outside a request */ }
    await kickPnl(new NextRequest(origin)).catch(() => null)
  }
  // Products with a USAdrop price already (quote, order quote, invoice or agreed) never count as "no price yet"
  const priced = await loadUsadropPrices().catch(() => null)
  const pricedMap = priced && !priced.error ? priced.map : null
  const want = new Map<string, Want>()
  const sheet = new Map<string, number>() // key → USAdrop quotation-sheet price now
  const urgent: Urgent[] = [] // sold 5+ in 7 days, no USAdrop price: goes to Kevin's quotation flow, not to this list
  const sw = await loadUsadropSwitch()
  const rates = await usdRates().catch((e) => { errors.push(`ECB rates: ${e instanceof Error ? e.message : String(e)}`); return null })
  const [sold30, sold7] = await Promise.all([
    usadropProductUnits(day(Date.now() - 30 * 86400000), day(Date.now())).catch((e) => { errors.push(`USAdrop units: ${e instanceof Error ? e.message : String(e)}`); return null }),
    usadropProductUnits(day(Date.now() - 7 * 86400000), day(Date.now())).catch(() => null),
  ])
  // Stores that couldn't be (fully) read this run: their open cases stay open (audit, 22 Dec 2026)
  const unread = new Set<string>(sold30?.failed || [])
  if (sold30) errors.push(...sold30.errors.map((e) => `USAdrop units: ${e}`))
  const quotes = await fetchUsadropQuotes().catch((e) => { errors.push(`USAdrop quotes: ${e instanceof Error ? e.message : String(e)}`); return null })

  // ---- Google stores (USAdrop) ----
  for (const store of Object.keys(LIVE_STORES)) {
    if (STOPPED_STORES[store] || !hasSwitched(sw, store)) continue
    const sold = new Map((sold30?.products || []).filter((p) => p.store === store).map((p) => [norm(p.title), p]))
    const week = new Map((sold7?.products || []).filter((p) => p.store === store).map((p) => [norm(p.title), p]))
    if (!sold.size) continue
    const { products, error } = await fetchLiveProducts(store)
    if (error) { errors.push(error); unread.add(store) }
    const cur = STORE_CURRENCY[store] || "USD"
    const rate = cur === "USD" ? 1 : rates ? (rates as unknown as Record<string, number>)[cur] : null
    if (!rate) unread.add(store) // no exchange rate: no cost share to judge
    for (const lp of products) {
      const s = sold.get(norm(lp.title))
      if (!s) continue // only products we're selling (last 30 days)
      const handle = lp.url.split("/products/")[1]
      const sheetUnit = quotes ? usadropQuoteForHandle(quotes, store, handle) : null
      if (sheetUnit != null) sheet.set(`${store}|${lp.title}`, sheetUnit)
      // Owner, 18 Dec 2026 ("Only new quotes get repriced"): the product's locked USAdrop price, the same one the price
      // rules use (quote, quote list, invoice or agreed), else the quotation sheet's. Before, only the sheet was read, so
      // 11 of W&F/S&A's 34 sellers over 32% were on this list.
      const row = priced && !priced.error ? priced.rows.find((r) => r.store === store && r.product_id === String(lp.id) && r.price_usd > 0) : undefined
      const unit = row?.price_usd ?? sheetUnit
      const w = week.get(norm(lp.title))
      if (unit == null) {
        // No USAdrop price yet. Coach Kevin (12 Dec 2026): quotes go through Ready for Quotation on the dashboard with an
        // automatic tagged alert in #usadrop-quotations. The video's "5+ sold in 7 days" only makes it urgent in that alert.
        // Fix 17 Dec 2026: only products without a saved USAdrop price (the alert listed 10 that had one). Prices not
        // readable = no urgent list (never a guess).
        if (w && w.qty >= 5 && pricedMap && !pricedMap.has(`${store}|${lp.id}`)) urgent.push({ key: `${store}|${lp.title}`, store, title: lp.title, qty: w.qty, url: lp.url })
        continue
      }
      if (!rate || !(lp.price > 0)) continue
      // A first USAdrop price from 18 Dec 2026 on: our own price goes to 28-32% (Product Actions), USAdrop isn't asked
      if (isNewQuote(row)) continue
      const pct = Math.round(((unit * rate) / lp.price) * 100)
      if (pct <= COST_LIMIT_PCT) continue
      const target = Math.floor(((lp.price * TARGET) / rate) * 100) / 100
      want.set(`${store}|${lp.title}`, { key: `${store}|${lp.title}`, supplier: "usadrop", store, title: lp.title, mode: "high", pct, fields: [
        { k: "Mode", v: "high" }, { k: "We pay", v: `$${unit.toFixed(2)}` }, { k: "Sells for", v: `${sym(cur)}${lp.price.toFixed(2)}` }, { k: "Cost share", v: `${pct}%` },
        { k: "Needs", v: `$${target.toFixed(2)} or less` }, { k: "Sold", v: `${s.qty} in the last 30 days` }, { k: "Link", v: lp.url }, { k: "Product ID", v: String(lp.id) },
      ] })
    }
  }

  // ---- USAdrop quoted more than ShipGoods did (owner, 14 Dec 2026) ----
  // Every live product with a USAdrop price (quote, billed or agreed, the same price as the Quotations page) that ShipGoods
  // quoted lower in its old quotation sheet (shipgoods-old-quotes.ts). ShipGoods' price + EU fee at today's ECB rate.
  // A product that is also "Cost too high" gets the ShipGoods line on that same case (one line per product).
  const up = await loadUsadropPrices().catch((e) => { errors.push(`USAdrop prices: ${e instanceof Error ? e.message : String(e)}`); return null })
  const upOk = !!up && !up.error
  if (up?.error) errors.push(`USAdrop prices: ${up.error}`)
  if (upOk) {
    const byId = new Map(up!.rows.map((r) => [`${r.store}|${r.product_id}`, r.price_usd]))
    for (const store of Object.keys(LIVE_STORES)) {
      if (STOPPED_STORES[store] || !hasSwitched(sw, store)) continue
      const { products, error } = await fetchLiveProducts(store)
      if (error) { errors.push(error); unread.add(store); continue }
      for (const lp of products) {
        const unit = byId.get(`${store}|${lp.id}`)
        const old = oldQuoteFor(store, lp.url)
        if (unit == null || !old) continue
        const total = oldTotalUsd(old, rates ? rates.EUR : null)
        if (total == null || unit <= total + 0.005) continue
        const key = `${store}|${lp.title}`
        sheet.set(key, unit)
        // Owner, 14 Dec 2026: never name ShipGoods in Slack ("our old supplier"). The field key stays internal; Slack shows
        // it as "Our old supplier quoted" (slack-cases.ts render, slack-lists.ts).
        const sgFields = [{ k: "ShipGoods quoted", v: oldQuoteText(old, total) }]
        const have = want.get(key)
        if (have) { have.fields.splice(have.fields.length - 1, 0, ...sgFields); continue }
        want.set(key, { key, supplier: "usadrop", store, title: lp.title, mode: "shipgoods", pct: 0, fields: [
          { k: "Mode", v: "shipgoods" }, { k: "We pay", v: `$${unit.toFixed(2)}` }, ...sgFields,
          { k: "Needs", v: `$${total.toFixed(2)} or less` }, { k: "Link", v: lp.url }, { k: "Product ID", v: String(lp.id) },
        ] })
      }
    }
  }

  // ---- Lumé and other ShipGoods stores: ShipGoods' billed cost (supplier-data) ----
  let shipgoodsOk = false // only after a fresh answer: a failed or old one can't close a case (audit, 22 Dec 2026)
  try {
    const res = await fetch(`${origin}/api/supplier-data`, { headers, cache: "no-store" })
    const j = (await res.json().catch(() => null)) as (NonNullable<IssueInput["supplier"]> & { stale?: boolean; error?: string }) | null
    if (!res.ok || !j) throw new Error(j?.error || `supplier-data HTTP ${res.status}`)
    if (!j.stale) {
      for (const p of cogsHighProducts(j.products || [])) {
        if (STOPPED_STORES[p.store] || hasSwitched(sw, p.store) || p.cost == null) continue
        const top = p.variants[0]
        const sale = top.sale_price
        want.set(`${p.store}|${p.title}`, { key: `${p.store}|${p.title}`, supplier: "shipgoods", store: p.store, title: p.title, mode: "high", pct: p.pct, fields: [
          { k: "Mode", v: "high" }, { k: "We pay", v: `$${p.cost.toFixed(2)}` }, ...(sale != null ? [{ k: "Sells for", v: `${sym(top.sale_currency || "USD")}${sale.toFixed(2)}` }] : []),
          { k: "Cost share", v: `${p.pct}%` }, ...(p.cost30 != null ? [{ k: "Needs", v: `$${p.cost30.toFixed(2)} or less` }] : []),
        ] })
      }
      shipgoodsOk = true
    }
  } catch (e) { errors.push(`ShipGoods costs: ${e instanceof Error ? e.message : String(e)}`) }

  // ---- Open / refresh / close ----
  let high = 0, quote = 0, closed = 0
  for (const w of Array.from(want.values()).sort((a, b) => (b.pct || 0) - (a.pct || 0))) {
    try {
      const prev = await getCase("cost", w.key)
      if (prev?.closed_at) {
        const days = (Date.now() - Date.parse(prev.closed_at)) / 86400000
        if (!AUTO_NOTE.test(String(prev.data.note || "")) && days < QUIET_DAYS) continue
        await patchCase(prev, { status: "waiting_supplier", fields: w.fields, data: { offer: undefined }, note: "back on the list", log: `back on the list (${w.mode === "quote" ? "still no quotation" : w.mode === "shipgoods" ? "still above the old supplier's quote" : `COGS ${w.pct}%`})` })
        if (w.mode === "quote") quote++; else high++
        continue
      }
      await openCase({ kind: "cost", key: w.key, supplier: w.supplier, store: w.store, product: w.title, title: `${w.title.slice(0, 120)} (${brand(w.store)}) — ${w.mode === "quote" ? "Quotation needed" : w.mode === "shipgoods" ? "Old supplier quoted less" : "Cost too high"}`, fields: w.fields })
      if (w.mode === "quote") quote++; else high++
    } catch (e) { errors.push(`${w.title}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // Only close what we could check this run (a source that failed keeps its cases open)
  const usadropOk = !!sold30 && !!quotes
  // Quotation lines from before (13 Dec): they live in Kevin's quotation flow now
  for (const c of await openCases(["cost"])) {
    if (c.fields.some((f) => f.k === "Mode" && f.v === "quote") && c.status === "waiting_supplier") { await patchCase(c, { status: "resolved", note: "moved to Ready for Quotation (#usadrop-quotations)" }); closed++ }
  }
  const alert = usadropOk ? await quotationAlert(origin, urgent).catch((e) => { errors.push(`Quotation alert: ${e instanceof Error ? e.message : String(e)}`); return null }) : null
  for (const c of await openCases(["cost"])) {
    // Accepted: done once USAdrop's quotation sheet shows the agreed price (or lower)
    const agreed = Number((c.fields.find((f) => f.k === "Agreed")?.v || "").replace(/[^0-9.]/g, ""))
    if (agreed > 0 && c.status === "waiting_supplier" && usadropOk && sheet.has(c.key) && sheet.get(c.key)! <= agreed + 0.005) {
      await patchCase(c, { status: "resolved", note: `sheet updated: $${sheet.get(c.key)!.toFixed(2)}` }); closed++; continue
    }
    if (agreed > 0) continue
    if (want.has(c.key)) continue
    const mode = c.fields.find((f) => f.k === "Mode")?.v
    if (!costCaseChecked({ supplier: c.supplier, store: c.store, mode }, { usadropOk, pricesOk: upOk && !!pricedMap, ratesOk: !!rates, shipgoodsOk, unread })) continue
    if (c.status !== "waiting_supplier") continue // an offer / answer waits for Keano
    await patchCase(c, { status: "resolved", note: mode === "quote" ? "price is in" : mode === "shipgoods" ? "price is in line with the old supplier's quote" : `cost share now ${COST_LIMIT_PCT}% or less` })
    closed++
  }
  return { high, quote: urgent.length, closed, alert, sheet: sheetIn, errors }
}

// ---- Coach Kevin's quotation alert, automatic (12 Dec 2026: "extra channel in slack met een automatic alert en dat ze
// getagd worden: 20 products ready for quotation in dashboard, check the list") ----
// Since 17 Dec 2026 USAdrop quotes only in their Google Sheet (Becky: "pls add product links and country in the sheet, we
// will check everyday"; owner: "they want only to quote there and not in our dashboard"): the products go into the sheet
// first (date, link, country) and the alert links to the sheet. Rows the dashboard can't add are listed in the message.
// Posts at most once a day, and only when there is something new: new listings waiting for a quote that were never
// alerted, or a best seller (5+ sold in 7 days) without a USAdrop price that wasn't in an earlier alert. Respects the
// pause switch. force (the owner's button): posts now with the latest best-seller list. Plain text, tags SLACK_QUOTATION_MENTION.
type Urgent = { key: string; store: string; title: string; qty: number; url?: string }
const ALERT_KV = "quote-alert"
const URGENT_KV = "quote-urgent"
export async function latestUrgent(): Promise<Urgent[]> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", URGENT_KV).maybeSingle()
  return ((data?.result as { urgent?: Urgent[] } | null)?.urgent || []) as Urgent[]
}
export async function quotationAlert(origin: string, urgent: Urgent[], force = false): Promise<{ posted: boolean; why: string; total?: number; sheet?: { added: number; error?: string } }> {
  void origin
  const db = getServiceClient()
  if (!force) await db.from("sync_status").upsert({ key: URGENT_KV, ran_at: new Date().toISOString(), ok: true, result: { urgent } }, { onConflict: "key" })
  if (!force && await slackPaused()) return { posted: false, why: "paused" }
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" })
  // Not readable = we don't know if it already went out today: nothing now, the next run tries again (audit, 22 Dec 2026)
  const { data: alertRow, error: alertErr } = await db.from("sync_status").select("result").eq("key", ALERT_KV).maybeSingle()
  if (alertErr) return { posted: false, why: "could not check if it already went out today" }
  const st = (alertRow?.result || {}) as { date?: string; keys?: string[] }
  const items = await loadQuotes()
  const base = quoteBase(items) // the save writes only alerted_at (audit, 20 Dec 2026: the sheet and Slack are slow)
  const waiting = items.filter((q) => q.status === "waiting")
  const fresh = waiting.filter((q) => !q.alerted_at)
  const seen = new Set(st.keys || [])
  const newUrgent = urgent.filter((u) => !seen.has(u.key))
  // Live products that sold in the last 30 days and have no USAdrop price: after the new listings (owner, 17 Dec 2026:
  // "also add these to the need quote … but first the new listings have prio"). Most sales first.
  const sold = soldNeedingQuote((await liveQuoteRows("owner").catch(() => ({ rows: [] }))).rows)
  const liveKey = (r: { store: string; id: string }) => `live:${r.store}|${r.id}`
  const newSold = sold.filter((r) => !seen.has(liveKey(r)))
  // Into USAdrop's sheet, in this order: every new listing waiting for a quote, then the live products that sold (most
  // sales first), then any other best seller without a price. On EVERY run (every 2 hours), not only with the day's
  // Slack post (owner, 17 Dec 2026: listings made after the morning post, and the sold live products added that day,
  // waited until the next morning). Only rows not in the sheet yet are added.
  const want = [
    ...waiting.map((q) => ({ link: q.source_url, country: STORE_COUNTRY[q.store] })),
    ...sold.map((r) => ({ link: r.url, country: STORE_COUNTRY[r.store] })),
    ...urgent.filter((u) => u.url).map((u) => ({ link: u.url!, country: STORE_COUNTRY[u.store] })),
  ].filter((x) => x.link && x.country)
  const sheet = want.length
    ? await addToQuoteSheet(want).catch((e) => ({ added: 0, missing: want, error: `USAdrop's sheet: ${e instanceof Error ? e.message : String(e)}` }))
    : { added: 0, missing: [] as typeof want }
  const sheetOut = { added: sheet.added, ...("error" in sheet && sheet.error ? { error: sheet.error } : {}) }
  // The Slack post stays once a day
  if (!process.env.SLACK_BOT_TOKEN) return { posted: false, why: "no SLACK_BOT_TOKEN", sheet: sheetOut }
  if (!force && st.date === today) return { posted: false, why: "already today", sheet: sheetOut }
  if (!force && !fresh.length && !newUrgent.length && !newSold.length) return { posted: false, why: "nothing new", sheet: sheetOut }
  if (!waiting.length && !urgent.length && !sold.length) return { posted: false, why: "nothing waiting for a quote", sheet: sheetOut }
  const channel = await channelId("usadrop-price-deductions") // owner 13 Dec 2026: no new channels; quotations live in the price chat
  const mention = process.env.SLACK_QUOTATION_MENTION ? `${process.env.SLACK_QUOTATION_MENTION} ` : ""
  const soldUrls = new Set(sold.map((r) => r.url))
  const total = waiting.length + sold.length + urgent.filter((u) => !u.url || !soldUrls.has(u.url)).length
  const byStore = Array.from(new Set(waiting.map((q) => q.store))).map((s) => `${s} ${waiting.filter((q) => q.store === s).length}`).join(" · ")
  const soldByStore = Array.from(new Set(sold.map((r) => r.store))).map((s) => `${s} ${sold.filter((r) => r.store === s).length}`).join(" · ")
  const text = [
    `${mention}*${total} product${total === 1 ? "" : "s"} ready for quotation, please quote them in the sheet:* <${QUOTE_SHEET_URL}|KEANO & USAdrop quotation sheet>`,
    ...(waiting.length ? [`First, new listings: ${byStore}`] : []),
    ...(sold.length ? [`${waiting.length ? "Then, l" : "L"}ive products that sold in the last 30 days and have no price from you yet: ${soldByStore}`] : []),
    ...(urgent.length ? ["Most urgent, sold 5+ times in 7 days and no price yet:", ...urgent.sort((a, b) => b.qty - a.qty).slice(0, 10).map((u) => `- ${u.title} · ${u.store} (${u.qty} sold)`)] : []),
    ...(sheet.missing.length ? ["Not in the sheet yet, please add them (product link · country):", ...sheet.missing.slice(0, 40).map((m) => `- ${m.link} · ${m.country}`), ...(sheet.missing.length > 40 ? [`- and ${sheet.missing.length - 40} more`] : [])] : []),
    "Per product: the price per item incl. shipping (USD) in the price($) column, and \"no stock\" in the note if you can't get it. Fill it in the sheet, not here.",
  ].join("\n")
  // "Sent today" is saved first and only then posted: a save that failed after the post sent it again two hours later.
  // Not posted = the old value goes back, so the next run tries again (audit, 22 Dec 2026)
  const now = new Date().toISOString()
  const saveSent = (result: { date?: string; keys?: string[] }) => db.from("sync_status").upsert({ key: ALERT_KV, ran_at: now, ok: true, result }, { onConflict: "key" })
  const { error: sentErr } = await saveSent({ date: today, keys: Array.from(new Set([...(st.keys || []), ...urgent.map((u) => u.key), ...sold.map(liveKey)])).slice(-1500) })
  if (sentErr) return { posted: false, why: "could not save that it goes out today", sheet: sheetOut }
  try { await postText(channel, text) } catch (e) { await saveSent(st); throw e }
  for (const q of waiting) q.alerted_at = q.alerted_at || now
  await saveQuoteChanges(base, items)
  return { posted: true, why: `${total} products`, total, sheet: sheetOut }
}
