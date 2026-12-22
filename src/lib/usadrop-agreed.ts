// USAdrop agreed prices + "quoted above the agreed price" → Slack (server only).
// Owner, 12 Dec 2026: USAdrop gave a price list (product link | ship to | ShipGoods | USAdrop). When USAdrop then
// quotes or bills a product ABOVE that agreed price, post it automatically in #usadrop-supplier-payments.
// Cheaper than agreed: never posted.
//
// Agreed prices: sync_status key "usadrop-agreed-prices" ({ prices: [{ store, handle, title, price_usd }] }).
// What USAdrop charges, per product:
//  - billed: item prices on uploaded USAdrop invoices (per order; the difference × qty is money owed back)
//  - quoted: the USAdrop price saved in the dashboard (usadrop_prices; what its orders are quoted at)
// Rule (same as the ShipGoods overcharge post): more than $0.50 above the agreed price (owner, 15 Dec 2026: the 3% part dropped).
// Never twice: each finding is CLAIMED in todos first (auto_key "slack:agreed:..."), removed again if the post fails.
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { channelId, channelName } from "./slack-channels"
import { slackPost, info, EMOJI, storeName } from "./slack-format"
import { tagSupplier } from "./slack-cases"
import { readInvoiceOrders } from "./usadrop-invoices"
import { loadUsadropPrices } from "./usadrop-prices"
import { loadOrderQuotes } from "./usadrop-order-quotes"
import { afterAgreed } from "./supplier-guards"

export type AgreedPrice = { store: string; handle: string; title: string; price_usd: number; added_at?: string }
const KV_KEY = "usadrop-agreed-prices"
const r2 = (n: number) => Math.round(n * 100) / 100
const usd = (n: number) => `$${n.toFixed(2)}`
// Titles differ only in dashes/commas between Shopify, USAdrop and the list: compare letters and digits only
export const titleKey = (t: string) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "")
const isOver = (charged: number, agreed: number) => charged - agreed > 0.5

const STORE_BY_HOST: Record<string, string> = {
  "carterandcollins.com": "Carter & Collins", "walshandfarley.com": "Walsh & Farley", "susanandallen.com": "Susan & Allen",
}
export function storeFromLink(link: string): string | null {
  const host = (link.match(/https?:\/\/(?:www\.)?([^/]+)/i) || [])[1]?.toLowerCase() || ""
  return STORE_BY_HOST[host] || null
}
export const handleFromLink = (link: string) => decodeURIComponent((link.match(/\/products\/([^/?#\s]+)/i) || [])[1] || "").toLowerCase()

export async function loadAgreed(): Promise<AgreedPrice[]> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KV_KEY).maybeSingle()
  if (error) throw new Error(error.message)
  return ((data?.result as { prices?: AgreedPrice[] } | null)?.prices || [])
}

// Add or replace agreed prices (same store + handle = newest wins)
export async function saveAgreed(rows: AgreedPrice[]): Promise<number> {
  const now = new Date().toISOString()
  const m = new Map((await loadAgreed()).map((p) => [`${p.store}|${p.handle}`, p]))
  let n = 0
  for (const r of rows) {
    if (!r.store || !r.handle || !(r.price_usd > 0)) continue
    // Same price saved again: it was agreed on the first day, not today (findAboveAgreed counts from added_at)
    const old = m.get(`${r.store}|${r.handle}`)
    m.set(`${r.store}|${r.handle}`, { ...r, price_usd: r2(r.price_usd), added_at: old?.added_at && r2(old.price_usd) === r2(r.price_usd) ? old.added_at : now })
    n++
  }
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KV_KEY, ran_at: now, ok: true, result: { prices: Array.from(m.values()) } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
  return n
}

export type AgreedFinding = {
  // billed: invoice item above the agreed price · quoted: an order's quote (pasted order list) or a saved quote above it
  // over_quote: an order billed above USAdrop's own quote for that order (owner, 12 Dec 2026: "every time we overpay")
  key: string; store: string; title: string; agreed: number; charged: number; kind: "billed" | "quoted" | "over_quote"
  order?: string; date?: string | null; qty?: number
  lines?: { title: string; variant?: string | null; qty?: number }[] // over_quote: the products of that order
}

export async function findAboveAgreed(): Promise<AgreedFinding[]> {
  const [agreed, inv, own, oq] = await Promise.all([loadAgreed(), readInvoiceOrders().catch(() => ({ orders: [] })), loadUsadropPrices().catch(() => ({ rows: [] as { store: string; title: string | null; price_usd: number }[] })), loadOrderQuotes().catch(() => new Map())])
  const byTitle = new Map(agreed.map((a) => [`${a.store}|${titleKey(a.title)}`, a]))
  const find = (store: string, title: string) => {
    const k = titleKey(title)
    const exact = byTitle.get(`${store}|${k}`)
    if (exact) return exact
    // Invoice and Shopify titles can be a little longer/shorter than the list's: prefix match (40+ letters)
    for (const a of agreed) {
      if (a.store !== store) continue
      const ak = titleKey(a.title)
      if (ak.length >= 40 && k.length >= 40 && (k.startsWith(ak) || ak.startsWith(k))) return a
    }
    return null
  }
  const out: AgreedFinding[] = []
  // An agreed price counts from the day it was agreed: what was billed or quoted before that was the price of that time,
  // so it's never asked back (audit, 22 Dec 2026; ShipGoods' agreed prices already work this way in case-sources.ts)
  for (const o of inv.orders) {
    for (const l of o.lines || []) {
      const a = find(o.store, l.title)
      if (a && afterAgreed(a.added_at, o.paid_date || o.order_date) && isOver(l.unit_usd, a.price_usd)) out.push({ key: `slack:agreed:billed:${o.store}:${o.order_key}:${titleKey(l.title).slice(0, 60)}`, store: o.store, title: a.title, agreed: a.price_usd, charged: l.unit_usd, kind: "billed", order: o.order_name, date: o.order_date, qty: l.qty })
    }
  }
  // Billed above USAdrop's own quote for that same order (whole order, same rule: over $0.50).
  // The invoice is in EUR, converted at the ECB rate of its day; the $0.50 margin keeps rate rounding out.
  for (const o of inv.orders) {
    const q = oq.get(`${o.store}|${o.order_key}`)
    const billed = Number((o as { billed_usd?: number }).billed_usd)
    if (q && billed > 0 && isOver(billed, q.amount_usd)) out.push({ key: `slack:quote:billed:${o.store}:${o.order_key}`, store: o.store, title: (q.lines || []).map((l: { title: string }) => l.title).join(" + ").slice(0, 200), agreed: q.amount_usd, charged: r2(billed), kind: "over_quote", lines: q.lines || [], order: o.order_name, date: o.order_date })
  }
  // Each quoted order (pasted order list), per item: quoted above the agreed price
  const billedOrders = new Set(inv.orders.map((o) => `${o.store}|${o.order_key}`))
  for (const q of Array.from(oq.values()) as { store: string; order: string; order_key: string; date: string | null; lines: { title: string; variant: string; qty: number; unit_usd: number }[] }[]) {
    if (billedOrders.has(`${q.store}|${q.order_key}`)) continue // on an invoice: the billed lines above are what counts, posted once
    for (const l of q.lines || []) {
      const a = find(q.store, l.title)
      if (a && afterAgreed(a.added_at, q.date) && isOver(l.unit_usd, a.price_usd)) out.push({ key: `slack:agreed:qorder:${q.store}:${q.order_key}:${titleKey(l.title).slice(0, 60)}`, store: q.store, title: `${a.title}${l.variant ? ` (${l.variant})` : ""}`, agreed: a.price_usd, charged: l.unit_usd, kind: "quoted", order: q.order, date: q.date, qty: l.qty })
    }
  }
  for (const p of own.rows as { store: string; title: string | null; price_usd: number; updated_by?: string | null; updated_at?: string }[]) {
    if (p.updated_by === "invoice" || p.updated_by === "agreed") continue // billed (checked per invoice line above) or the agreed price itself: not a quote
    if (p.updated_by === "quote-list") continue // from the pasted order list: checked per order above
    const a = find(p.store, p.title || "")
    // The quoted price, posted once per price level (a new, different quote is posted again)
    if (a && afterAgreed(a.added_at, p.updated_at) && isOver(p.price_usd, a.price_usd)) out.push({ key: `slack:agreed:quoted:${p.store}:${titleKey(a.title).slice(0, 60)}:${p.price_usd.toFixed(2)}`, store: p.store, title: a.title, agreed: a.price_usd, charged: p.price_usd, kind: "quoted" })
  }
  return out
}

function message(list: AgreedFinding[]): { root: string; list: string } {
  const billed = list.filter((f) => f.kind === "billed")
  const quoted = list.filter((f) => f.kind === "quoted")
  const overQuote = list.filter((f) => f.kind === "over_quote")
  const owed = billed.reduce((s, f) => s + (f.charged - f.agreed) * (f.qty || 1), 0) + overQuote.reduce((s, f) => s + (f.charged - f.agreed), 0)
  const lines: string[] = []
  for (const f of overQuote) lines.push(`#${String(f.order).replace(/^#/, "")}: billed ${usd(f.charged)}, your quote was ${usd(f.agreed)} (+${usd(r2(f.charged - f.agreed))})`)
  for (const f of billed) lines.push(`#${String(f.order).replace(/^#/, "")} ${f.title}: billed ${usd(f.charged)}, agreed ${usd(f.agreed)} (+${usd(r2((f.charged - f.agreed) * (f.qty || 1)))}${(f.qty || 1) > 1 ? `, ${f.qty} pcs` : ""})`)
  for (const f of quoted) lines.push(`${f.order ? `#${String(f.order).replace(/^#/, "")} ` : ""}${f.title}: quote ${usd(f.charged)}, agreed ${usd(f.agreed)} (not paid yet)`)
  const stores = Array.from(new Set(list.map((f) => storeName(f.store)))).join(", ")
  const paid = billed.length + overQuote.length
  const what = paid
    ? `You charged us ${usd(r2(owed))} too much on ${paid === 1 ? "1 order" : `${paid} orders`} (${stores}).${quoted.length ? ` ${quoted.length} quote${quoted.length === 1 ? " is" : "s are"} too high too.` : ""} The list is in the thread.`
    : `${quoted.length === 1 ? "Your quote is" : `${quoted.length} quotes are`} higher than the price we agreed (${stores}). The list is in the thread.`
  const todo = paid ? `USAdrop: take it off the next invoice${quoted.length ? " and fix the quotes" : ""}.` : "USAdrop: change the quote to the agreed price."
  // Celine and Becky tagged (owner, 21 Dec 2026)
  return { root: slackPost({ emoji: EMOJI["supplier-payments"], what, todo: `${tagSupplier("usadrop")} ${todo}`.trim(), done: paid ? "credited" : "fixed" }), list: info(lines.join("\n")) }
}

export async function runAgreedSlack(): Promise<{ posted: number; findings: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, findings: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const all = await findAboveAgreed()
  if (!all.length) return { posted: 0, findings: 0, errors: [] }
  const db = getServiceClient()
  const prev = await db.from("todos").select("auto_key").in("auto_key", all.map((f) => f.key.slice(0, 300)))
  if (prev.error) throw new Error(prev.error.message)
  const done = new Set((prev.data || []).map((r) => String(r.auto_key)))
  // Claim first: the unique auto_key makes a parallel run skip what this run took
  const now = new Date().toISOString()
  const mine: AgreedFinding[] = []
  for (const f of all.filter((x) => !done.has(x.key.slice(0, 300))).slice(0, 25)) {
    const { error } = await db.from("todos").insert({ auto_key: f.key.slice(0, 300), label: `Above agreed price posted in #usadrop-supplier-payments: ${f.store} ${f.title}`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
    if (!error) mine.push(f)
  }
  if (!mine.length) return { posted: 0, findings: all.length, errors: [] }
  try {
    const ch = await channelId(channelName("supplier-payments", "usadrop"))
    const m = message(mine)
    const ts = await postText(ch, m.root)
    if (ts) await postText(ch, m.list, false, undefined, ts).catch(() => null)
    return { posted: mine.length, findings: all.length, errors: [] }
  } catch (e) {
    await db.from("todos").delete().in("auto_key", mine.map((f) => f.key.slice(0, 300))) // not posted: next run tries again
    return { posted: 0, findings: all.length, errors: [e instanceof Error ? e.message : String(e)] }
  }
}
