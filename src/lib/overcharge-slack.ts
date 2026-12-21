// COGS Invoices → Slack (server only). Every order the supplier billed ABOVE the quote (same rule as the
// "Charged above quote" tile: over $0.50 per unit) is posted once in the supplier's
// #supplier-payments channel, grouped per store, asking for the difference back as a credit.
// Orders billed below the quote, or equal/lower in total (we saved money), are never posted.
// Each posted order is remembered in the todos table (auto_key "slack:overcharge:<invoice id>"), so it
// is posted only once.
import { getServiceClient } from "./supabase"
import { STOPPED_STORES } from "./constants"
import { postText } from "./coach-report"
import { slackPost, info, EMOJI, storeName } from "./slack-format"
import { tagSupplier } from "./slack-cases"

export const OVERCHARGE_CHANNEL_SHIPGOODS = "C0CRE96BAGY" // SHIPGOODS → #supplier-payments
export const OVERCHARGE_CHANNEL_USADROP = "C0CQYL8BX17" // USADROP → #usadrop-supplier-payments (after the switch)
const MAX_LINES = 25 // orders listed per message; the rest go in the next run

type Line = { title: string; variant_title?: string | null; unit_cost: number; quoted_unit?: number | null }
type Inv = {
  id: number | string; date: string; store: string; order_id_in_shop: string; amount: number
  has_price_discrepancy: boolean; quoted_total?: number | null; charged_quoted_lines?: number; items: Line[]
}

const keyOf = (inv: Inv) => `slack:overcharge:${inv.id}`
const usd = (n: number) => `$${n.toFixed(2)}`

function message(store: string, list: Inv[]): { root: string; list: string } {
  const total = list.reduce((s, i) => s + (i.charged_quoted_lines ?? i.amount) - (i.quoted_total ?? 0), 0)
  // One line per order in the channel's pinned format: Order # | Amount (USD) | Reason
  const rows = list.map((inv) => {
    const charged = inv.charged_quoted_lines ?? inv.amount
    const quoted = inv.quoted_total ?? 0
    const items = (inv.items || [])
      .filter((li) => li.quoted_unit != null && li.unit_cost - (li.quoted_unit ?? 0) > 0.5)
      .map((li) => `${li.title}${li.variant_title ? ` (${li.variant_title})` : ""} ${usd(li.unit_cost)} vs quote ${usd(li.quoted_unit ?? 0)}`)
    return `#${inv.order_id_in_shop}: ${usd(charged)}, quote ${usd(quoted)} (+${usd(charged - quoted)}, ${inv.date})${items.length ? `\n      ${items.join("; ")}` : ""}`
  })
  const n = list.length === 1 ? "1 order" : `${list.length} orders`
  return {
    root: slackPost({ emoji: EMOJI["supplier-payments"], what: `You charged us ${usd(total)} too much on ${n} (${storeName(store)}). The list is in the thread.`, todo: `${tagSupplier("shipgoods")} ShipGoods: take it off the next invoice.`.trim(), done: "credited" }), // Cici tagged (owner, 21 Dec 2026)
    list: info(rows.join("\n")),
  }
}

// origin = this deployment's URL; the invoices come from /api/supplier-data (same numbers as the page)
export async function runOverchargeSlack(origin: string, headers: Record<string, string>): Promise<{ posted: number; orders: number; waiting: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, orders: 0, waiting: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const res = await fetch(`${origin}/api/supplier-data`, { headers, cache: "no-store" })
  const j = await res.json().catch(() => null)
  if (!res.ok || !j) throw new Error(j?.error || `supplier-data HTTP ${res.status}`)
  if (j.stale) throw new Error(`ShipGoods didn't answer (${j.stale_error}); try again next run`)
  // Only orders that cost MORE than quoted as a whole (over $0.50). An order where one item was
  // above its quote but the order total is equal or lower (we saved money) is not sent.
  const extra = (i: Inv) => (i.charged_quoted_lines ?? i.amount) - (i.quoted_total ?? 0)
  const over = ((j.invoices || []) as Inv[]).filter((i) =>
    i.has_price_discrepancy && !STOPPED_STORES[i.store] && extra(i) > 0.5)

  const db = getServiceClient()
  const keys = over.map(keyOf)
  const done = new Set<string>()
  for (let i = 0; i < keys.length; i += 200) {
    const { data, error } = await db.from("todos").select("auto_key").in("auto_key", keys.slice(i, i + 200))
    if (error) throw new Error(error.message)
    for (const r of data || []) done.add(String(r.auto_key))
  }
  const todo = over.filter((i) => !done.has(keyOf(i)))

  const byStore = new Map<string, Inv[]>()
  for (const inv of todo) byStore.set(inv.store, [...(byStore.get(inv.store) || []), inv])
  let posted = 0, orders = 0
  const errors: string[] = []
  for (const [store, all] of Array.from(byStore)) {
    // These invoices come from ShipGoods (supplier-data), also old ones after a store switched to USAdrop:
    // the refund is owed by ShipGoods, so they always go to ShipGoods' #supplier-payments.
    const channel = OVERCHARGE_CHANNEL_SHIPGOODS
    // Claim first (unique todos key per invoice): only invoices this run claimed are posted, never twice
    const now = new Date().toISOString()
    const mine: Inv[] = []
    for (const inv of all.sort((a, b) => a.date.localeCompare(b.date))) {
      if (mine.length >= MAX_LINES) break
      const { error } = await db.from("todos").insert({ auto_key: keyOf(inv), label: `Posted overcharge in Slack: ${store} #${inv.order_id_in_shop}`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
      if (!error) mine.push(inv)
    }
    if (!mine.length) continue
    try {
      const m = message(store, mine)
      const ts = await postText(channel, m.root)
      if (ts) await postText(channel, m.list, false, undefined, ts).catch(() => null)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      await db.from("todos").delete().in("auto_key", mine.map(keyOf)) // not posted: next run tries again
      errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #supplier-payments` : `${store}: ${msg}`)
      continue
    }
    posted++
    orders += mine.length
  }
  return { posted, orders, waiting: todo.length - orders, errors }
}
