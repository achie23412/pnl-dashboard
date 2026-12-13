// COGS Invoices → Slack (server only). Every order the supplier billed ABOVE the quote (same rule as the
// "Charged above quote" tile: over $0.50 and 3% per unit) is posted once in the supplier's
// #supplier-payments channel, grouped per store, asking for the difference back as a credit.
// Orders billed below the quote, or equal/lower in total (we saved money), are never posted.
// Each posted order is remembered in the todos table (auto_key "slack:overcharge:<invoice id>"), so it
// is posted only once.
import { getServiceClient } from "./supabase"
import { STOPPED_STORES } from "./constants"
import { postText } from "./coach-report"
import { slackPost, EMOJI, storeName } from "./slack-format"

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

function message(store: string, list: Inv[]): string {
  const total = list.reduce((s, i) => s + (i.charged_quoted_lines ?? i.amount) - (i.quoted_total ?? 0), 0)
  // One line per order in the channel's pinned format: Order # | Amount (USD) | Reason
  const rows = list.map((inv) => {
    const charged = inv.charged_quoted_lines ?? inv.amount
    const quoted = inv.quoted_total ?? 0
    const items = (inv.items || [])
      .filter((li) => li.quoted_unit != null && li.unit_cost - (li.quoted_unit ?? 0) > 0.5)
      .map((li) => `${li.title}${li.variant_title ? ` (${li.variant_title})` : ""} ${usd(li.unit_cost)} vs quote ${usd(li.quoted_unit ?? 0)}`)
    const reason = `Charged above quote (${usd(charged)} vs ${usd(quoted)}, ${inv.date})${items.length ? `: ${items.join("; ")}` : ""}`
    return `#${inv.order_id_in_shop} | ${usd(charged - quoted)} | ${reason}`
  })
  return slackPost({
    emoji: EMOJI["supplier-payments"], issue: "Charged above quote", key: `\`${storeName(store)} | ${list.length === 1 ? "1 order" : `${list.length} orders`}\``,
    wrong: `we were billed more than the quoted price. Total too much: *+${usd(total)}*.`,
    details: ["`Order # | Too much (USD) | Reason`", ...rows],
    need: "ShipGoods: credit the difference on the next invoice.", within: "48 h", done: "credited",
  })
}

// origin = this deployment's URL; the invoices come from /api/supplier-data (same numbers as the page)
export async function runOverchargeSlack(origin: string, headers: Record<string, string>): Promise<{ posted: number; orders: number; waiting: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, orders: 0, waiting: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const res = await fetch(`${origin}/api/supplier-data`, { headers, cache: "no-store" })
  const j = await res.json().catch(() => null)
  if (!res.ok || !j) throw new Error(j?.error || `supplier-data HTTP ${res.status}`)
  if (j.stale) throw new Error(`ShipGoods didn't answer (${j.stale_error}); try again next run`)
  // Only orders that cost MORE than quoted as a whole (over $0.50 and 3%). An order where one item was
  // above its quote but the order total is equal or lower (we saved money) is not sent.
  const extra = (i: Inv) => (i.charged_quoted_lines ?? i.amount) - (i.quoted_total ?? 0)
  const over = ((j.invoices || []) as Inv[]).filter((i) =>
    i.has_price_discrepancy && !STOPPED_STORES[i.store] && extra(i) > 0.5 && extra(i) > 0.03 * (i.quoted_total ?? 0))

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
      await postText(channel, message(store, mine))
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
