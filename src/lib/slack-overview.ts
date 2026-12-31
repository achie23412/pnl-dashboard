// Slack Overview, the reading part (server only; the rules are in slack-overview-rules.ts). Reads Slack, the cases, the
// orders in Shopify, ShipGoods' live bills and USAdrop's uploaded invoices, and saves the answer in sync_status so the page
// opens at once. Posts nothing and changes nothing in Slack, Shopify or the cases.
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { shopifyGql } from "@/lib/gmc-health"
import { SHIPGOODS_SHOP_MAP, STOPPED_STORES } from "@/lib/constants"
import { ORDER_STORES, orderDigits } from "@/lib/find-orders"
import { loadUsadropSwitch } from "@/lib/usadrop-switch"
import { TOPICS, channelName } from "@/lib/slack-channels"
import { sideOf } from "@/lib/slack-cases"
import { shipgoodsBills } from "@/lib/refund-cancel"
import { billOf } from "@/lib/refund-cancel-rules"
import { readInvoiceOrders } from "@/lib/usadrop-invoices"
import { readSlackChats, type SavedThreads } from "@/lib/slack-history"
import { wroteAt, type Wrote } from "@/lib/slack-overall"
import { buildRows, moneyLines, moneyTotals, ordersOf, type Bill, type CaseIn, type Channel, type Facts, type MoneyLine, type OrderFact, type Row } from "@/lib/slack-overview-rules"

export const OVERVIEW_KEY = "slack-overview"
const THREADS_KEY = "slack-overview-threads"
export const OVERVIEW_DAYS = 30
export type Overview = { at: string; days: number; rows: Row[]; money: MoneyLine[]; totals: ReturnType<typeof moneyTotals>; warnings: string[]; wrote?: Wrote } // wrote: not in a copy saved before 31 Dec 2026
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

const Q = `query($q: String!) { orders(first: 50, query: $q, sortKey: CREATED_AT, reverse: true) { nodes {
  legacyResourceId name createdAt displayFulfillmentStatus
  totalPriceSet { shopMoney { amount } } totalRefundedSet { shopMoney { amount } }
  fulfillments(first: 10) { status createdAt displayStatus deliveredAt }
} } }`
type Node = {
  legacyResourceId: string; name: string; createdAt: string; displayFulfillmentStatus: string
  totalPriceSet: { shopMoney: { amount: string } }; totalRefundedSet: { shopMoney: { amount: string } }
  fulfillments: { status: string; createdAt: string; displayStatus: string | null; deliveredAt: string | null }[]
}
// Every product of the order sent = shipped; every parcel there = delivered
export function orderFact(store: string, o: Node): OrderFact {
  const sent = (o.fulfillments || []).filter((f) => f.status !== "CANCELLED").sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  const all = o.displayFulfillmentStatus === "FULFILLED" && sent.length > 0
  const there = all && sent.every((f) => f.deliveredAt || f.displayStatus === "DELIVERED")
  const paid = Number(o.totalPriceSet?.shopMoney?.amount) || 0, back = Number(o.totalRefundedSet?.shopMoney?.amount) || 0
  return {
    store, number: orderDigits(o.name), id: String(o.legacyResourceId), ordered: o.createdAt, shipped: all ? sent[sent.length - 1].createdAt : null,
    delivered: there ? sent.map((f) => f.deliveredAt || f.createdAt).sort().pop()! : null, refunded: back > 0.005 ? (paid - back <= 0.01 ? "full" : "part") : null, billed: null, back: 0,
  }
}

async function readShopify(want: { store: string | null; number: string }[]) {
  const byStore = new Map<string, Set<string>>()
  // No store in the message: looked up in every Google store that has 4-digit numbers, so it only counts when one has it
  for (const w of want) for (const s of w.store ? [w.store] : ORDER_STORES.filter((x) => x !== "LUMEGLASSES" && x !== "Susan & Allen"))
    if (ORDER_STORES.includes(s) && !STOPPED_STORES[s]) byStore.set(s, (byStore.get(s) || new Set<string>()).add(w.number))
  const orders = new Map<string, OrderFact>(), unread = new Set<string>()
  await Promise.all(Array.from(byStore).map(async ([store, set]) => {
    const nums = Array.from(set)
    try {
      for (let i = 0; i < nums.length; i += 25) {
        const part = nums.slice(i, i + 25)
        const got = (await shopifyGql<{ orders: { nodes: Node[] } }>(store, Q, { q: part.map((n) => `name:${n}`).join(" OR ") })).orders.nodes
        for (const o of got) { const f = orderFact(store, o); if (part.includes(f.number)) orders.set(`${store}|${f.number}`, f) }
      }
    } catch { unread.add(store) }
  }))
  return { orders, unread }
}

export async function buildOverview(budgetMs = 200_000): Promise<Overview> {
  const db = getServiceClient(), warnings: string[] = []
  const since = new Date(Date.now() - (OVERVIEW_DAYS + 5) * 86400_000).toISOString()
  const kv = await db.from("sync_status").select("result").eq("key", THREADS_KEY).maybeSingle()
  const [slack, cases, sw, bills, invoices] = await Promise.all([
    readSlackChats({ names: TOPICS.flatMap((t) => [channelName(t, "shipgoods"), channelName(t, "usadrop")]), days: OVERVIEW_DAYS, saved: (kv.data?.result as { threads?: SavedThreads } | null)?.threads || {}, budgetMs }),
    selectAll<CaseIn>(db, "slack_cases", "id,kind,key,supplier,store,order_number,product,title,fields,status,channel,ts,opened_at,closed_at,supplier_replied_at,data", (q) => q.or(`closed_at.is.null,closed_at.gte.${since},kind.eq.credits`), "id"),
    loadUsadropSwitch(),
    shipgoodsBills(new Date(Date.now() - 60 * 86400_000).toISOString()).catch((e) => { warnings.push(`ShipGoods' bills couldn't be read: ${errText(e)}`); return null }),
    readInvoiceOrders().then((r) => r.orders).catch((e) => { warnings.push(`USAdrop's invoices couldn't be read: ${errText(e)}`); return null }),
  ])
  await db.from("sync_status").upsert({ key: THREADS_KEY, ran_at: new Date().toISOString(), ok: true, result: { threads: slack.threads } }, { onConflict: "key" })
  for (const c of slack.channels) if (c.error) warnings.push(`#${c.name} couldn't be read: ${c.error}`)
  if (slack.unread) warnings.push(`${slack.unread} thread${slack.unread > 1 ? "s" : ""} not read yet (Slack allows about 50 a minute). They say "Not read yet"; Refresh reads the rest.`)

  const { orders, unread } = await readShopify(wanted(slack.channels, cases))
  unread.forEach((s) => warnings.push(`Shopify didn't answer for ${s === "LUMEGLASSES" ? "Lumé" : s === "Helen Downey" ? "Maeve & Shelby" : s}: its orders aren't checked`))

  // What the suppliers billed: ShipGoods by Shopify's order id, USAdrop by order number on the uploaded invoices
  const byId = new Map<string, Bill>()
  bills?.forEach((rows, id) => { const b = billOf(rows), store = SHIPGOODS_SHOP_MAP[rows[0]?.shop_admin_id]; if (b && store) byId.set(id, { store, number: fullNumber(store, orderDigits(rows[0].order_id_in_shop)), billed: b.billed, back: b.back }) })
  const inv = new Map((invoices || []).map((o) => [`${o.store}|${orderDigits(o.order_name)}`, Number(o.billed_usd)]))
  orders.forEach((o, k) => {
    const b = byId.get(o.id)
    if (b) { o.billed = b.billed; o.back = b.back } else if (inv.has(k)) o.billed = inv.get(k)!
  })
  const writers = new Set<string>()
  for (const c of slack.channels) for (const m of c.messages) for (const x of [m, ...(m.replies || [])]) for (const t of x.text.match(/<@(\w+)>/g) || []) if (sideOf(t.slice(2, -1)) === "team") writers.add(t.slice(2, -1))
  const facts: Facts = { orders, unread, billsRead: !!bills, invoicesRead: !!invoices, firstUsadrop: Object.fromEntries(Object.entries(sw).map(([s, x]) => [s, x.order])), team: writers }
  const money = moneyLines(cases, slack.channels, byId, (_c, store, number) => { const o = orders.get(`${store}|${number}`); return { id: o?.id || null, usd: o?.billed ?? inv.get(`${store}|${number}`) ?? null } })
  const rows = buildRows(slack.channels, cases, facts)
  const out: Overview = { at: new Date().toISOString(), days: OVERVIEW_DAYS, rows, money, totals: moneyTotals(money), warnings, wrote: wroteAt(slack.channels) }
  const { error } = await db.from("sync_status").upsert({ key: OVERVIEW_KEY, ran_at: out.at, ok: true, result: out }, { onConflict: "key" })
  if (error) out.warnings.push(`This overview couldn't be saved: ${error.message}`)
  return out
}

// ShipGoods leaves off the first digit of a Lumé number: 20291 = #120291
const fullNumber = (store: string, n: string) => (store === "LUMEGLASSES" && n.length === 5 ? `1${n}` : n)
export function wanted(channels: Channel[], cases: CaseIn[]) {
  const out = new Map<string, { store: string | null; number: string }>()
  const add = (o: { store: string | null; number: string }) => out.set(`${o.store}|${o.number}`, o)
  for (const c of channels) for (const m of c.messages) if (m.side !== "unknown") for (const o of ordersOf(m.side === "bot" ? m.text.split("\n")[0] : m.text)) add(o)
  for (const c of cases) {
    if (c.order_number) { if (c.store) add({ store: c.store, number: orderDigits(c.order_number) }); else for (const o of ordersOf(`#${orderDigits(c.order_number)} ${c.title}`)) add(o) }
    if (c.kind === "credits") for (const i of (c.data?.items as { text: string; amount: number | null; order?: string }[] | undefined) || []) if (i.amount == null || i.order) { if (i.order) add({ store: i.order.split("|")[0], number: orderDigits(i.order.split("|")[1]) }); else for (const o of ordersOf(i.text)) add(o) }
  }
  return Array.from(out.values())
}

export async function savedOverview(): Promise<Overview | null> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", OVERVIEW_KEY).maybeSingle()
  if (error) throw new Error(error.message)
  return (data?.result as Overview | null) || null
}
