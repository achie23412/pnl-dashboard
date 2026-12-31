// Where the supplier cases come from (server only): real data only, never a guess (owner rule). Each function opens new
// cases, updates open ones and closes them when the data says they're done. Slack follows in runCases (slack-cases.ts).
//   W1 / W2  Shopify + 17TRACK (tracking-slack.ts openOrderIssues)      → not_shipped / stuck   → #order-status
//   W3       ShipGoods address feed + Shopify's address check           → address               → #address-errors
//   W4 / W6 / W7 + shipping problems  the CS log (Refunds, Store Credit) → change / bad_item / sizing / stuck
//   W10 + W11  invoices above quote/agreed + refunds that were the supplier's fault → credits (one per supplier per week)
import { getServiceClient } from "./supabase"
import { shopify } from "./gmc-health"
import { SHOPIFY_STORES, STOPPED_STORES, SG_QUOTE_SHEET_ID, SG_QUOTE_SHEET_GID } from "./constants"
import { QUOTE_SHEET_ID } from "./usadrop-quote-sheet"
import { loadUsadropSwitch, isUsadropOrderNo, type UsadropSwitch } from "./usadrop-switch"
import { openOrderIssues, type OpenOrder } from "./tracking-slack"
import { shopifyAddressErrors, type AddressCheckStore } from "./address-slack"
import { reasonLabel } from "./cs-log"
import { cleanNote, isGuessed } from "./refund-rows"
import { findAboveAgreed, titleKey } from "./usadrop-agreed"
import { fetchOrderCostItems, mapStoreName } from "./shipgoods"
import { hasSwitched } from "./usadrop-switch"
import { openCase, patchCase, getCase, getCaseById, openCases, setCaseData, SUPPLIER_NAME, CLOSED, type Case, type Field, type Supplier } from "./slack-cases"
import { stopOrder } from "./slack-lists"
import { addressCaseComms } from "./dispute-comms"
import { usadropOrderCosts } from "./usadrop-cogs"
import { billedWithQuotes } from "./usadrop-invoice-prices"
import { readInvoiceCredits, readInvoiceOrders } from "./usadrop-invoices"
import { loadOrderQuotes } from "./usadrop-order-quotes"
import { loadUsadropPrices } from "./usadrop-prices"
import { carrierTracks, type CarrierTrack } from "./seventeen-track"
import { selectAll } from "./opportunity-db"
import { addressEmailed, addressShipped, askedSince, earlyPatch, oldAddressPatch, orderKey, ordersOnHold, remindAngel, withAngel, angelAsked, ANSWERED_LINE, EMAIL_LATE_LINE, REMIND_LINE } from "./address-rules"
import { fullyRefunded, allItemsRefunded, movingAgain, trackingNumbers, allDelivered, noAnswerDay5, lateReply, creditState, oneClaimPerOrder, productList, refundedLines, latest } from "./case-rules"
import { cogClaims } from "./refund-cog"
import { shipgoodsBills } from "./refund-cancel"
import { billOf, cogLine } from "./refund-cancel-rules"

const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
export const brand = (s: string) => BRAND[s] || s
const H = 3600000
const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
const day = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" }) : "-")
const usd = (n: number) => `$${n.toFixed(2)}`
const r2 = (n: number) => Math.round(n * 100) / 100
export const adminUrl = (store: string, id: string | number) => {
  const cfg = SHOPIFY_STORES[store]
  return cfg ? `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/orders/${id}` : null
}
const supplierOf = (sw: UsadropSwitch, store: string, order: string): Supplier => (isUsadropOrderNo(sw, store, `#${order}`) ? "usadrop" : "shipgoods")
const orderTitle = (order: string, store: string, label: string) => `Order #${order} (${brand(store)}) — ${label}`

// ---- Shopify order by number. ShipGoods writes Lumé's numbers without Shopify's leading "1" (#20877 = Shopify #120877),
// so both are tried. The Shopify name is the order number used everywhere after this. ----
export type ShopOrder = {
  id: number; name: string; email?: string | null; created_at: string; cancelled_at?: string | null; financial_status?: string | null
  customer?: { first_name?: string | null; last_name?: string | null; email?: string | null } | null
  shipping_address?: { name?: string | null; first_name?: string | null; address1?: string | null; address2?: string | null; city?: string | null; zip?: string | null; province?: string | null; country?: string | null; phone?: string | null } | null
  fulfillments?: { status?: string; created_at?: string; tracking_company?: string | null; tracking_numbers?: string[] }[]
  line_items?: { id?: number; title: string; variant_title?: string | null; quantity: number; product_id?: number | null; variant_id?: number | null }[]
  refunds?: { refund_line_items?: { line_item_id: number; quantity: number }[] }[]
}
const FIELDS = "id,name,email,created_at,cancelled_at,financial_status,customer,shipping_address,fulfillments,line_items,refunds"
export async function shopOrder(store: string, number: string): Promise<ShopOrder | null> {
  const d = digits(number)
  for (const n of [d, `1${d}`]) {
    const j = await shopify<{ orders: ShopOrder[] }>(store, `orders.json?status=any&name=${encodeURIComponent("#" + n)}&fields=${FIELDS}`)
    const o = (j.orders || []).find((x) => digits(x.name) === n)
    if (o) return o
  }
  return null
}
const trackingOf = (o: ShopOrder) => (o.fulfillments || []).filter((f) => f.status !== "cancelled").flatMap((f) => (f.tracking_numbers || []).map((n) => `${f.tracking_company ? `${f.tracking_company} ` : ""}${n}`)).join(", ")
// When the first parcel left (null = Shopify gives no time)
const shippedAt = (o: ShopOrder) => (o.fulfillments || []).filter((f) => f.status !== "cancelled" && f.tracking_numbers?.length).map((f) => f.created_at || "").filter(Boolean).sort((a, b) => Date.parse(a) - Date.parse(b))[0] || null
const productLines = (o: ShopOrder) => (o.line_items || []).filter((l) => !/insurance|protection|shipping|tip\b/i.test(l.title))
const itemsOf = (o: ShopOrder) => productLines(o).map((l) => `${l.title}${l.variant_title ? ` (${l.variant_title})` : ""} ×${l.quantity}`).join("; ") || "-"
const refundedOrCancelled = (o: ShopOrder) => !!o.cancelled_at || fullyRefunded(o.financial_status) || allItemsRefunded(o)

// ======================= W1 + W2: not shipped / tracking stuck =======================
const SHIP_AFTER_H = 72 // SA-SCM-01: no tracking 3 days after the order

export async function syncOrderCases(): Promise<{ opened: number; closed: number; errors: string[] }> {
  const { orders, errors } = await openOrderIssues(true)
  const sw = await loadUsadropSwitch()
  const byKey = new Map(orders.map((o) => [`${o.store}|${o.order}`, o]))
  // On hold for its address: no "NOT SHIPPED, send the ship date" next to "don't ship yet" (24 Dec 2026)
  const onHold = ordersOnHold(await openCases(["address"]))
  // One message per order (owner, 24 Dec 2026: "clean and lean"; 14 orders had No quote AND Not shipped in 12 days). No
  // quote yet = they can't ship: Not shipped stays on the dashboard, and is only posted when the order still hasn't
  // shipped a day after its quote came in.
  const waitsForQuote = await quoteWaits()
  let opened = 0, closed = 0
  for (const o of orders) {
    if (STOPPED_STORES[o.store]) continue
    const key = `${o.store}|${o.order}`
    const s = supplierOf(sw, o.store, o.order)
    try {
      if (o.issue === "no_tracking" && o.hours >= SHIP_AFTER_H && !onHold.has(orderKey(o.store, o.order))) {
        const r = await openCase({
          kind: "not_shipped", key, supplier: s, store: o.store, order_number: o.order, title: orderTitle(o.order, o.store, "Not shipped"),
          fields: [{ k: "Order date", v: day(o.created_at) }, { k: "Days waiting", v: String(Math.floor(o.hours / 24)) }, ...(o.product ? [{ k: "Product", v: o.product }] : []), ...(o.price ? [{ k: "Price", v: o.price }] : []), { k: "Action required", v: `${SUPPLIER_NAME[s]}, send the ship date or the tracking` }],
          data: { angel: true, base_at: o.created_at, links: { shopify: adminUrl(o.store, o.id) || "" }, ...(waitsForQuote.has(orderKey(o.store, o.order)) ? { dashboard_only: true, wait_quote: true } : {}) },
        })
        if (r.created) opened++
        // Quoted a day ago and still not shipped: now it is posted, without the Day 5 reminder right behind it
        if (!r.created && !r.case.closed_at && r.case.data.wait_quote && !waitsForQuote.has(orderKey(o.store, o.order))) {
          r.case = await patchCase(r.case, { data: { wait_quote: undefined, dashboard_only: undefined }, reminders: 1, log: "quoted, but not shipped: posted in Slack" })
        }
        // Posted before Angel was tagged in the message itself: an edit pings nobody, so one line in the thread
        if (o.hours < 168 && !r.case.closed_at && !withAngel(r.case) && r.case.status === "waiting_supplier") {
          r.case = await patchCase(r.case, { data: { angel: true }, ...(r.case.ts && !angelAsked(r.case) ? { line: EMAIL_LATE_LINE, log: "Angel asked to email the customer" } : {}) })
        }
        // Day 7 (SA-SCM-01: never unfulfilled > 7 days): customer service decides, refund
        if (o.hours >= 168 && r.case.status === "waiting_supplier") await patchCase(r.case, { status: "waiting_cs", note: "day 7: refund the customer (7-day rule)" })
        // "Ships tomorrow" or a tracking number, and Shopify still shows nothing: it stayed on "checking" for good, without a
        // reminder and without the day 7 rule (31 Dec 2026). Now, 3 days later, it's their turn again, or a refund from day 7
        else if (r.case.status === "checking" && !r.case.fields.some((f) => f.k === "Cancel asked")) {
          // 3 days after their last word: a tracking number of today is in Shopify tomorrow
          const since = Date.parse(latest(String(r.case.data.status_at || r.case.opened_at), r.case.data.last_reply_at))
          if (Date.now() - since < 3 * 86_400_000) { /* not yet */ }
          else if (o.hours >= 168) await patchCase(r.case, { status: "waiting_cs", note: "day 7: they said it ships, but Shopify shows no tracking. Check it, then refund (7-day rule)" })
          else await patchCase(r.case, { status: "waiting_supplier", note: null, overdue: true, reminders: 1, log: "3 days later Shopify still shows no tracking" })
        }
      }
      if (o.issue === "stuck") {
        const r = await openCase({
          kind: "stuck", key, supplier: s, store: o.store, order_number: o.order, title: orderTitle(o.order, o.store, "Tracking stuck"),
          fields: [
            { k: "Order date", v: day(o.created_at) }, { k: "Tracking", v: o.tracking || "-" },
            { k: "Last scan", v: o.last_update ? `${day(o.last_update)} (${Math.floor((Date.now() - Date.parse(o.last_update)) / 86400000)} days ago)` : "-" },
            { k: "Carrier says", v: (o.carrier?.last_event || o.carrier?.sub_status || o.carrier?.status || "-").slice(0, 140) },
            { k: "Action required", v: `${SUPPLIER_NAME[s]}, check with the delivery company` },
          ],
          data: { links: { shopify: adminUrl(o.store, o.id) || "" } },
        })
        if (r.created) opened++
        // "On the way" answered, but still stuck 3 days later: ask again
        const re = r.case.data.recheck_at as string | undefined
        if (!r.created && r.case.status === "checking" && re && Date.parse(re) < Date.now()) await patchCase(r.case, { status: "waiting_supplier", note: null, data: { recheck_at: undefined }, line: "still no new scan. Where is the parcel?" })
      }
    } catch (e) { errors.push(`#${o.order}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // Close what the data says is done
  const older: { c: Case; numbers: string[] }[] = []
  for (const c of await openCases(["not_shipped", "stuck"])) {
    const o: OpenOrder | undefined = byKey.get(c.key)
    try {
      if (c.kind === "not_shipped") {
        if (o?.tracking) { await patchCase(c, { status: "resolved", note: `shipped, ${o.tracking}`, set: { Tracking: o.tracking } }); closed++; continue }
        if (!o) closed += await closeIfGone(c)
      } else {
        if (o?.delivered) { await patchCase(c, { status: "resolved", note: "delivered" }); closed++; continue }
        if (movingAgain(o, c.status)) { await patchCase(c, { status: "resolved", note: "moving again: new carrier scan" }); closed++; continue }
        if (!o) {
          const gone = await closeIfGone(c)
          closed += gone
          const numbers = trackingNumbers(c.fields.find((f) => f.k === "Tracking")?.v)
          if (!gone && numbers.length) older.push({ c, numbers })
        }
      }
    } catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // Stuck parcels of orders older than the 30 days read above (audit, 22 Dec 2026: they stayed open after delivery). Only
  // reads numbers 17TRACK already follows (no quota); no answer = the case stays open
  if (older.length) {
    const { tracks, errors: e17 } = await carrierTracks(older.flatMap((x) => x.numbers), false).catch((e) => ({ tracks: new Map<string, CarrierTrack>(), errors: [String(e)] }))
    errors.push(...e17)
    for (const { c, numbers } of older) {
      if (!allDelivered(numbers, tracks)) continue
      try { await patchCase(c, { status: "resolved", note: "delivered" }); closed++ }
      catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }
  return { opened, closed, errors }
}

// Orders whose quote is still asked for in Slack, or came in less than a day ago
async function quoteWaits(): Promise<Set<string>> {
  const { data, error } = await getServiceClient().from("slack_cases").select("store,order_number").eq("kind", "order_quote")
    .or(`closed_at.is.null,closed_at.gte.${new Date(Date.now() - 86400000).toISOString()}`).limit(1000)
  if (error) throw new Error(`the open quote requests couldn't be read: ${error.message}`)
  return new Set(((data || []) as Pick<Case, "store" | "order_number">[]).map((c) => orderKey(c.store, c.order_number)))
}

// ======================= No quote after 3 days (owner, 14 Dec 2026) =======================
// A USAdrop order with items that have no USAdrop price, no order quote and no invoice, 3+ days after it was placed:
// one message per order in #usadrop-open-orders (posted once, then only edited). It closes by itself once the order is
// quoted, billed or fully priced, or is no longer a USAdrop order (cancelled, refunded before shipping, "Not USAdrop").
const QUOTE_AFTER_DAYS = 3
export async function syncOrderQuoteCases(): Promise<{ opened: number; closed: number; errors: string[] }> {
  const to = new Date().toISOString().slice(0, 10)
  const from = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10)
  const { orders, errors } = await usadropOrderCosts(from, to)
  // A store whose orders couldn't be read: leave its cases alone (never close on missing data)
  const failed = new Set(errors.map((e) => e.split(":")[0]))
  const want = new Map<string, (typeof orders)[number]>()
  for (const o of orders) if (o.needs_quote && !STOPPED_STORES[o.store]) want.set(`${o.store}|${o.order.replace(/^#/, "")}`, o)
  let opened = 0, closed = 0
  const ageDays = (d: string) => Math.round((Date.parse(to) - Date.parse(d)) / 86400000)
  for (const [key, o] of Array.from(want)) {
    if (ageDays(o.date) < QUOTE_AFTER_DAYS) continue
    const num = o.order.replace(/^#/, "")
    const unpriced = o.items.filter((i) => !i.quoted).map((i) => `${i.qty}x ${i.title}${i.variant ? ` (${i.variant})` : ""}`).join(", ")
    try {
      const r = await openCase({
        kind: "order_quote", key, supplier: "usadrop", store: o.store, order_number: num, title: orderTitle(num, o.store, "No quote"),
        fields: [
          { k: "Order date", v: day(`${o.date}T12:00:00Z`) },
          { k: "Items without a quote", v: unpriced.slice(0, 400) || "-" },
          { k: "Action required", v: "USAdrop, send the quote for this order (price per item incl. shipping, USD). We pay it, then you ship" },
        ],
        data: { base_at: `${o.date}T00:00:00Z`, links: o.shopify_id ? { shopify: adminUrl(o.store, o.shopify_id) || "" } : {} },
      })
      if (r.created) opened++
    } catch (e) { errors.push(`${o.order}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  for (const c of await openCases(["order_quote"])) {
    if (want.has(c.key) || (c.store && failed.has(c.store))) continue
    try { await patchCase(c, { status: "resolved", note: "quoted, billed or no longer a USAdrop order" }); closed++ }
    catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { opened, closed, errors }
}

// The order left the "paid, last 30 days" list: cancelled / refunded / shipped → close it, with the reason from Shopify
async function closeIfGone(c: Case): Promise<number> {
  if (!c.store || !c.order_number) return 0
  const s = await shopOrder(c.store, c.order_number)
  if (!s) return 0
  if (refundedOrCancelled(s)) {
    const shipped = !!trackingOf(s)
    await patchCase(c, { status: "refunded", note: s.cancelled_at ? "cancelled in Shopify" : "refunded in Shopify" })
    if (!shipped) await stopOrder(c, s.cancelled_at ? "customer cancelled" : "refunded, not shipped in time")
    return 1
  }
  const t = trackingOf(s)
  if (c.kind === "not_shipped" && t) { await patchCase(c, { status: "resolved", note: `shipped, ${t}` }); return 1 }
  return 0
}

// ======================= W3: address errors =======================
type SCOrder = { order_number: string; store: string; status: string; problem?: string | null; created_at?: string }

// Opens an ADDRESS PROBLEM case per order that isn't shipped or refunded: on hold for the supplier, Angel emails the customer
async function openAddressCases(found: SCOrder[], sw: UsadropSwitch): Promise<{ opened: number; errors: string[] }> {
  const errors: string[] = []
  let opened = 0
  for (const f of found) {
    if (STOPPED_STORES[f.store] || !SHOPIFY_STORES[f.store]) continue // Blinky is stopped: never posted
    try {
      if (await getCase("address", `${f.store}|${digits(f.order_number)}`)) continue // known: no Shopify read
      const s = await shopOrder(f.store, f.order_number)
      if (!s) { errors.push(`${f.store} #${f.order_number}: not found in Shopify`); continue }
      if (refundedOrCancelled(s) || trackingOf(s)) continue
      const order = digits(s.name)
      const key = `${f.store}|${order}`
      if (await getCase("address", key)) continue
      const a = s.shipping_address
      const name = a?.name || [s.customer?.first_name, s.customer?.last_name].filter(Boolean).join(" ") || "-"
      const addr = a ? [a.address1, a.address2, a.zip, a.city, a.province, a.country].filter(Boolean).join(", ") : "-"
      const sup = supplierOf(sw, f.store, order)
      const r = await openCase({
        kind: "address", key, supplier: sup, store: f.store, order_number: order, title: orderTitle(order, f.store, "Address Error"),
        fields: [
          { k: "Customer", v: name }, { k: "Current address", v: addr }, { k: "Problem", v: (f.problem || "address can't be delivered").slice(0, 160) },
          { k: "Customer contacted", v: "No" }, { k: "On hold", v: "-" }, { k: "Correct address", v: "-" }, { k: "Days waiting", v: "0" },
        ],
        status: "waiting_cs", // Angel first; "waiting for the customer" once they are emailed
        // The customer's email stays on the dashboard (never in the supplier's chat)
        data: { angel: true, email: s.email || s.customer?.email || null, phone: a?.phone || null, first_name: a?.first_name || s.customer?.first_name || null, address: addr, links: { shopify: adminUrl(f.store, s.id) || "" } },
      })
      if (r.created) opened++
    } catch (e) { errors.push(`${f.store} #${f.order_number}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { opened, errors }
}

// Every 15 minutes, day and night (owner, 24 Dec 2026: "let supplier know before we ship it"): Shopify's address check on
// the USAdrop orders of the last 3 days. #51204 was ordered at 04:05; the check ran only every 2 hours from 09:45 to
// 19:45, so USAdrop got the message at 09:47 and shipped it at 10:00.
export async function quickAddressCheck(): Promise<{ opened: number; error?: string }> {
  const sw = await loadUsadropSwitch()
  const sa = await shopifyAddressErrors(sw, 3)
  const r = await openAddressCases(sa.orders, sw)
  const errors = [...sa.errors, ...r.errors]
  return { opened: r.opened, ...(errors.length ? { error: errors.join("; ").slice(0, 400) } : {}) }
}

export async function syncAddressCases(origin: string, headers: Record<string, string>): Promise<{ opened: number; closed: number; errors: string[]; check: AddressCheck }> {
  const errors: string[] = []
  const sw = await loadUsadropSwitch()
  const found: SCOrder[] = []
  let feedError: string | null = null
  // ShipGoods' feed (status address_error)
  try {
    const res = await fetch(`${origin}/api/supply-chain`, { headers, cache: "no-store" })
    const j = await res.json().catch(() => null)
    if (!res.ok || !j) throw new Error(j?.error || `supply-chain HTTP ${res.status}`)
    found.push(...((j.orders || []) as SCOrder[]).filter((o) => o.status === "address_error" && o.order_number))
  } catch (e) { feedError = `ShipGoods feed: ${e instanceof Error ? e.message : String(e)}`; errors.push(feedError) }
  const feedFound = found.length
  // Shopify's own address check (USAdrop orders; USAdrop has no feed)
  const sa = await shopifyAddressErrors(sw).catch((e) => ({ orders: [] as SCOrder[], errors: [String(e)], stats: {} as Record<string, AddressCheckStore> }))
  found.push(...sa.orders)
  errors.push(...sa.errors)

  const o = await openAddressCases(found, sw)
  const opened = o.opened
  errors.push(...o.errors)
  let closed = 0
  // CommsLayer (owner, 18 Dec 2026): customer service emails from CommsLayer, so the dashboard reads there whether the
  // customer was emailed about the address (then "Customer contacted" = Yes by itself) and whether they answered
  // (then it waits for a look: the new address is in CommsLayer). Never a new Slack message.
  // Also after day 5 (waiting for customer service): a late answer still counts (audit, 22 Dec 2026)
  const waiting = (await openCases(["address"])).filter((c) => (c.status === "waiting_customer" || c.status === "waiting_cs") && !c.data.replied_at && typeof c.data.email === "string")
  const comms = await addressCaseComms(waiting.map((c) => ({ id: c.id, email: String(c.data.email), order: String(c.order_number || ""), since: c.opened_at })))
  if (comms.error) errors.push(`CommsLayer: ${comms.error}`)
  // Each case as it is now: reading CommsLayer takes a while, and Angel may have answered in the thread meanwhile
  const stillWaiting = async (c: Case) => { const cur = await getCaseById(c.id); return cur && !cur.closed_at && (cur.status === "waiting_customer" || cur.status === "waiting_cs") ? cur : null }
  for (const old of waiting) {
    const f = comms.found.get(old.id)
    if (!f?.emailed_at) continue
    const c = await stillWaiting(old)
    if (!c) continue
    try {
      const contacted = c.fields.find((x) => x.k === "Customer contacted")?.v === "Yes"
      const d = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
      if (!contacted || !c.data.emailed_at) await patchCase(c, { ...addressEmailed(c), data: { emailed_at: f.emailed_at, comms_url: f.url }, log: `customer emailed ${d(f.emailed_at)} (seen in CommsLayer)`, by: "CommsLayer" })
      if (f.replied_at) {
        const cur = (await getCase("address", c.key)) || c
        await patchCase(cur, { ...lateReply(cur.data.note), data: { replied_at: f.replied_at }, needs_look: true, ...(withAngel(cur) ? { line: ANSWERED_LINE } : {}), log: `customer replied ${d(f.replied_at)} in CommsLayer: take the new address from there` })
      }
    } catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // Not emailed a day later: one reminder to Angel in the thread, only when CommsLayer could be read (never a guess)
  if (!comms.error) for (const old of waiting) {
    if (comms.found.get(old.id)?.emailed_at || !remindAngel(old)) continue
    const c = await stillWaiting(old)
    if (!c || !remindAngel(c)) continue
    try { await patchCase(c, { line: REMIND_LINE, log: "reminder to Angel: email the customer", data: { angel_reminded: new Date().toISOString() } }) }
    catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // Day cycle (SA-SCM-01: day 2 email, day 4 reminder, day 5 no answer = refund) + close when shipped / refunded
  const gone: { c: Case; numbers: string[] }[] = []
  for (const row of await openCases(["address"])) {
    let c = row
    try {
      const s = c.store && c.order_number ? await shopOrder(c.store, c.order_number) : null
      c = (await getCaseById(c.id)) || c // Angel's answer may have come in during this run
      if (c.closed_at) continue
      if (s && refundedOrCancelled(s)) { await patchCase(c, { status: "refunded", note: "refunded in Shopify" }); if (!trackingOf(s)) await stopOrder(c, "address problem, no answer from the customer"); closed++; continue } // already shipped: nothing left to cancel (as in closeIfGone)
      if (s && trackingOf(s)) {
        const t = trackingOf(s)
        // Shipped while it was on hold: not done, Angel still asks the customer (#51204 and #1098 were closed as "done")
        if (c.data.shipped_unchecked) { gone.push({ c, numbers: trackingNumbers(t) }); continue }
        const how = addressShipped(c, shippedAt(s))
        if (how === "done") { await patchCase(c, { status: "resolved", note: `shipped, ${t}`, set: { Tracking: t } }); closed++ }
        else await patchCase(c, how === "old" ? oldAddressPatch(c, t) : earlyPatch(c, t))
        continue
      }
      const days = (Date.now() - Date.parse(askedSince(c))) / (24 * H)
      const gotAddress = (c.fields.find((f) => f.k === "Correct address")?.v || "-") !== "-"
      if (noAnswerDay5({ days, status: c.status, gotAddress, repliedAt: c.data.replied_at })) await patchCase(c, { status: "waiting_cs", note: "day 5: no answer from the customer, refund and cancel" })
    } catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // Shipped too early, but the carrier says delivered: done. Only reads numbers 17TRACK already follows (no quota)
  if (gone.length) {
    const { tracks, errors: e17 } = await carrierTracks(gone.flatMap((x) => x.numbers), false).catch((e) => ({ tracks: new Map<string, CarrierTrack>(), errors: [String(e)] }))
    errors.push(...e17)
    for (const { c, numbers } of gone) {
      if (!allDelivered(numbers, tracks)) continue
      try { await patchCase(c, { status: "resolved", note: "delivered" }); closed++ }
      catch (e) { errors.push(`${c.title}: ${e instanceof Error ? e.message : String(e)}`) }
    }
  }
  // What both address checks saw this run (owner, 21 Dec 2026): saved for Supplier Cases, and a failed check is an error
  // on Automations (the 2-hourly price-deductions run lifts check.error to its top level)
  const fails = [feedError, ...sa.errors.map((e) => `Shopify's address check: ${e}`)].filter(Boolean) as string[]
  const check: AddressCheck = { at: new Date().toISOString(), shipgoods_feed: feedFound, shopify: sa.stats, opened, ...(fails.length ? { error: fails.join("; ").slice(0, 400) } : {}) }
  await getServiceClient().from("sync_status").upsert({ key: ADDRESS_CHECK_KEY, ran_at: check.at, ok: !check.error, result: check }, { onConflict: "key" }).then(() => undefined, () => undefined)
  return { opened, closed, errors, check }
}
export const ADDRESS_CHECK_KEY = "address-check"
export type AddressCheck = { at: string; shipgoods_feed: number; shopify: Record<string, AddressCheckStore>; opened: number; error?: string }

// ======================= CS log: W4 (out of stock), W6, W7, shipping problems =======================
const SINCE = "2026-12-13T00:00:00Z" // rows logged before this are not posted
type Row = { id: number; kind: "refund" | "credit"; created_at: string; store: string; order_number: string | null; reason: string; reason_note: string | null; logged_by?: string | null; items: { title?: string; variant?: string | null; qty?: number }[] }
const BAD_ITEM: Record<string, string> = { damaged: "Broken item", quality_defect: "Bad quality", not_as_described: "Not as described", wrong_item: "Wrong item", missing_item: "Missing item", extra_item: "Extra item", wrong_size_received: "Wrong size sent" }
const SIZING: Record<string, string> = { size_too_small: "Too small", size_too_big: "Too big", size_fit: "Doesn't fit" }
const SHIPPING: Record<string, string> = { not_received: "Never received", no_tracking: "No tracking", returned_to_sender: "Returned", shipping_returned: "Returned", refused_not_collected: "Refused", return_to_china: "Going back to China", late_delivery: "Very late" }
// The supplier's fault → the order's cost goes on the weekly credit list (W11)
const SUPPLIER_FAULT = new Set(["damaged", "quality_defect", "not_as_described", "wrong_item", "missing_item", "wrong_size_received", "not_received", "no_tracking"])

export async function syncCsLogCases(): Promise<{ opened: number; lines: number; errors: string[] }> {
  const db = getServiceClient()
  const errors: string[] = []
  // Every row, page by page (audit, 22 Dec 2026): with a limit of 500, oldest first, newer refunds were never read
  const readLog = <X,>(table: string, cols: string, what: string) => selectAll<X>(db, table, cols, (q) => q.gte("created_at", SINCE), "id")
    .catch((e) => { errors.push(`${what}: ${e instanceof Error ? e.message : String(e)}`); return [] as X[] })
  const [r, c] = await Promise.all([
    readLog<Omit<Row, "kind">>("cs_refunds", "id,created_at,store,order_number,reason,reason_note,logged_by,items", "refunds"),
    readLog<Omit<Row, "kind" | "items">>("cs_store_credits", "id,created_at,store,order_number,reason,reason_note,logged_by", "store credits"),
  ])
  // The log rows that already have their case, read once (not one database call per row)
  const handled = new Set<string>()
  try {
    for (const k of await selectAll<Pick<Case, "id" | "kind" | "key" | "data">>(db, "slack_cases", "id,kind,key,data", (q) => q.in("kind", ["bad_item", "sizing", "stuck", "change"]), "id"))
      for (const rowKey of (k.data?.rows as string[] | undefined) || []) handled.add(`${k.kind}|${k.key}|${rowKey}`)
  } catch (e) { return { opened: 0, lines: 0, errors: [...errors, `cases: ${e instanceof Error ? e.message : String(e)}`] } }
  const rows: Row[] = [
    ...r.map((x) => ({ ...x, kind: "refund" as const, items: Array.isArray(x.items) ? x.items : [] })),
    ...c.map((x) => ({ ...x, kind: "credit" as const, items: [] })),
  ].filter((x) => digits(x.order_number) && !STOPPED_STORES[x.store] && SHOPIFY_STORES[x.store])
    // never a guess: auto-imported refunds wait until CS checked the reason
    .filter((x) => !isGuessed(x))
  const sw = await loadUsadropSwitch()
  let opened = 0, lines = 0
  for (const x of rows) {
    const order = digits(x.order_number)
    const s = supplierOf(sw, x.store, order)
    const S = SUPPLIER_NAME[s]
    const rowKey = `${x.kind}:${x.id}`
    const item = x.items.filter((i) => i.title).map((i) => `${i.title}${i.variant ? ` (${i.variant})` : ""}`).join("; ") || "-"
    const said = cleanNote(x.reason_note).slice(0, 300) || "-" // without the import's marks (audit, 22 Dec 2026)
    const got = x.kind === "refund" ? "refund" : "store credit"
    let kind: "bad_item" | "sizing" | "stuck" | "change" | null = null
    let label = "", fields: Field[] = []
    if (BAD_ITEM[x.reason]) {
      kind = "bad_item"; label = BAD_ITEM[x.reason]
      fields = [{ k: "Item", v: item }, { k: "Customer said", v: said }, { k: "Customer got", v: got }, { k: "What went wrong", v: "-" }, { k: "Action required", v: `${S}, tell us what went wrong. The cost goes on the weekly credit list` }]
    } else if (SIZING[x.reason]) {
      kind = "sizing"; label = SIZING[x.reason]
      fields = [{ k: "Item", v: item }, { k: "Customer said", v: said }, { k: "Size", v: "-" }, { k: "Chest", v: "-" }, { k: "Length", v: "-" }, { k: "Waist", v: "-" }, { k: "Right size packed", v: "-" }, { k: "Action required", v: `${S}, measure the real item in this size` }]
    } else if (SHIPPING[x.reason]) {
      kind = "stuck"; label = SHIPPING[x.reason]
      fields = [{ k: "Item", v: item }, { k: "Customer said", v: said }, { k: "Customer got", v: got }, { k: "Action required", v: `${S}, where is the parcel? Proof of delivery if it was delivered` }]
    } else if (x.reason === "out_of_stock") {
      kind = "change"; label = "Cancel"
      fields = [{ k: "Request", v: "Cancel" }, { k: "Current order", v: item }, { k: "Reason", v: "out of stock, customer refunded" }, { k: "Supplier confirmed", v: "-" }, { k: "Action required", v: `${S}, don't ship this order and confirm` }]
    }
    if (!kind) continue
    try {
      const key = `${x.store}|${order}`
      if (handled.has(`${kind}|${key}|${rowKey}`)) continue
      const prev = await getCase(kind, key)
      const done = (prev?.data.rows as string[] | undefined) || []
      if (done.includes(rowKey)) continue
      // Owner 13 Dec 2026: customer problems reach only Angel, and Angel posts them in the supplier chat herself and
      // replies there. So these stay on the dashboard (who refunded what, and the supplier's-fault cost for the weekly
      // credits list) and are never posted by the bot: no second thread for the same order.
      if (prev) {
        await patchCase(prev, { data: { rows: [...done, rowKey], ...(SUPPLIER_FAULT.has(x.reason) ? { credit: true } : {}) }, log: `CS log: ${label.toLowerCase()}${said !== "-" ? ` ("${said}")` : ""}` })
        lines++
        continue
      }
      const res = await openCase({ kind, key, supplier: s, store: x.store, order_number: order, title: orderTitle(order, x.store, label), fields, data: { rows: [rowKey], reason: x.reason, dashboard_only: true, ...(SUPPLIER_FAULT.has(x.reason) ? { credit: true } : {}) } })
      if (res.created) { await patchCase(res.case, { status: "resolved", note: "Angel posts this in Slack herself" }); opened++ }
    } catch (e) { errors.push(`#${order}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { opened, lines, errors }
}

// ======================= W10 + W11: one "Supplier credits" message per supplier per week =======================
export const isoWeek = (d = new Date()) => {
  const t = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()))
  const n = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - n)
  const y = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  return `${t.getUTCFullYear()}-W${String(Math.ceil(((t.getTime() - y.getTime()) / 86400000 + 1) / 7)).padStart(2, "0")}`
}
// order "store|number": a line for the whole order. The rest is on a refunded order's COG at ShipGoods: shopify_id + from find
// its bills again, back = what was paid back already when we asked, own = the order's own message
type CreditItem = { key: string; text: string; amount: number | null; paid: boolean; order?: string; shopify_id?: string; from?: string; back?: number; own?: number }
const COG_LINE = /^(cancel|cogpart):/ // the COG of a refunded order (cogpart = of one product), with the exact billed amount
const FROM = "2026-12-01" // invoices from this date on (USAdrop started early Dec; older ShipGoods differences were handled by hand)

type SgLine = { title: string; quantity: number; unit_cost: number; quoted_unit: number | null; quote_src?: string | null; quote_date?: string | null }
type Inv = { id: number | string; date: string; store: string; order_id_in_shop: string; amount: number; has_price_discrepancy: boolean; quoted_total?: number | null; charged_quoted_lines?: number; items?: SgLine[] }
// Where a quote comes from, on every credit line (owner, 17 Dec 2026, after ShipGoods asked "Where is the price you
// quoted from?"). Only what the dashboard really knows: the source it read and the date it has.
const short = (t: string) => t.split(/\s+[–—-]\s+/)[0].trim().slice(0, 70)
const sgSource = (l: Pick<SgLine, "quote_src" | "quote_date">) =>
  l.quote_src === "shipgoods_sheet" ? `your quotation sheet${l.quote_date ? `, row dated ${l.quote_date}` : ""}`
    : l.quote_src === "quotation_tab" ? "the Quotation Sheet tab you filled in"
    : l.quote_src === "launch_sheet" ? "our launch sheet (not on your quotation sheet)"
    : "your quote"
const udSource = (src?: string | null, at?: string | null) => {
  const d = at ? `, ${day(at)}` : ""
  if (src === "listing-quote" || src === "import-quote" || src === "usadrop-quote") return `your quote sheet${d}`
  if (src === "quote-list") return `your quote on your Orders page${d}`
  if (src === "invoice") return `your price on your first invoice${d}`
  if (src === "agreed") return "your agreed price list"
  if (src === "owner") return `the price you gave us${at ? `, saved ${day(at)}` : ""}`
  return "your quote"
}
const SHEET_LINK: Record<Supplier, string> = {
  shipgoods: `Your quotation sheet: <https://docs.google.com/spreadsheets/d/${SG_QUOTE_SHEET_ID}/edit#gid=${SG_QUOTE_SHEET_GID}|open>`,
  usadrop: `Your quote sheet: <https://docs.google.com/spreadsheets/d/${QUOTE_SHEET_ID}/edit|open>`,
}
type SgInv = Inv & { discount?: number; items?: { quantity?: number }[] }

export async function syncCreditCases(origin: string, headers: Record<string, string>): Promise<{ items: number; errors: string[] }> {
  const errors: string[] = []
  const items: Record<Supplier, CreditItem[]> = { usadrop: [], shipgoods: [] }
  const billOrder = new Map<string, string>() // ShipGoods bill id → its order, of the orders asked back in full
  let cogErr = false, unreadStores = new Set<string>(), settledCog = new Set<string>() // refunded orders with nothing to ask here: paid back, not billed, or asked on their own message
  // Every line names its product (owner, 22 Dec 2026)
  const named = (lines: Parameters<typeof productList>[0]) => { const p = productList(lines); return p && `, ${p}` }
  const withProduct = new Map<string, () => Promise<string>>()
  let sgInvoices: SgInv[] | null = null
  // ShipGoods: billed above its own quote (over $0.50, the whole order; owner 15 Dec 2026: no 3% part). Only when we paid MORE.
  try {
    const res = await fetch(`${origin}/api/supplier-data`, { headers, cache: "no-store" })
    const j = await res.json().catch(() => null)
    if (!res.ok || !j) throw new Error(j?.error || `supplier-data HTTP ${res.status}`)
    if (!j.stale) {
      sgInvoices = (j.invoices || []) as SgInv[]
      const extra = (i: Inv) => (i.charged_quoted_lines ?? i.amount) - (i.quoted_total ?? 0)
      for (const i of (j.invoices || []) as Inv[]) {
        // No start date (owner, 17 Dec 2026: "if we pay more always always send it in slack"): the 24-29 Nov orders
        // were left out by a 1 Dec start date and never posted
        if (!i.has_price_discrepancy || STOPPED_STORES[i.store]) continue
        const e = extra(i)
        if (!(e > 0.5)) continue
        const head = `#${i.order_id_in_shop} (${brand(i.store)}, ${day(i.date)})`
        const billed = usd(i.charged_quoted_lines ?? i.amount), quote = usd(i.quoted_total ?? 0)
        const q = (i.items || []).filter((l) => l.quoted_unit != null)
        const none = (i.items || []).filter((l) => l.quoted_unit == null)
        let text = q.length === 1
          ? `${head}: ${short(q[0].title)}${q[0].quantity > 1 ? ` x${q[0].quantity}` : ""}, billed ${billed}, your quote ${quote} (+${usd(e)}). Quote from: ${sgSource(q[0])}`
          : q.length > 1
            ? `${head}: billed ${billed}, your quote ${quote} (+${usd(e)}): ${q.map((l) => `${short(l.title)} ${usd(l.unit_cost)} vs ${usd(l.quoted_unit || 0)}${l.quantity > 1 ? ` x${l.quantity}` : ""} (${sgSource(l)})`).join("; ")}`
            : `${head}${named((i.items || []).map((l) => ({ title: l.title, qty: l.quantity })))}: billed ${billed}, your quote ${quote} (+${usd(e)})`
        if (q.length && none.length) text += `. The other item${none.length > 1 ? "s" : ""} (${none.map((l) => short(l.title)).join(", ")}) ${none.length > 1 ? "have" : "has"} no quote and ${none.length > 1 ? "are" : "is"} not counted`
        items.shipgoods.push({ key: `over:${i.id}`, paid: true, amount: r2(e), text })
      }
    }
  } catch (e) { errors.push(`ShipGoods invoices: ${e instanceof Error ? e.message : String(e)}`) }
  // ShipGoods: billed above a price we agreed in #price-deductions (Coach Kevin, 13 Dec 2026: "track that from now on
  // 14.70 is charged"). Per item: what ShipGoods billed for the line ÷ quantity vs the agreed price, only orders billed on
  // or after the day it was agreed, only when we paid MORE (over $0.50). A cheaper multi-item price is never posted.
  try {
    const db = getServiceClient()
    const sw = await loadUsadropSwitch()
    const { data: flags } = await db.from("cs_product_flags").select("store,product_title,data").eq("kind", "price") // also asked again for a lower price: until then the agreed one counts (31 Dec 2026)
    const agreed = ((flags || []) as { store: string; product_title: string; data: { agreed_price?: number; agreed_at?: string } | null }[])
      .filter((f) => Number(f.data?.agreed_price) > 0 && f.data?.agreed_at && !hasSwitched(sw, f.store) && !STOPPED_STORES[f.store])
    if (agreed.length) {
      const from = agreed.map((f) => String(f.data!.agreed_at).slice(0, 10)).sort()[0]
      const byKey = new Map(agreed.map((f) => [`${f.store}|${titleKey(f.product_title)}`, f]))
      for (const o of await fetchOrderCostItems(from > FROM ? from : FROM, new Date().toISOString().slice(0, 10))) {
        const store = mapStoreName(o.store_name || "")
        for (const li of o.items || []) {
          const f = byKey.get(`${store}|${titleKey(li.title)}`)
          if (!f || !(li.quantity > 0) || o.bill_date < String(f.data!.agreed_at).slice(0, 10)) continue
          const p = Number(f.data!.agreed_price)
          const unit = Math.abs(Number(li.product_cost) || 0) / li.quantity
          if (!(unit - p > 0.5)) continue
          const ord = o.order_id_in_shop || o.order_number || o.order_id
          items.shipgoods.push({ key: `sg-agreed:${o.id}:${titleKey(li.title)}`, paid: true, amount: r2((unit - p) * li.quantity), text: `#${String(ord).replace(/^#/, "")} ${short(li.title)} (${brand(store)}, ${day(o.bill_date)}): billed ${usd(unit)}, agreed ${usd(p)} (+${usd((unit - p) * li.quantity)}${li.quantity > 1 ? `, ${li.quantity} pcs` : ""}). Agreed in #price-deductions on ${day(String(f.data!.agreed_at))}` })
        }
      }
    }
  } catch (e) { errors.push(`ShipGoods agreed prices: ${e instanceof Error ? e.message : String(e)}`) }
  // USAdrop: billed above the agreed price / its own order quote; quotes above the agreed price (not paid yet)
  try {
    for (const f of await findAboveAgreed()) {
      if (f.date && f.date < FROM) continue
      const ord = f.order ? `#${String(f.order).replace(/^#/, "")} ` : ""
      if (f.kind === "over_quote") items.usadrop.push({ key: f.key, paid: true, amount: r2(f.charged - f.agreed), text: `${ord}(${brand(f.store)})${named(f.lines)}: billed ${usd(f.charged)}, your quote for this order ${usd(f.agreed)} (+${usd(f.charged - f.agreed)})` })
      else if (f.kind === "billed") items.usadrop.push({ key: f.key, paid: true, amount: r2((f.charged - f.agreed) * (f.qty || 1)), text: `${ord}${short(f.title)} (${brand(f.store)}): billed ${usd(f.charged)}, agreed ${usd(f.agreed)} (+${usd((f.charged - f.agreed) * (f.qty || 1))}${(f.qty || 1) > 1 ? `, ${f.qty} pcs` : ""}) (your agreed price list)` })
      else items.usadrop.push({ key: f.key, paid: false, amount: null, text: `${ord}${short(f.title)} (${brand(f.store)}): quote ${usd(f.charged)}, agreed ${usd(f.agreed)} (your agreed price list; not paid yet: please fix the quote)` })
    }
  } catch (e) { errors.push(`USAdrop agreed prices: ${e instanceof Error ? e.message : String(e)}`) }
  // USAdrop: an invoiced order billed above the products' USAdrop quote (COGS Invoices → "Above quote"). Owner, 14 Dec 2026:
  // these go to Slack too. Whole order (quoted items only), only when we paid MORE: over $0.50.
  try {
    for (const o of await billedWithQuotes(1000)) {
      if ((o.paid_date || o.order_date || "") < FROM || STOPPED_STORES[o.store]) continue
      // Quotes: USAdrop's quote list, the agreed list, a price the owner typed from USAdrop, and (owner, 16 Dec 2026:
      // "count them") the price USAdrop billed the first time, which is locked after that, so billing more later is asked back
      const q = o.lines.filter((l) => l.quote_usd != null)
      const billed = q.reduce((s, l) => s + l.unit_usd * l.qty, 0)
      const quote = q.reduce((s, l) => s + (l.quote_usd || 0) * l.qty, 0)
      const e = billed - quote
      if (!(e > 0.5)) continue
      const over = q.filter((l) => l.status === "over").map((l) => `${short(l.title)} ${usd(l.unit_usd)} vs ${usd(l.quote_usd || 0)}${l.qty > 1 ? ` x${l.qty}` : ""} (${udSource(l.quote_src, l.quote_at)})`)
      items.usadrop.push({ key: `usd-over:${o.store}:${o.order_key}`, paid: true, amount: r2(e), text: `${o.order_name} (${brand(o.store)}, ${day(o.paid_date || o.order_date)})${over.length ? "" : named(q)}: billed ${usd(billed)}, your quote ${usd(quote)} (+${usd(e)})${over.length ? `: ${over.join("; ")}` : ""}` })
    }
  } catch (e) { errors.push(`USAdrop invoices vs quote: ${e instanceof Error ? e.message : String(e)}`) }
  // USAdrop: a PAID order (paid in USAdrop's order list, or marked paid) whose items cost more than the products' saved
  // USAdrop price, before its invoice is uploaded. Owner, 17 Dec 2026: "if we pay more always always sent it in slack"
  // (#1243 and #1244 were paid above their product price and nothing was posted: only invoices were checked). Same rule
  // and key as the invoice check above (whole order, priced items only, over $0.50), so an order is posted once: its
  // invoice later finds the line already listed.
  try {
    const [oq, prices, inv] = await Promise.all([loadOrderQuotes(), loadUsadropPrices(), readInvoiceOrders()])
    const saved = new Map(prices.rows.map((r) => [`${r.store}|${r.product_id}`, r]))
    const invoiced = new Set(inv.orders.map((o) => `${o.store}|${digits(o.order_key)}`))
    for (const q of Array.from(oq.values())) {
      if (!q.paid_at || STOPPED_STORES[q.store] || (q.date || "") < FROM || invoiced.has(`${q.store}|${digits(q.order_key)}`)) continue
      const priced = q.lines.flatMap((l) => {
        const p = l.product_id ? prices.map.get(`${q.store}|${l.product_id}`) : undefined
        return p != null && p > 0 ? [{ l, p }] : []
      })
      const paid = priced.reduce((s, x) => s + x.l.unit_usd * x.l.qty, 0)
      const price = priced.reduce((s, x) => s + x.p * x.l.qty, 0)
      const e = paid - price
      if (!(e > 0.5)) continue
      const over = priced.filter((x) => x.l.unit_usd - x.p > 0.005).map((x) => {
        const r = x.l.product_id ? saved.get(`${q.store}|${x.l.product_id}`) : undefined
        return `${short(x.l.title)} ${usd(x.l.unit_usd)} vs ${usd(x.p)}${x.l.qty > 1 ? ` x${x.l.qty}` : ""} (${udSource(r?.updated_by, r?.updated_at)})`
      })
      items.usadrop.push({ key: `usd-over:${q.store}:${q.order_key}`, paid: true, amount: r2(e), text: `${q.order} (${brand(q.store)}, ${day(q.date)}): paid ${usd(paid)}, your price ${usd(price)} (+${usd(e)})${over.length ? `: ${over.join("; ")}` : ""}` })
    }
  } catch (e) { errors.push(`USAdrop paid orders vs price: ${e instanceof Error ? e.message : String(e)}`) }
  // Cancelled after USAdrop billed it (owner, 16 Dec 2026: "when an order is cancelled we should get COGS back and
  // confirm in Slack"). An order on a USAdrop invoice that is cancelled in Shopify and never shipped: we paid for goods
  // that didn't go out, so the whole billed amount is asked back on this week's credits message. checkCredits() below
  // confirms it in the thread once a later invoice shows it taken off. A refunded order that did ship comes from
  // refund-cog.ts below. Real numbers only: the amount is the invoice's billed_usd, never an estimate.
  try {
    const { orders: billed } = await readInvoiceOrders()
    const byStore = new Map<string, Map<string, (typeof billed)[number]>>()
    for (const o of billed) {
      if ((o.paid_date || o.order_date || "") < FROM || STOPPED_STORES[o.store] || !(o.billed_usd > 0)) continue
      if (!byStore.has(o.store)) byStore.set(o.store, new Map())
      byStore.get(o.store)!.set(digits(o.order_key), o)
    }
    for (const [store, inv] of Array.from(byStore.entries())) {
      // Cancelled, or refunded in full / voided without pressing Cancel: both mean the customer got everything back
      const seen = new Set<number>()
      const list: ShopOrder[] = []
      for (const q of ["status=cancelled", "status=any&financial_status=refunded", "status=any&financial_status=voided"]) {
        const j = await shopify<{ orders: ShopOrder[] }>(store, `orders.json?${q}&created_at_min=${FROM}T00:00:00Z&limit=250&fields=id,name,cancelled_at,financial_status,updated_at,fulfillments`)
        if ((j.orders || []).length >= 250) errors.push(`${store}: 250+ orders for ${q} since ${FROM}, only the first 250 checked`)
        for (const so of j.orders || []) if (!seen.has(so.id)) { seen.add(so.id); list.push(so) }
      }
      for (const so of list) {
        const o = inv.get(digits(so.name))
        if (!o || !refundedOrCancelled(so)) continue
        const shipped = (so.fulfillments || []).some((f) => f.status !== "cancelled" && f.status !== "failure" && f.status !== "error")
        if (shipped) continue
        items.usadrop.push({ key: `cancel:${store}:${digits(o.order_key)}`, order: `${store}|${digits(o.order_key)}`, paid: true, amount: r2(o.billed_usd), text: `${o.order_name} (${brand(store)})${named(o.lines)}: ${so.cancelled_at ? `cancelled on ${day(so.cancelled_at)}` : "refunded in full"} before it shipped, but billed ${usd(o.billed_usd)}${o.file ? ` on ${o.file}` : ""}. Please credit the full ${usd(o.billed_usd)}` })
      }
    }
  } catch (e) { errors.push(`USAdrop cancelled orders: ${e instanceof Error ? e.message : String(e)}`) }
  // What is on a credits message already
  const db = getServiceClient()
  // Not readable = we don't know what was asked before: nothing is added this run, or every order would be asked back a
  // second time (audit, 22 Dec 2026)
  const { data: all, error: allErr } = await db.from("slack_cases").select("data").eq("kind", "credits").limit(500)
  if (allErr) errors.push(`earlier credits messages: ${allErr.message}`)
  // Orders whose whole cost was already asked back. Lines from before 23 Dec 2026 don't name their order: a cancel line has
  // it in its key, a refund line has its case
  const wholeOrder = new Set<string>(), partOrder = new Set<string>()
  const posted = ((all || []) as { data: { items?: CreditItem[] } }[]).flatMap((r) => r.data?.items || [])
  for (const i of posted) { const k = i.order || (i.key.startsWith("cancel:") ? orderOfKey(i.key) : null); if (k) (i.key.startsWith("cogpart:") ? partOrder : wholeOrder).add(k) }
  const ids = posted.filter((i) => !i.order && /^refund:\d+$/.test(i.key)).map((i) => Number(i.key.slice(7)))
  let ordersErr = false
  for (let i = 0; i < ids.length && !allErr && !ordersErr; i += 200) {
    const { data: rows, error } = await db.from("slack_cases").select("id,store,order_number").in("id", ids.slice(i, i + 200))
    if (error) { ordersErr = true; errors.push(`orders on earlier credits messages: ${error.message}`) }
    for (const r of (rows || []) as { store: string; order_number: string }[]) wholeOrder.add(`${r.store}|${digits(r.order_number)}`)
  }
  // The COG of every refunded order (refund-cog.ts; owner, 24 Dec 2026: "all refunds sent a message in slack about it that we
  // need COG refunded also"), also when it was delivered or can't be stopped: exactly what they billed for it and didn't pay
  // back. One that waits for an answer on its own message isn't asked here too.
  if (!allErr && !ordersErr) try {
    const { claims, asked, none, unread, errors: cogErrors } = await cogClaims(new Set([...Array.from(wholeOrder), ...Array.from(partOrder)]))
    errors.push(...cogErrors)
    items.usadrop = items.usadrop.filter((i) => !(i.key.startsWith("cancel:") && (asked.has(i.order || "") || none.has(i.order || ""))))
    unreadStores = unread
    settledCog = new Set([...Array.from(asked), ...Array.from(none)])
    for (const c of claims) {
      const order = `${c.store}|${digits(c.order)}`
      const key = c.part.full ? `cancel:${c.store}:${digits(c.order)}` : `cogpart:${c.store}:${digits(c.order)}:${c.part.lines.reduce((n, l) => n + l.qty, 0)}`
      if (items[c.supplier].some((i) => i.key === key)) continue
      if (c.part.full) for (const id of c.bill_ids) billOrder.set(id, order)
      // Only what they billed for: no "Skip the line" or a free gift
      const paidFor = c.part.lines.filter((l) => c.bill.lines.some((b) => b.cost > 0 && b.title.trim().toLowerCase() === l.title.trim().toLowerCase()))
      items[c.supplier].push({ key, order, paid: true, amount: c.amount, text: cogLine({ order: c.order, store: brand(c.store), what: productList(paidFor.length ? paidFor : c.part.lines), full: c.part.full, amount: c.amount, on: c.on || (c.from ? `billed ${day(c.from)}` : "") }),
        ...(c.supplier === "shipgoods" ? { shopify_id: c.shopify_id, from: c.from, back: c.bill.back } : {}), ...(c.own ? { own: c.own.id } : {}) })
    }
  } catch (e) {
    // Not known what was asked on an order's own message: no cancelled or refunded order goes out this run
    items.usadrop = items.usadrop.filter((i) => !i.key.startsWith("cancel:")); cogErr = true
    errors.push(`COG of refunded orders: ${e instanceof Error ? e.message : String(e)}`)
  }
  // Refunds that were the supplier's fault (W11): the amount is what the supplier billed for that order (we don't guess it)
  for (const c of cogErr ? [] : [...(await openCases(["bad_item", "stuck", "sizing"])), ...(await recentClosed(["bad_item", "stuck", "sizing"]))]) {
    if (!c.data.credit || !c.order_number || !c.store || unreadStores.has(c.store) || settledCog.has(`${c.store}|${digits(c.order_number)}`)) continue
    const text = (products: string) => `#${c.order_number} (${brand(c.store!)})${products && `, ${products}`}: ${c.title.split(" — ")[1] || "supplier's fault"}, customer refunded. Credit what you billed for this order`
    const key = `refund:${c.id}`
    items[c.supplier].push({ key, order: `${c.store}|${digits(c.order_number)}`, paid: true, amount: null, text: text("") })
    // The product, read from the Shopify order only when the line goes out (not for every old refund, every run)
    withProduct.set(key, async () => {
      const logged = c.fields.find((f) => f.k === "Item")?.v || ""
      const o = await shopOrder(c.store!, c.order_number!)
      return text(o ? productList(refundedLines(productLines(o), logged).map((l) => ({ title: l.title, variant: l.variant_title, qty: l.quantity }))) : logged === "-" ? "" : logged)
    })
  }
  // Add what isn't on any credits message yet to this week's message. Owner (14 Dec 2026: "we only need to send it
  // once"): one order line is posted once, however it was found (invoice, pasted order quote, saved quote), and a
  // product's quote without an order is skipped once that product is already listed for an order.
  const listed = new Set<string>(((all || []) as { data: { items?: { key: string }[] } }[]).flatMap((r) => (r.data?.items || []).map((i) => creditId(i.key))))
  const listedProducts = new Set(Array.from(listed).map(productOf).filter(Boolean) as string[])
  // An order already asked back another way (agreed price, order quote) is not asked twice
  const rawKeys = ((all || []) as { data: { items?: { key: string }[] } }[]).flatMap((r) => (r.data?.items || []).map((i) => i.key))
  const listedOrders = new Set(rawKeys.map(orderOfKey).filter(Boolean) as string[])
  for (const i of items.usadrop) if (!i.key.startsWith("usd-over:")) { const k = orderOfKey(i.key); if (k) listedOrders.add(k) }
  // A refunded order: ask what they billed minus what was already asked back for that order another way (billed too much).
  // A ShipGoods line names their bill, not the order
  const orderFor = (key: string) => orderOfKey(key) || billOrder.get(/^(?:over|sg-agreed):([^:]+)/.exec(key)?.[1] || "") || null
  const askedBefore = new Map<string, number>()
  for (const r of (all || []) as { data: { items?: CreditItem[] } }[]) for (const i of r.data?.items || []) {
    const k = orderFor(i.key)
    if (k && !i.key.startsWith("cancel:") && i.paid && i.amount) askedBefore.set(k, r2((askedBefore.get(k) || 0) + i.amount))
  }
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) {
    const cancelled = new Set(items[s].filter((i) => i.key.startsWith("cancel:")).map((i) => orderFor(i.key)!))
    items[s] = items[s].filter((i) => i.key.startsWith("cancel:") || !cancelled.has(orderFor(i.key) || "")).map((i) => {
      const before = COG_LINE.test(i.key) && i.amount != null && !listed.has(creditId(i.key)) ? askedBefore.get(orderFor(i.key)!) || 0 : 0
      if (!before) return i
      const rest = r2((i.amount || 0) - before)
      return { ...i, amount: rest, text: `${i.text.replace(/\. Please credit the full .*$/, "")}. ${usd(before)} of it was already asked back on an earlier message, so please credit the other ${usd(rest)}` }
    }).filter((i) => !COG_LINE.test(i.key) || (i.amount == null ? !partOrder.has(i.order || "") : i.amount > 0.5))
  }
  items.usadrop = items.usadrop.filter((i) => !i.key.startsWith("usd-over:") || !listedOrders.has(orderOfKey(i.key)!) || listed.has(i.key))
  let added = 0
  for (const s of (ordersErr || allErr ? [] : ["usadrop", "shipgoods"]) as Supplier[]) {
    const nowProducts = new Set(items[s].map((i) => creditId(i.key)).filter((id) => id.startsWith("line|")).map(productOf).filter(Boolean) as string[])
    let fresh = oneClaimPerOrder(items[s].filter((i) => {
      const id = creditId(i.key)
      if (listed.has(id)) return false // two lines of one product in one order (other colours) both stay: only earlier posts block
      if (id.startsWith("product|")) { const pr = productOf(id)!; if (listedProducts.has(pr) || nowProducts.has(pr)) return false }
      return true
    }), wholeOrder, partOrder)
    // The product on a refund line: the order can't be read now = the line waits for the next run instead of going out
    // without it (it's posted only once)
    const ready: CreditItem[] = []
    for (const i of fresh) {
      try { ready.push({ ...i, text: (await withProduct.get(i.key)?.()) || i.text }) }
      catch (e) { errors.push(`${i.text.split(":")[0]}: products not read, on the credits message next run (${e instanceof Error ? e.message : String(e)})`) }
    }
    fresh = ready
    if (!fresh.length) continue
    const week = isoWeek()
    const key = `${s}|${week}`
    const prev = await getCase("credits", key)
    const list = [...((prev?.data.items as CreditItem[] | undefined) || []), ...fresh]
    const sum = (l: CreditItem[]) => r2(l.filter((i) => i.paid && i.amount != null).reduce((t, i) => t + (i.amount || 0), 0))
    const cogs = list.filter((i) => COG_LINE.test(i.key))
    const money = sum(list.filter((i) => !COG_LINE.test(i.key)))
    const refunds = list.filter((i) => i.key.startsWith("refund:")).length
    const quotes = list.filter((i) => !i.paid).length
    const fields: Field[] = [
      { k: "Paid too much", v: money ? usd(money) : "-" },
      { k: "Refunds to credit", v: refunds ? `${refunds} order${refunds === 1 ? "" : "s"} (what you billed for them)` : "-" },
      ...(cogs.length ? [{ k: "COG to refund", v: `${usd(sum(cogs))} for ${cogs.length} order${cogs.length === 1 ? "" : "s"}, the customer${cogs.length === 1 ? " is" : "s are"} already refunded` }] : []),
      ...(quotes ? [{ k: "Quotes too high", v: String(quotes) }] : []),
      { k: "Orders", v: `${list.filter((i) => i.paid).length} (list in the thread)` },
      { k: "Quotes from", v: `each line says where. ${SHEET_LINK[s]}` },
      { k: "Action required", v: `${SUPPLIER_NAME[s]}, take it off the next invoice${quotes ? " and fix the quotes" : ""}` },
    ]
    const linesOut = fresh.map((i) => `• ${i.text}`).join("\n")
    try {
      if (prev) await patchCase(prev, { fields, data: { items: list }, line: linesOut, ...(CLOSED.includes(prev.status) ? { status: "waiting_supplier", note: null } : {}) })
      else await openCase({ kind: "credits", key, supplier: s, title: `Supplier credits, week ${week.split("-W")[1]}`, fields, data: { items: list }, firstLines: [linesOut] })
      added += fresh.length
      // The order's own message ("can't be stopped, COG refund still open") is answered by this line: only its status changes
      for (const i of fresh.filter((x) => x.own)) {
        const c = await getCaseById(i.own!)
        if (c && !c.closed_at) await patchCase(c, { status: "resolved", note: `COG asked back on Supplier credits, week ${week.split("-W")[1]}` })
      }
    } catch (e) { errors.push(`credits ${s}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  await checkCredits(sgInvoices).catch((e) => errors.push(`credit check: ${e instanceof Error ? e.message : String(e)}`))
  // What this run saw (home to-do: an overpaid order is only a to-do when a run saw it and it's still not posted)
  await db.from("sync_status").upsert({ key: "credits-sync", ran_at: new Date().toISOString(), ok: !errors.length,
    result: { errors, shipgoods_over: items.shipgoods.filter((i) => i.key.startsWith("over:")).map((i) => i.key.slice(5)) } }, { onConflict: "key" })
  return { items: added, errors }
}

// store|order of a credit line's key (usd-over / cancel / cogpart / slack:quote:billed / slack:agreed:billed|qorder)
function orderOfKey(key: string): string | null {
  const p = key.split(":")
  if ((p[0] === "usd-over" || p[0] === "cancel" || p[0] === "cogpart") && p.length >= 3) return `${p[1]}|${digits(p[2])}`
  if (p[0] === "slack" && (p[1] === "quote" || p[1] === "agreed") && (p[2] === "billed" || p[2] === "qorder") && p.length >= 5) return `${p[3]}|${digits(p[4])}`
  return null
}

// ---- Back-check (owner, 14 Dec 2026: "always check if we got the difference back / deducted") ----
// Real invoice data only: what USAdrop took off on invoices uploaded after the credits message (Discount column or a
// negative row), oldest message first. Enough seen → done. Supplier says "credited" but a newer invoice shows less →
// asked again in the thread (once per invoice).
// ShipGoods: every order gets exactly $2 off per extra item ($2 × (items − 1); 971 of 984 invoices, the rest less, never
// more, checked 14 Dec 2026). So only a discount ABOVE that is a credit: exact, from ShipGoods' own invoice numbers.
export type CreditCheck = { owed: number; seen: number; files: string[]; checked_upload?: string | null; at: string }
async function checkCredits(sgInvoices: SgInv[] | null): Promise<void> {
  const db = getServiceClient()
  const { data, error } = await db.from("slack_cases").select("*").eq("kind", "credits").order("opened_at", { ascending: true }).limit(200)
  if (error) throw new Error(error.message) // not "no credits to check" (audit, 22 Dec 2026)
  const cases = (data || []) as Case[]
  if (!cases.length) return
  const [credits, inv] = await Promise.all([readInvoiceCredits(), readInvoiceOrders().catch(() => ({ orders: [] as { uploaded_at: string; file: string }[] }))])
  const lastUpload = (inv.orders as { uploaded_at: string }[]).reduce((m, o) => (o.uploaded_at > m ? o.uploaded_at : m), "")
  const pools: Record<Supplier, { at: string; file: string; usd: number; left: number }[]> = {
    usadrop: credits.filter((c) => c.usd > 0).sort((a, b) => a.at.localeCompare(b.at)).map((c) => ({ at: c.at, file: c.file, usd: c.usd, left: c.usd })),
    shipgoods: (sgInvoices || []).map((i) => {
      const n = (i.items || []).reduce((t, l) => t + (Number(l.quantity) || 0), 0)
      const extra = r2((Number(i.discount) || 0) - 2 * Math.max(0, n - 1))
      return { at: `${i.date}T23:59:59.000Z`, file: `ShipGoods #${i.order_id_in_shop} (${i.date})`, usd: extra, left: extra }
    }).filter((c) => c.usd > 0.005).sort((a, b) => a.at.localeCompare(b.at)),
  }
  // Newest invoice we know of per supplier: a "credited" is checked against invoices after it
  const newest: Record<Supplier, string> = { usadrop: lastUpload, shipgoods: (sgInvoices || []).reduce((m, i) => (i.date > m ? i.date : m), "") ? `${(sgInvoices || []).reduce((m, i) => (i.date > m ? i.date : m), "")}T23:59:59.000Z` : "" }
  for (const c of cases) {
    const owed = r2(((c.data.items as CreditItem[] | undefined) || []).filter((i) => i.paid && i.amount != null).reduce((t, i) => t + (i.amount || 0), 0))
    if (!(owed > 0)) continue
    let seen = 0
    const files = new Set<string>()
    {
      // Credits on invoices after this message, oldest first; what one message used is not counted again
      if (c.supplier === "shipgoods" && !sgInvoices) continue // ShipGoods didn't answer this run: check next run
      // The COG of a refunded order comes back on that order's own bill (a positive row), not as a discount on a later one
      const onBill = CLOSED.includes(c.status) ? [] : ((c.data.items as CreditItem[] | undefined) || []).filter((i) => i.shopify_id && i.amount)
      if (onBill.length) {
        const bills = await shipgoodsBills(onBill.map((i) => i.from || c.opened_at).sort()[0])
        const paid = onBill.map((i) => Math.min(i.amount!, Math.max(0, (billOf(bills.get(i.shopify_id!))?.back || 0) - (i.back || 0)))).filter((n) => n > 0.005)
        if (paid.length) { seen = paid.reduce((t, n) => t + n, 0); files.add(`refund on ${paid.length} order${paid.length === 1 ? "" : "s"}`) }
      }
      for (const cr of pools[c.supplier]) {
        if (cr.at < c.opened_at || cr.left <= 0.005 || seen >= owed - 0.005) continue
        const take = Math.min(cr.left, owed - seen)
        cr.left -= take; seen += take; files.add(cr.file)
      }
    }
    seen = r2(seen)
    const prev = c.data.credit_check as CreditCheck | undefined
    const check: CreditCheck = { owed, seen, files: Array.from(files), checked_upload: prev?.checked_upload ?? null, at: new Date().toISOString() }
    if (CLOSED.includes(c.status)) continue
    const said = c.fields.find((f) => f.k === "Credited")?.v
    // Refunds to credit have no amount until the supplier says it: paying back the overpaid part doesn't finish those
    // (audit, 22 Dec 2026). The case then stays open for Keano's "Credit received".
    const { covered, done } = creditState((c.data.items as CreditItem[] | undefined) || [], seen, owed)
    if (done) {
      await patchCase(c, { status: "resolved", note: `credit seen on the invoice: ${usd(seen)}`, data: { credit_check: check }, line: `We see ${usd(seen)} taken off on your invoice (${check.files.join(", ")}). That covers the ${usd(owed)}. Thank you.` })
      continue
    }
    if (c.status === "checking" && said && !covered) {
      const since = [...(c.history || [])].reverse().find((h) => /checking the next invoice/.test(h.text))?.at || String(c.data.status_at || c.data.last_reply_at || c.supplier_replied_at || c.opened_at) // when they said it, not their first reply (31 Dec 2026)
      // An invoice came in after "credited" and it doesn't show the money: ask again, once per invoice. ShipGoods bills
      // daily, so it gets one full day after its reply before we ask again.
      const last = newest[c.supplier]
      const after = c.supplier === "shipgoods" ? new Date(Date.parse(since) + 86400000).toISOString() : since
      if (last && last > after && prev?.checked_upload !== last) {
        await patchCase(c, { status: "waiting_supplier", note: `credited says ${SUPPLIER_NAME[c.supplier]}, invoices show ${usd(seen)} of ${usd(owed)}`, data: { credit_check: { ...check, checked_upload: last } }, line: `You wrote credited, but the invoices after that show ${usd(seen)} taken off, not ${usd(owed)}. Please take the ${usd(r2(owed - seen))} off the next invoice and reply "Credited: amount, On invoice: invoice or order number".` })
        continue
      }
    }
    if (!prev || prev.seen !== check.seen || prev.owed !== check.owed) await setCaseData(c.id, { credit_check: check }) // on the row as it is now (audit, 20 Dec 2026)
  }
}

// Same order + same product = the same credit line, whatever found it. Old keys (slack:agreed:billed|qorder:store:order:title,
// slack:agreed:quoted:store:title:price) map to it too, so lines already posted are never posted again.
const T = 30 // the first letters of the product name: invoice, quote list and agreed list titles all start with it
function creditId(key: string): string {
  const p = key.split(":")
  if (p[0] === "slack" && p[1] === "agreed" && (p[2] === "billed" || p[2] === "qorder") && p.length >= 6) return `line|${p[3]}|${p[4]}|${p.slice(5).join(":").slice(0, T)}`
  if (p[0] === "slack" && p[1] === "agreed" && p[2] === "quoted" && p.length >= 6) return `product|${p[3]}|${p.slice(4, -1).join(":").slice(0, T)}`
  return key
}
const productOf = (id: string): string | null => {
  const p = id.split("|")
  if (p[0] === "line") return `${p[1]}|${p[3]}`
  if (p[0] === "product") return `${p[1]}|${p[2]}`
  return null
}

async function recentClosed(kinds: Case["kind"][]): Promise<Case[]> {
  // By last change, not by closing date (audit, 22 Dec 2026): a refund logged on a case that closed weeks ago was missed.
  // Closed ones only: the open ones are read by openCases, and twice = the same refund asked back twice
  const since = new Date(Date.now() - 14 * 86400000).toISOString()
  return selectAll<Case>(getServiceClient(), "slack_cases", "*", (q) => q.in("kind", kinds).not("closed_at", "is", null).gte("updated_at", since), "id")
}
