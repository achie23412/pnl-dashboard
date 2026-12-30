// ShipGoods check, the rules (no reading or saving here; that is shipgoods-check.ts). Every bill against the parcel, their price
// list and the $2 per extra item, and every dollar against their balance (owner, 30 Dec 2026: "this should be added to the
// dashboard cogs", "so its standard and shown automatic, should link to dashboard so synced fully"). A mistake needs proof: what
// can't be proven stands under "Ask first", what isn't known says so. Amounts in USD, as billed.
import { SHIPGOODS_SHOP_MAP } from "@/lib/constants"
import type { OrderCostItem, SGOrder } from "@/lib/shipgoods"
import { CHECKED, CHECKED_OK, CHECKED_TO_ID, CREDITS, EURO_PAYMENTS, NOT_SENT } from "@/lib/shipgoods-checked"

export type Item = { p: string; v: string; t: string; n: number; u: number } // product, variant, title, how many, price each
export type OrderInfo = { st: string; pt: number | null; cur: string; trk: string[]; sent: Record<string, number> | null } // sent null = the parcel has no item lines
// A bill that isn't proven right yet, or that is wrong. price = the price list check: undefined = not done yet
export type OpenBill = { id: number; order: string; shop: number; no: string; day: string; usd: number; disc: number; fee: number; items: Item[]; info?: OrderInfo; gone?: boolean; twice?: boolean; price?: { over: number; kind: "price" | "lowered"; text: string } | null }
export type Refund = { id: number; order: string; shop: number; no: string; day: string; usd: number }
export type Extra = { id: number; day: string; usd: number; note: string } // a charge without an order: a resend
export type Bill = [order: string, shop: number, no: string, day: string, usd: number]
export type DaySum = { net: number; s: Record<string, [n: number, charged: number, back: number]> } // net = what the balance moved; s = per shop
export type SlackLine = { store: string | null; order: string | null; asked: number | null; back: number; state: string; label: string; said: string; url: string | null; askedAt: string; what: string }
export type Asked = { day: string; url: string; said: string | null }
export type State = {
  at: string; orders_at: string | null; quotes_at: string | null; balance: number | null; todo: number // todo = days whose bills still have to be read
  days: Record<string, DaySum>; open: Record<string, OpenBill>; refunds: Refund[]; extras: Extra[]; noItems: { id: number; no: string; shop: number; day: string; usd: number }[]
  euro: { day: string; eur: number }[]; rates: Record<string, number>; credits: { day: string; usd: number; text: string; orders: string[]; bills?: number[] }[]
  slack: SlackLine[]; slack_at: string | null; asked: Record<string, Asked>; holds: string[]; plOk: Record<string, number>; errors: string[]
}
export const emptyState = (): State => ({ at: "", orders_at: null, quotes_at: null, balance: null, todo: 0, days: {}, open: {}, refunds: [], extras: [], noItems: [], euro: [], rates: {}, credits: [], slack: [], slack_at: null, asked: {}, holds: [], plOk: {}, errors: [] })

const cents = (n: number) => Math.round(n * 100) / 100
const sum = <T,>(l: T[], f: (x: T) => number) => cents(l.reduce((t, x) => t + f(x), 0))
const usd = (n: number) => `$${n.toFixed(2)}`
const DAY = 86400_000
export const NOT_SENT_DAYS = 30
// 17022 = sbarrx-96, 17023 = cd10mc-ea (old stores), 17480 = Eleanor Brighton (never on the P&L)
const OLD: Record<number, string> = { 17022: "sbarrx-96", 17023: "cd10mc-ea", 17480: "mhqm15-gi" }
export const shopName = (shop: number) => SHIPGOODS_SHOP_MAP[shop] || OLD[shop] || `Shop ${shop}`
export const isOldShop = (shop: number) => !SHIPGOODS_SHOP_MAP[shop]
// ShipGoods leaves off the first digit: Lumé #20652 = #120652, Susan & Allen #1014 = #51014, Blinky #1008 = #21008
export function fullNumber(shop: number, no: string): string {
  const n = String(no).replace(/\D/g, "")
  if (shop === 16918 && n.length === 5) return `1${n}`
  if (shop === 18255 && n.length === 4) return `5${n}`
  if (shop === 18132 && n.length === 4) return `2${n}`
  return n
}
// The store of a charge without an order, from the order numbers in its note: only Lumé has 5 digits at ShipGoods
export function noteStore(note: string): string | null {
  const nums = (note.match(/#\s?(\d+)/g) || []).map((n) => n.replace(/\D/g, ""))
  return nums.length && nums.every((n) => n.length === 5 && /^[12]/.test(n)) ? "LUMEGLASSES" : null
}
const label = (i: Item) => i.t.replace(/\uFE0F/g, "")

type Kind = "partial" | "unsent" | "old" | "price" | "unknown" | "lowered" | "discount" | "resend" | "cancelled" | "double"
export type Found = { kind: Kind; claim: boolean; bill: number; usd: number; should: number | null; text: string }
export type Verdict = { state: "ok" | "wait" | "found"; found: Found[]; why?: string }

// One bill. back = what they paid back on this order, hold = it waits for the customer's address
export function judge(b: OpenBill, back: number, today: string, hold = false): Verdict {
  const found: Found[] = [], hand = CHECKED.filter((c) => c.id === b.id)
  let left = Math.max(0, cents(back - (hand[0]?.back ?? 0))) // paid back after the check by hand comes off its lines
  for (const c of hand) {
    const off = Math.min(left, c.usd)
    left = cents(left - off)
    const over = cents(c.usd - off)
    if (over > 0.01) found.push({ kind: c.kind, claim: c.kind === "discount" ? !isOldShop(b.shop) : c.kind !== "lowered" && c.kind !== "unknown", bill: b.id, usd: over, should: c.kind === "unknown" ? null : cents(b.usd - back - over), text: c.text })
  }
  // Checked by hand and nothing else open: done. A bill without a parcel that day is followed until there is one
  const old = b.id <= CHECKED_TO_ID, waiting = NOT_SENT[b.id], info = b.info || (waiting ? { st: waiting.st, pt: null, cur: "USD", trk: [], sent: null } : undefined)
  const paid = b.items.filter((i) => i.u > 0), pieces = paid.reduce((t, i) => t + i.n, 0)
  let wait: string | undefined
  if ((old && !waiting) || CHECKED_OK[b.id] || cents(b.usd - back) <= 0.01) { /* nothing more to see */ }
  else if (!info) wait = b.gone ? "ShipGoods has no order for this bill" : "ShipGoods' order isn't read yet"
  else if (!info.trk.length) {
    const age = Math.floor((Date.parse(today) - Date.parse(b.day)) / DAY)
    if (info.st === "cancelled") found.push({ kind: "cancelled", claim: false, bill: b.id, usd: cents(b.usd - back), should: null, text: "Cancelled at ShipGoods, no parcel there, and not paid back. Shopify shows if it was sent." })
    else if (age >= NOT_SENT_DAYS && !hold) found.push({ kind: "unsent", claim: true, bill: b.id, usd: cents(b.usd - back), should: 0, text: waiting?.note || `Billed ${age} days ago, still no parcel at ShipGoods (${info.st === "address_error" ? "address error" : info.st.replace(/_/g, " ")}).` })
    else wait = hold || info.st === "address_error" ? "Waiting for a customer address" : "Not sent yet"
  } else if (info.sent && paid.length) {
    const p = parcel(b, info)
    if (p.short) {
      const over = cents(b.usd - back - p.should)
      // Second proof: ShipGoods' own order got smaller too. If not, the rest can still be on its way in another parcel
      if (over > 0.01 && p.smaller) found.push({ kind: "partial", claim: true, bill: b.id, usd: over, should: p.should, text: `Billed ${pieces} items, sent ${p.kept}. Not in the parcel (${info.trk.join(" / ")}): ${p.missing}. ShipGoods' own order now also shows ${p.kept}.` })
      else if (over > 0.01) wait = "Part of the order sent so far"
    }
  }
  // $2 off for every extra item. A minus discount = an item without its own price on the bill, that is no missing discount
  const off = 2 * Math.max(0, pieces - 1)
  if (!old && b.disc >= 0 && off - b.disc > 0.011 && !back && !found.some((f) => f.kind === "partial" || f.kind === "unsent"))
    found.push({ kind: "discount", claim: !isOldShop(b.shop), bill: b.id, usd: cents(off - b.disc), should: cents(b.usd - (off - b.disc)), text: `${pieces} items without the usual $2 off per extra item.` })
  if (b.price) { const over = Math.min(b.price.over, cents(b.usd - back)); if (over > 0.01) found.push({ kind: b.price.kind, claim: b.price.kind === "price", bill: b.id, usd: over, should: cents(b.usd - back - over), text: b.price.text }) }
  if (!old && b.twice && cents(b.usd - back) > 0.01) found.push({ kind: "double", claim: false, bill: b.id, usd: cents(b.usd - back), should: null, text: "This order already has another ShipGoods bill." })
  if (!wait && !old && b.price === undefined && !isOldShop(b.shop)) wait = "Price not checked yet"
  return { state: found.length ? "found" : wait ? "wait" : "ok", found, why: wait }
}

// ── Reading ShipGoods' rows into the state ──
type Row = Pick<OrderCostItem, "id" | "row_type" | "ledger_date" | "shop_admin_id" | "order_id" | "order_id_in_shop" | "amount" | "discount" | "items"> & { note?: string; extra_fees?: { eu_fee?: number } }
const nameOf = (y: { title: string; variant_title: string }) => `${String(y.title || "").split("|")[0].split(" \u2013 ")[0].replace(/^[ .]+|[ .]+$/g, "")} ${String(y.variant_title || "").replace(" - LOW STOCK", "")}`.trim()
// The rows of these days replace what we had of them, so a bill that comes in late, changes or disappears is followed. A bill that
// was proven right stays right, unless its amount changed
export function addRows(s: State, bills: Record<string, Bill>, rows: Row[], days: string[], ledger: Record<string, number>) {
  const on = new Set(days), old = new Map<string, number>(), was = new Map<string, OpenBill>()
  for (const id of Object.keys(bills)) if (on.has(bills[id][3])) { old.set(id, bills[id][4]); delete bills[id] }
  for (const id of Object.keys(s.open)) if (on.has(s.open[id].day)) { was.set(id, s.open[id]); delete s.open[id] }
  s.refunds = s.refunds.filter((r) => !on.has(r.day)); s.extras = s.extras.filter((r) => !on.has(r.day)); s.noItems = s.noItems.filter((r) => !on.has(r.day))
  for (const d of days) s.days[d] = { net: cents(ledger[d] ?? 0), s: {} }
  const byOrder = new Map(Object.keys(bills).map((id) => [bills[id][0], id]))
  for (const r of rows.slice().sort((a, b) => a.id - b.id)) {
    const day = String(r.ledger_date).slice(0, 10), shop = Number(r.shop_admin_id), order = String(r.order_id), no = String(r.order_id_in_shop || "")
    if (!on.has(day)) continue
    const sums = () => (s.days[day].s[shop] ||= [0, 0, 0])
    if (r.row_type === "order_charge") {
      const charged = cents(-Number(r.amount)), id = String(r.id), x = sums()
      x[0]++; x[1] = cents(x[1] + charged)
      bills[id] = [order, shop, no, day, charged]
      const twice = byOrder.has(order) && byOrder.get(order) !== id
      byOrder.set(order, id)
      if (!(r.items || []).length) s.noItems.push({ id: r.id, no, shop, day, usd: charged })
      if ((old.get(id) === charged && !was.has(id)) || (r.id <= CHECKED_TO_ID && !NOT_SENT[r.id] && !CHECKED.some((c) => c.id === r.id))) continue // proven right before
      const before = was.get(id)
      s.open[id] = {
        id: r.id, order, shop, no, day, usd: charged, disc: Number(r.discount) || 0, fee: Number(r.extra_fees?.eu_fee) || 0,
        items: (r.items || []).map((y) => ({ p: String(y.product_id), v: String(y.variant_id), t: nameOf(y), n: Number(y.quantity) || 0, u: Number(y.unit_cost) || 0 })),
        ...(before?.info ? { info: before.info } : {}), ...(twice || before?.twice ? { twice: true } : {}), ...(before && before.price !== undefined && before.usd === charged ? { price: before.price } : {}),
      }
    } else if (r.row_type === "refund") {
      const got = cents(Number(r.amount)), x = sums()
      x[2] = cents(x[2] + got)
      s.refunds.push({ id: r.id, order, shop, no, day, usd: got })
    } else s.extras.push({ id: r.id, day, usd: cents(-Number(r.amount)), note: String(r.note || r.row_type) })
  }
}
// One parcel can stand on an order twice: per tracking number the most of each item counts, then the parcels are added up
export function orderInfo(o: Pick<SGOrder, "status" | "currency" | "amounts" | "trackings">): OrderInfo {
  const parcels = new Map<string, Record<string, number>>()
  for (const t of o.trackings || []) {
    const one: Record<string, number> = {}, all = parcels.get(t.tracking_number) || {}
    for (const y of t.items || []) one[String(y.variant_id)] = (one[String(y.variant_id)] || 0) + Number(y.quantity)
    for (const v of Object.keys(one)) all[v] = Math.max(all[v] || 0, one[v])
    parcels.set(t.tracking_number, all)
  }
  const sent: Record<string, number> = {}
  parcels.forEach((x) => { for (const v of Object.keys(x)) sent[v] = (sent[v] || 0) + x[v] })
  return { st: o.status, pt: o.amounts?.product_total ?? null, cur: o.currency || "USD", trk: Array.from(parcels.keys()).sort(), sent: Object.keys(sent).length ? sent : null }
}
const held = (s: State, b: OpenBill) => s.holds.includes(`${shopName(b.shop)}|${fullNumber(b.shop, b.no)}`)
// Proven right = off the list (its bill stays in the totals)
export function dropRight(s: State, today: string) {
  const back = backBy(s)
  for (const id of Object.keys(s.open)) if (judge(s.open[id], back.get(s.open[id].order) || 0, today, held(s, s.open[id])).state === "ok") delete s.open[id]
}
// Money on the balance that is exactly what we asked back = their payback, not a payment of ours
export function matchCredits(s: State, today: string) {
  for (const { day, usd: got } of moneyIn(s)) {
    if (s.credits.some((c) => c.day === day) || CREDITS.some((c) => c.day === day) || EURO_PAYMENTS.some((p) => p.counted === day)) continue
    const mine = findings(s, today).found.filter((f) => f.claim && f.b && (s.asked[`${shopName(f.b.shop)}|${fullNumber(f.b.shop, f.b.no)}`]?.day || "9") <= day)
    if (mine.length && Math.abs(sum(mine, (f) => f.usd) - got) <= 0.02) s.credits.push({ day, usd: got, text: `ShipGoods paid back the ${mine.length} orders you claimed`, orders: [], bills: mine.map((f) => f.bill) })
  }
}

// What was billed against what is in the parcel. An item swapped for another one isn't missing
function parcel(b: OpenBill, info: OrderInfo): { short: boolean; kept: number; should: number; missing: string; smaller: boolean } {
  const sent = info.sent!, billed = new Map<string, { n: number; prices: number[]; t: string }>()
  for (const i of b.items) if (i.u > 0) {
    const x = billed.get(i.v) || { n: 0, prices: [], t: label(i) }
    x.n += i.n
    for (let k = 0; k < i.n; k++) x.prices.push(i.u)
    billed.set(i.v, x)
  }
  const free = new Set(b.items.filter((i) => i.u <= 0).map((i) => i.v))
  let miss = 0, extra = 0
  const names: string[] = [], keep: number[] = []
  billed.forEach((x, v) => {
    const got = sent[v] || 0
    if (x.n > got) { miss += x.n - got; names.push(`${x.n - got} x ${x.t}`) }
    keep.push(...x.prices.slice(0, got))
  })
  for (const v of Object.keys(sent)) { const n = billed.get(v)?.n || 0; if (sent[v] > n && !free.has(v)) extra += sent[v] - n }
  const total = sum(keep, (x) => x), full = sum(b.items, (i) => i.u * i.n), pt = info.pt
  // Their order total is in dollars, or in euros for some shops: then the nearer of the two (0.9 only decides which one it is)
  const rate = info.cur === "USD" ? 1 : 0.9
  const smaller = pt != null && (rate === 1 ? pt <= total + 0.6 : Math.abs(pt - total * rate) < Math.abs(pt - full * rate))
  return { short: miss > extra, kept: keep.length, should: cents(total - 2 * Math.max(0, keep.length - 1) + b.fee), missing: names.join(", "), smaller }
}

// Their price list for the customer's country. Before the bill = a wrong price; changed later = ask. list = what they had when we read it
export type ListPrice = { usd: number; day: string }
export function priceCheck(b: OpenBill, country: string, list: (i: Item, country: string) => ListPrice | null): OpenBill["price"] {
  const bad = b.items.filter((i) => i.u > 0).flatMap((i) => { const l = list(i, country); return l && i.u - l.usd > 0.011 ? [{ i, l, over: cents((i.u - l.usd) * i.n), before: l.day < b.day }] : [] })
  const hits = bad.some((x) => x.before) ? bad.filter((x) => x.before) : bad
  if (!hits.length) return null
  return { over: sum(hits, (x) => x.over), kind: hits[0].before ? "price" : "lowered", text: hits.map((x) => `${label(x.i)}${x.i.n > 1 ? ` x${x.i.n}` : ""}: billed ${usd(x.i.u)}, their price list ${x.before ? "already said" : "says"} ${usd(x.l.usd)} since ${x.l.day}.`).join(" ") }
}

// "The Current Balance is - € *1,333.60*. Can you arrange payment today?" → 1333.6
export function euroAsked(text: string): number | null {
  if (!/balance|payment/i.test(text)) return null
  const m = text.match(/€\s*\*?\s*(\d[\d.,]*\d|\d)/) || text.match(/(\d[\d.,]*\d)\s*\*?\s*(?:€|euros?\b|eur\b)/i)
  if (!m) return null
  const t = m[1], dec = t.match(/[.,](\d{1,2})$/)
  const n = Number((dec ? t.slice(0, -dec[0].length) : t).replace(/[.,]/g, "") + (dec ? `.${dec[1]}` : ""))
  return n > 0 ? n : null
}
// The orders in a message of our team that asks money back: "Lumé: #120652 $26.64, … Carter & Collins: #1024 $25.41". A number
// belongs to the last store named before it
export function ordersAsked(text: string): string[] {
  if (!/billed|too much|overcharg/i.test(text)) return []
  const names: [RegExp, string][] = [[/^lum[eé]/i, "LUMEGLASSES"], [/^walsh/i, "Walsh & Farley"], [/^carter/i, "Carter & Collins"], [/^susan/i, "Susan & Allen"], [/^blinky/i, "Blinky"]]
  const out: string[] = []
  let store: string | null = null
  for (const m of Array.from(text.matchAll(/lum[eé]|walsh|carter|susan|blinky|#\s?\d{4,6}/gi))) {
    const hit = names.find(([re]) => re.test(m[0]))
    if (hit) store = hit[1]
    else if (store && /^#/.test(m[0])) out.push(`${store}|${m[0].replace(/\D/g, "")}`)
  }
  return Array.from(new Set(out))
}

// ── What the page shows ──
export type Line = { id: string; store: string; order: string | null; shopify: string | null; day: string; billed: number | null; back: number; should: number | null; usd: number; text: string; note?: { label: string; tone: "red" | "amber" | "green" | "grey"; url: string | null; said: string } }
export type Group = { key: string; label: string; hint: string; n: number; usd: number; lines: Line[] }
export type Payment = { counted: string; usd: number; kind: "paid" | "credit"; text: string; eur: number | null; rate: number | null; ecb: number | null; lost: number | null }
export type PlDay = { day: string; pl: number; bills: number; diff: number }
export type PlRow = { store: string; pl: number; bills: number; diff: number; why: string; tone: "green" | "amber" | "grey"; days: PlDay[]; to: string }
export type View = {
  at: string; complete: boolean; warnings: string[]; slack_at: string | null
  paid: { orders: { n: number; usd: number }; months: { month: string; n: number; usd: number }[]; extras: Group; back: Group; total: number; payments: Payment[]; paidIn: number; paidN: number; credit: number; creditN: number; owed: number; balance: number | null }
  claim: Group[]; claimN: number; claimUsd: number; euro: { n: number; lost: number; unknown: number }
  ask: Group[]; askN: number; askUsd: number; slack: Group[]; slackUsd: number; wait: Group; fine: number; noItems: { n: number; usd: number; orders: string[] }; pl: PlRow[]
}
const GROUPS: [Kind, string, string][] = [
  ["partial", "Billed for items that were not sent", "The customer dropped part of the order before shipping. ShipGoods sent the smaller order but billed the full one."],
  ["unsent", "Billed but never sent", `No parcel at ShipGoods ${NOT_SENT_DAYS} days after the bill. Fix the address and have it sent, or refund the customer and get this back.`],
  ["old", "Sent by the old supplier, billed by ShipGoods too", "July and August 2026, during the switch to ShipGoods. Checked by hand in Shopify."],
  ["price", "Wrong price or discount", "Above their own price list, or without the $2 off per extra item."],
  ["unknown", "Unknown order", "Not from Shopify. Only you know if you ordered it."],
  ["double", "Billed twice", "Two bills for one order."],
  ["cancelled", "Cancelled there, not paid back", "No parcel at ShipGoods and no money back."],
  ["lowered", "Price lowered right after the bill", "Their list price for the same size and colour went down after they billed you."],
  ["discount", "No discount on extra items", "Old stores without the $2 off per extra item."],
  ["resend", "Charge for a resend", "Depends on whose fault it was."],
]
const shopifyLink = (shop: number, order: string) => { const d = { 16918: "xq9pn7-dw", 18253: "qqs4yc-x4", 18254: "96bchi-7v", 18255: "k8zygw-y0", 18132: "ghvi5a-s0" }[shop]; return d && order.length > 11 ? `https://admin.shopify.com/store/${d}/orders/${order}` : null }

export const backBy = (s: State) => { const m = new Map<string, number>(); for (const r of s.refunds) m.set(r.order, cents((m.get(r.order) || 0) + r.usd)); return m }
// Money that came in per day: what the balance moved more than the bills of that day explain
export const moneyIn = (s: State) => Object.keys(s.days).sort().map((d) => { const x = s.days[d]; return { day: d, usd: cents(x.net - Object.values(x.s).reduce((t, v) => t - v[1] + v[2], 0) + sum(s.extras.filter((e) => e.day === d), (e) => e.usd)) } }).filter((x) => Math.abs(x.usd) > 0.02)

// Every line that is wrong or has to be asked, without what they put back on the balance in one go
export function findings(s: State, today: string): { found: (Found & { b: OpenBill | null; x?: Extra })[]; wait: { b: OpenBill; why: string }[] } {
  const back = backBy(s), settled = new Set(s.credits.flatMap((c) => c.bills || [])), seen = new Map<string, OpenBill>()
  const found: (Found & { b: OpenBill | null; x?: Extra })[] = [], wait: { b: OpenBill; why: string }[] = []
  for (const b of Object.values(s.open).sort((a, z) => a.day.localeCompare(z.day) || a.id - z.id)) {
    const v = judge(b, back.get(b.order) || 0, today, held(s, b))
    if (!settled.has(b.id)) found.push(...v.found.map((f) => ({ ...f, b })))
    if (v.why) wait.push({ b, why: v.why })
    seen.set(b.order, b)
  }
  for (const x of s.extras) if (x.usd > 0) found.push({ kind: "resend", claim: false, bill: x.id, usd: x.usd, should: null, text: `${x.note.replace(/^[#\d\s]*/, "").replace(/^./, (c) => c.toUpperCase()) || "Extra charge"}. Whose fault was it? A lost or wrong parcel should be free.`, b: null, x })
  return { found, wait }
}

export function buildView(s: State, pl: { date: string; store: string; cogs: number }[], sw: Record<string, { date: string }>, today: string): View {
  const back = backBy(s), { found, wait } = findings(s, today)
  // Asked in Slack for a refunded order: it stands there, not in the claim too
  const slack = s.slack.filter((l) => l.state !== "back" && !(l.state === "promised" && s.credits.concat(CREDITS).some((c) => c.orders.includes(`${l.store}|${l.order}`) && l.askedAt.slice(0, 10) <= c.day)))
  const inSlack = new Set(slack.map((l) => `${l.store}|${l.order}`))
  const line = (f: (typeof found)[number], i: number): Line => {
    const b = f.b, store = b ? shopName(b.shop) : noteStore(f.x!.note) || "Store not known"
    const order = b ? fullNumber(b.shop, b.no) : (f.x!.note.match(/#\s?\d+/g) || []).map((n) => (store === "LUMEGLASSES" ? fullNumber(16918, n) : n.replace(/\D/g, ""))).join(", #") || null
    const a = b ? s.asked[`${store}|${order}`] : undefined
    return {
      id: `${f.kind}${f.bill}-${i}`, store, order, shopify: b ? shopifyLink(b.shop, b.order) : null, day: b ? b.day : f.x!.day, billed: b ? b.usd : f.usd, back: b ? back.get(b.order) || 0 : 0, should: f.should, usd: f.usd, text: f.text,
      ...(a ? { note: { label: a.said ? "They answered" : "Asked, no answer yet", tone: a.said ? ("amber" as const) : ("red" as const), url: a.url, said: a.said || `Asked in Slack on ${a.day}` } } : {}),
    }
  }
  const lines = found.filter((f) => !f.b || !inSlack.has(`${shopName(f.b.shop)}|${fullNumber(f.b.shop, f.b.no)}`)).map((f, i) => ({ f, l: line(f, i) }))
  const group = (key: string, text: string, hint: string, l: Line[]): Group => ({ key, label: text, hint, n: l.length, usd: sum(l, (x) => x.usd), lines: l.sort((a, b) => b.usd - a.usd) })
  const pick = (claim: boolean) => GROUPS.filter(([k]) => !(claim && k === "discount")).map(([k, t, h]) => group(k, t, h, lines.filter(({ f }) => f.claim === claim && (f.kind === k || (claim && k === "price" && f.kind === "discount"))).map((x) => x.l))).filter((g) => g.n)
  const claim = pick(true), ask = pick(false)

  const byMonth = new Map<string, { n: number; usd: number }>()
  for (const d of Object.keys(s.days)) for (const v of Object.values(s.days[d].s)) { const m = byMonth.get(d.slice(0, 7)) || { n: 0, usd: 0 }; m.n += v[0]; m.usd = cents(m.usd + v[1]); byMonth.set(d.slice(0, 7), m) }
  const months = Array.from(byMonth).map(([month, x]) => ({ month, ...x })).filter((m) => m.n).sort((a, b) => b.month.localeCompare(a.month))
  const orders = { n: months.reduce((t, m) => t + m.n, 0), usd: sum(months, (m) => m.usd) }
  const extras = group("extras", "Extra charges for resends", "", s.extras.map((x) => ({ id: `x${x.id}`, store: noteStore(x.note) || "Store not known", order: null, shopify: null, day: x.day, billed: x.usd, back: 0, should: null, usd: x.usd, text: x.note })))
  const backs = group("back", "Paid back on orders", "Cancelled orders and price differences.", s.refunds.map((r) => ({ id: `r${r.id}`, store: shopName(r.shop), order: fullNumber(r.shop, r.no), shopify: shopifyLink(r.shop, r.order), day: r.day, billed: null, back: r.usd, should: null, usd: r.usd, text: "Paid back on the order's bill" })))

  const credits = s.credits.concat(CREDITS), used = new Set<number>()
  const payments: Payment[] = moneyIn(s).map(({ day, usd: got }) => {
    const c = credits.find((x) => x.day === day && Math.abs(x.usd - got) < 0.02)
    if (c) return { counted: day, usd: got, kind: "credit" as const, text: c.text, eur: null, rate: null, ecb: null, lost: null }
    const known = EURO_PAYMENTS.find((p) => p.counted === day && Math.abs(p.usd - got) < 0.02)
    // Their request in Slack of the 5 days before: the last one that isn't used yet and that fits (within 10% of the official rate)
    const ecb = known?.ecb ?? s.rates[day] ?? null
    const i = known ? -1 : s.euro.map((e, k) => ({ e, k })).filter(({ e, k }) => !used.has(k) && !EURO_PAYMENTS.some((p) => p.eur === e.eur && Math.abs(Date.parse(p.paid) - Date.parse(e.day)) <= 2 * DAY) && e.day <= day && Date.parse(day) - Date.parse(e.day) <= 5 * DAY && ecb != null && Math.abs(got / e.eur / ecb - 1) < 0.1).map((x) => x.k).pop() ?? -1
    if (i >= 0) used.add(i)
    const eur = known?.eur ?? (i >= 0 ? s.euro[i].eur : null)
    return { counted: day, usd: got, kind: "paid" as const, text: known && known.paid !== day ? `Paid on ${known.paid}` : "", eur, rate: eur ? got / eur : null, ecb: eur ? ecb : null, lost: eur && ecb ? cents(cents(eur * ecb) - got) : null }
  }).reverse()
  const paidLines = payments.filter((p) => p.kind === "paid"), withEuro = paidLines.filter((p) => p.lost != null), creditLines = payments.filter((p) => p.kind === "credit")
  const total = cents(orders.usd + extras.usd - backs.usd), paidIn = sum(paidLines, (p) => p.usd), credit = sum(creditLines, (p) => p.usd), owed = cents(total - paidIn - credit)

  const slackLine = (l: SlackLine, i: number): Line => ({ id: `s${i}`, store: l.store || "Store not known", order: l.order, shopify: null, day: l.askedAt.slice(0, 10), billed: null, back: l.back, should: null, usd: cents(Math.max(0, (l.asked ?? 0) - l.back)), text: l.what, note: { label: l.label, tone: l.state === "refused" || l.state === "none" ? "red" : "amber", url: l.url, said: l.said } })
  const slackGroups = ([["refused", "They said no", ""], ["us", "They ask us something first", "Waiting for us, for example photos."], ["promised", "They said yes, not seen yet", ""], ["none", "No yes yet", ""]] as const).map(([k, t, h]) => group(`slack-${k}`, t, h, slack.filter((l) => l.state === k).map(slackLine))).filter((g) => g.n)
  const waits = group("wait", "Not sent yet, or not checked yet", "No mistake for now. These move by themselves.", wait.map(({ b, why }) => ({ id: `w${b.id}`, store: shopName(b.shop), order: fullNumber(b.shop, b.no), shopify: shopifyLink(b.shop, b.order), day: b.day, billed: b.usd, back: back.get(b.order) || 0, should: null, usd: b.usd, text: why })))
  const warnings = [...s.errors]
  if (s.todo) warnings.unshift(`Still reading: the bills of ${s.todo} day${s.todo > 1 ? "s" : ""} aren't in yet. The next run goes on.`)
  else if (s.balance != null && Math.abs(-s.balance - owed) > 0.02) warnings.push(`These bills say you owe ${usd(owed)}, ShipGoods' balance says ${usd(-s.balance)}. The next run reads it again.`)
  const bad = new Set(lines.filter((x) => x.f.b).map((x) => x.f.bill)), waiting = new Set(wait.map((w) => w.b.id))
  return {
    at: s.at, complete: !s.todo && !!s.at, warnings, slack_at: s.slack_at,
    paid: { orders, months, extras, back: backs, total, payments, paidIn, paidN: paidLines.length, credit, creditN: creditLines.length, owed, balance: s.balance },
    claim, claimN: claim.reduce((t, g) => t + g.n, 0), claimUsd: sum(claim, (g) => g.usd), euro: { n: withEuro.length, lost: sum(withEuro, (p) => p.lost || 0), unknown: paidLines.length - withEuro.length },
    ask, askN: ask.reduce((t, g) => t + g.n, 0), askUsd: sum(ask, (g) => g.usd), slack: slackGroups, slackUsd: sum(slackGroups, (g) => g.usd), wait: waits,
    fine: orders.n - bad.size - Array.from(waiting).filter((id) => !bad.has(id)).length, noItems: { n: s.noItems.length, usd: sum(s.noItems, (x) => x.usd), orders: s.noItems.map((x) => fullNumber(x.shop, x.no)) },
    pl: plRows(s, pl, sw, today),
  }
}

// What ShipGoods billed on a day for a store, with what they paid back and its resend charges: what Profit & Loss should count
export function billedOn(s: State, store: string, day: string): number {
  const shop = Object.keys(SHIPGOODS_SHOP_MAP).find((k) => SHIPGOODS_SHOP_MAP[Number(k)] === store), v = shop ? s.days[day]?.s[shop] : undefined
  return cents((v ? v[1] - v[2] : 0) + sum(s.extras.filter((x) => x.day === day && noteStore(x.note) === store), (x) => x.usd))
}
// Profit & Loss against the bills, per store, from the store's first saved day to yesterday (today still moves). A Google store
// counts until USAdrop took over: from then on its P&L has USAdrop's costs too
export function plRows(s: State, saved: { date: string; store: string; cogs: number }[], sw: Record<string, { date: string }>, today: string): PlRow[] {
  const yesterday = new Date(Date.parse(today) - DAY).toISOString().slice(0, 10)
  return Object.values(SHIPGOODS_SHOP_MAP).flatMap((store) => {
    const mine = new Map(saved.filter((r) => r.store === store).map((r) => [r.date.slice(0, 10), Number(r.cogs)]))
    const from = Array.from(mine.keys()).sort()[0]
    if (!from) return []
    const end = sw[store] ? new Date(Date.parse(sw[store].date) - DAY).toISOString().slice(0, 10) : yesterday, to = end < yesterday ? end : yesterday
    const all = Array.from(new Set([...Array.from(mine.keys()), ...Object.keys(s.days)])).filter((d) => d >= from && d <= to).sort()
    if (!all.length) return []
    const days = all.map((day) => { const a = mine.get(day) || 0, b = billedOn(s, store, day); return { day, pl: cents(a), bills: b, diff: cents(a - b) } })
    const off = days.filter((d) => Math.abs(d.diff) > 0.01), quote = off.length > 0 && off.every((d) => s.plOk[`${d.day}|${store}`] === d.pl)
    return [{ store, pl: sum(days, (d) => d.pl), bills: sum(days, (d) => d.bills), diff: sum(days, (d) => d.diff), why: !off.length ? "The same, every day" : quote ? "Your quote price is counted" : `${off.length} day${off.length > 1 ? "s" : ""} not the same yet`, tone: !off.length ? "green" as const : quote ? "grey" as const : "amber" as const, days: off, to }]
  })
}
