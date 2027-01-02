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
import { kickDraftPrices } from "./draft-kick"
import { addToQuoteSheet, importSheetQuotes, STORE_COUNTRY, type SheetImport } from "./usadrop-quote-sheet"
import { quotationText } from "./slack-words"
import { liveQuoteRows } from "./live-quote-rows"
import { toQuote } from "./to-quote"
import { withoutDrafted } from "./drafted-quotes"
import { oldQuoteFor, oldTotalUsd, oldQuoteText } from "./shipgoods-old-quotes"
import { costCaseChecked } from "./supplier-guards"
import { loadLinks, saveToSearch, type ToSearch } from "./links-1688"
import { chinaWeekday, fresh, isMatch, linkText, normalCost, toAskNow, LINK_FIELD, QUESTION, TOO_HIGH, type Candidate } from "./cheaper-rules"
import { STORE_MARKET } from "./quote-countries"
import { inChinaDay } from "./slack-nudge"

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
const AUTO_NOTE = /^(cost share now|price is in|sheet updated|not for sale)/
type Want = { key: string; supplier: Supplier; store: string; title: string; mode: "high" | "quote" | "shipgoods" | "1688"; fields: { k: string; v: string }[]; pct?: number; link?: string }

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
  if (sheetIn?.quoted.length) await kickDraftPrices(origin) // their new drafts get the quote price now (24 Dec 2026)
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

  // Every store's products are read once per run
  const live = new Map<string, ReturnType<typeof fetchLiveProducts>>()
  const liveOf = (store: string) => { if (!live.has(store)) live.set(store, fetchLiveProducts(store)); return live.get(store)! }

  // ---- Google stores (USAdrop) ----
  for (const store of Object.keys(LIVE_STORES)) {
    if (STOPPED_STORES[store] || !hasSwitched(sw, store)) continue
    const sold = new Map((sold30?.products || []).filter((p) => p.store === store).map((p) => [norm(p.title), p]))
    const week = new Map((sold7?.products || []).filter((p) => p.store === store).map((p) => [norm(p.title), p]))
    if (!sold.size) continue
    const { products, error } = await liveOf(store)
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
      const { products, error } = await liveOf(store)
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

  // ---- USAdrop charges a lot and the exact same product is on 1688 (owner, 25 Dec 2026) ----
  const on1688 = upOk ? await with1688(want, sheet, { rows: up!.rows, cny: rates?.all?.CNY, liveOf, stores: Object.keys(LIVE_STORES).filter((s) => !STOPPED_STORES[s] && hasSwitched(sw, s)), unread }).catch((e) => { errors.push(e instanceof Error ? e.message : String(e)); return null }) : null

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
      const asked = w.link ? { asked_1688: today() } : {}
      const title = `${w.title.slice(0, 120)} (${brand(w.store)}) — ${w.mode === "quote" ? "Quotation needed" : w.mode === "shipgoods" ? "Old supplier quoted less" : w.mode === "1688" ? "Cheaper on 1688" : "Cost too high"}`
      // Asked with a 1688 link before: it never turns into a HIGH COST message (those aren't posted, owner 21 Dec 2026)
      if (w.mode === "high" && prev?.fields.some((f) => f.k === "Mode" && f.v === "1688")) continue
      if (prev?.closed_at) {
        const days = (Date.now() - Date.parse(prev.closed_at)) / 86400000
        if (!AUTO_NOTE.test(String(prev.data.note || "")) && days < QUIET_DAYS) continue
        await patchCase(prev, { status: "waiting_supplier", fields: w.fields, data: { offer: undefined, ...asked }, note: "back on the list", log: `back on the list (${w.mode === "quote" ? "still no quotation" : w.mode === "shipgoods" ? "still above the old supplier's quote" : w.mode === "1688" ? "too high for what it costs on 1688" : `COGS ${w.pct}%`})`, ...(w.link ? { title } : {}) })
        if (w.mode === "quote") quote++; else high++
        continue
      }
      const r = await openCase({ kind: "cost", key: w.key, supplier: w.supplier, store: w.store, product: w.title, title, fields: w.fields, data: asked })
      // It was open before without the link
      if (w.link && r && !r.created && !r.case.data.asked_1688) await patchCase(r.case, { title, data: asked }) // the link is on the weekly list (cost-week.ts), no line of its own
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
    const mode = c.fields.find((f) => f.k === "Mode")?.v
    // Closed only when we know: their price is normal now, or we don't sell it any more. No fresh 1688 price = it stays open
    if (mode === "1688") {
      if (!on1688 || want.get(c.key)?.mode === "1688" || c.status !== "waiting_supplier" || (c.store && unread.has(c.store)) || on1688.unknown.has(c.key)) continue
      await patchCase(c, { status: "resolved", note: on1688.normal.has(c.key) ? "price is in line with 1688 now" : "not for sale any more" }); closed++; continue
    }
    if (want.has(c.key)) continue
    if (!costCaseChecked({ supplier: c.supplier, store: c.store, mode }, { usadropOk, pricesOk: upOk && !!pricedMap, ratesOk: !!rates, shipgoodsOk, unread })) continue
    if (c.status !== "waiting_supplier") continue // an offer / answer waits for Keano
    await patchCase(c, { status: "resolved", note: mode === "quote" ? "price is in" : mode === "shipgoods" ? "price is in line with the old supplier's quote" : `cost share now ${COST_LIMIT_PCT}% or less` })
    closed++
  }
  return { high, quote: urgent.length, closed, alert, sheet: sheetIn, errors }
}

const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" })

// The 1688 link on the price messages (cheaper-rules.ts): on an OLD SUPPLIER QUOTED LESS message, and on a product of its
// own when USAdrop asks clearly too much for it (CHEAPER ON 1688). Every product gets the link once, at most 3 a day, on
// USAdrop's working days; a message that is in Slack already gets it as one line in its thread, because an edit pings
// nobody. Also leaves the products to look up for the hourly run (links-1688.ts).
type On1688 = { rows: { store: string; product_id: string; price_usd: number }[]; cny: number | undefined; liveOf: (store: string) => ReturnType<typeof fetchLiveProducts>; stores: string[]; unread: Set<string> }
async function with1688(want: Map<string, Want>, sheet: Map<string, number>, on: On1688) {
  if (!on.cny) throw new Error("1688 links: no yuan rate today") // nothing is said, nothing is closed
  const normal = new Set<string>(), unknown = new Set<string>()
  const links = await loadLinks(), now = Date.now()
  const paid = new Map(on.rows.filter((r) => r.price_usd > 0).map((r) => [`${r.store}|${r.product_id}`, r.price_usd]))
  const open = await openCases(["cost", "price"])
  const requested = new Set(open.filter((c) => c.kind === "price").map((c) => c.key))
  const list: (Candidate & { add: () => void })[] = []
  const search: (ToSearch & { known: boolean })[] = []
  for (const store of on.stores) {
    const { products, error } = await on.liveOf(store)
    if (error) { on.unread.add(store); continue }
    for (const lp of products) {
      const id = `${store}|${lp.id}`, key = `${store}|${lp.title}`
      const unit = paid.get(id), f = links.get(id), old = want.get(key)?.mode === "shipgoods" ? want.get(key)! : null
      if (unit == null) { unknown.add(key); continue }
      const est = isMatch(f) ? normalCost(f, STORE_MARKET[store], on.cny) : null
      const recent = !!f && fresh(f.on, now), tooHigh = est != null && unit > TOO_HIGH * est
      // Never looked up, or an old match we would send
      if (lp.image && (!f || (!recent && isMatch(f) && (tooHigh || old)))) search.push({ key: id, title: lp.title, images: [lp.image, ...(lp.image2 ? [lp.image2] : [])], known: !!f })
      if (!recent || !isMatch(f) || (!old && est == null)) { unknown.add(key); continue }
      if (!old && !tooHigh) { normal.add(key); continue }
      // A price request is open for it: that message has the link (price-slack.ts), never a second one
      if (!old && requested.has(key)) { unknown.add(key); continue }
      const prev = await getCase("cost", key), link = linkText(f)
      list.push({
        key, over: old ? unit - dollars(old.fields.find((x) => x.k === "Needs")?.v) : unit - est!, asked: !!prev?.data.asked_1688 && !prev.closed_at,
        // Asked and answered (also when Keano took a price that is still a bit high), or closed by a person: 30 days quiet
        quiet: !!prev?.closed_at && (!!prev.data.asked_1688 || !AUTO_NOTE.test(String(prev.data.note || ""))) && now - Date.parse(prev.closed_at) < QUIET_DAYS * 86_400_000,
        add: () => {
          if (old) { old.fields.splice(-2, 0, { k: LINK_FIELD, v: link }); old.link = link; return }
          sheet.set(key, unit)
          want.set(key, { key, supplier: "usadrop", store, title: lp.title, mode: "1688", link, fields: [
            { k: "Mode", v: "1688" }, { k: "We pay", v: `$${unit.toFixed(2)}` }, { k: LINK_FIELD, v: link }, { k: "Question", v: QUESTION }, { k: "Link", v: lp.url }, { k: "Product ID", v: String(lp.id) },
          ] })
        },
      })
    }
  }
  const go = toAskNow(list, open.filter((c) => c.data.asked_1688 === today()).length, inChinaDay(now) && chinaWeekday(now))
  for (const x of list) if (go.has(x.key)) x.add(); else unknown.add(x.key)
  await saveToSearch(search.sort((a, b) => Number(b.known) - Number(a.known)).map(({ key, title, images }) => ({ key, title, images })))
  return { normal, unknown }
}
const dollars = (v?: string) => Number((v || "").replace(/[^0-9.]/g, "")) || 0

// ---- Coach Kevin's quotation alert, automatic (12 Dec 2026: "extra channel in slack met een automatic alert en dat ze
// getagd worden: 20 products ready for quotation in dashboard, check the list") ----
// USAdrop quotes on Ready for Quotation and in its Excel (24 Dec 2026: all 123 answers so far came from there, none of the
// 382 rows of their Google Sheet was ever filled in), so the message sends them to the To quote list: every live product
// without a USAdrop price first, then the new listings (owner, 24 Dec 2026; lib/to-quote.ts). The sheet is still kept up
// to date the way it was. Posts at most once a day, and only when there is something new: a new listing that was never
// alerted, a live product without a price that wasn't in an earlier alert, or a best seller (5+ sold in 7 days) without
// one. Respects the pause switch. force (the owner's button): posts now. Plain text, tags SLACK_QUOTATION_MENTION.
type Urgent = { key: string; store: string; title: string; qty: number; url?: string }
const ALERT_KV = "quote-alert"
const URGENT_KV = "quote-urgent"
export async function latestUrgent(): Promise<Urgent[]> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", URGENT_KV).maybeSingle()
  return ((data?.result as { urgent?: Urgent[] } | null)?.urgent || []) as Urgent[]
}
export async function quotationAlert(origin: string, urgent: Urgent[], force = false): Promise<{ posted: boolean; why: string; total?: number; sheet?: { added: number; error?: string } }> {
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
  const open = await withoutDrafted(items) // a product that is a draft again isn't asked (owner, 2 Jan 2027)
  const waiting = open.filter((q) => q.status === "waiting")
  const fresh = waiting.filter((q) => !q.alerted_at)
  const seen = new Set(st.keys || [])
  const newUrgent = urgent.filter((u) => !seen.has(u.key))
  // Not read = which live products need a quote isn't known (without prices every product looks unquoted): only the new
  // listings go in the sheet and nothing is posted; the next run tries again
  const read = await liveQuoteRows("owner").catch((e) => ({ rows: [], price_error: e instanceof Error ? e.message : String(e) }))
  const list = toQuote(read.price_error ? [] : read.rows, open)
  const liveKey = (r: { store: string; id: string }) => `live:${r.store}|${r.id}`
  const newLive = list.live.filter((x) => !seen.has(liveKey(x.row)))
  // Into USAdrop's sheet: every new listing waiting for a quote, then the live products that sold (most sales first), then
  // any other best seller without a price. On EVERY run (every 2 hours), not only with the day's Slack post (owner, 17 Dec
  // 2026). Only rows not in the sheet yet are added.
  const sold = list.live.filter((x) => x.row.priority === "high" && !x.listing).map((x) => x.row)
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
  if (read.price_error) return { posted: false, why: `USAdrop's prices could not be read: ${read.price_error}`, sheet: sheetOut }
  if (!force && !fresh.length && !newUrgent.length && !newLive.length) return { posted: false, why: "nothing new", sheet: sheetOut }
  if (!list.fresh.length && !urgent.length && !list.live.length) return { posted: false, why: "nothing waiting for a quote", sheet: sheetOut }
  const channel = await channelId("usadrop-price-deductions") // owner 13 Dec 2026: no new channels; quotations live in the price chat
  const mention = process.env.SLACK_QUOTATION_MENTION ? `${process.env.SLACK_QUOTATION_MENTION} ` : ""
  const liveUrls = new Set(list.live.map((x) => x.row.url))
  const total = list.live.length + list.fresh.length + urgent.filter((u) => !u.url || !liveUrls.has(u.url)).length
  const perStore = (l: { store: string }[]) => Array.from(new Set(l.map((x) => x.store))).map((s): [string, number] => [s, l.filter((x) => x.store === s).length])
  const text = quotationText({
    mention, total, page: `${origin}/quotations?tab=quote`, live: perStore(list.live.map((x) => x.row)), fresh: perStore(list.fresh),
    urgent: urgent.sort((a, b) => b.qty - a.qty).slice(0, 10),
  })
  // "Sent today" is saved first and only then posted: a save that failed after the post sent it again two hours later.
  // Not posted = the old value goes back, so the next run tries again (audit, 22 Dec 2026)
  const now = new Date().toISOString()
  const saveSent = (result: { date?: string; keys?: string[] }) => db.from("sync_status").upsert({ key: ALERT_KV, ran_at: now, ok: true, result }, { onConflict: "key" })
  const { error: sentErr } = await saveSent({ date: today, keys: Array.from(new Set([...(st.keys || []), ...urgent.map((u) => u.key), ...list.live.map((x) => liveKey(x.row))])).slice(-6000) })
  if (sentErr) return { posted: false, why: "could not save that it goes out today", sheet: sheetOut }
  try { await postText(channel, text) } catch (e) { await saveSent(st); throw e }
  for (const q of waiting) q.alerted_at = q.alerted_at || now
  await saveQuoteChanges(base, items)
  return { posted: true, why: `${total} products`, total, sheet: sheetOut }
}
