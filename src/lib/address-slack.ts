// Address errors → Slack (server only). Owner, 11 Dec 2026: Angel emails the customer directly, from a Slack message,
// automatically; the ORDER NUMBER decides the chat: before the store's USAdrop switch order → #address-errors
// (ShipGoods), from it on → #usadrop-address-errors. Each post has the customer's name, email, the address as
// entered and a ready-to-send email. Angel emails the customer, puts the corrected address in the thread for the
// supplier and reacts ✅.
// Never twice: each order is CLAIMED in todos (auto_key "slack:address:<store>:<order>", unique) BEFORE posting.
// Only orders this run claimed are posted; if the post fails the claims are removed so the next run tries again.
//
// Two sources (owner, 13 Dec 2026: "take shopify notifications if it says address incorrect"):
//  - ShipGoods' supply-chain feed (status address_error) → by order number, mostly #address-errors
//  - Shopify's own address check (Order.shippingAddress.validationResultSummary = ERROR, "very likely to contain
//    invalid information") for USAdrop orders (switched stores, order number from the switch on) that haven't shipped
//    → #usadrop-address-errors. USAdrop has no address-error feed. WARNING ("might contain") too, since 21 Dec 2026
//    (owner: "Yes, post warnings"), with its own Problem line so the chat can tell the two apart.
// Same claim key for both, so an order is posted once whichever source sees it first.
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { shopify } from "./gmc-health"
import { loadUsadropSwitch } from "./usadrop-switch"
import { channelId, channelName, supplierForOrder, type Supplier } from "./slack-channels"
import { gql } from "./shopify-direct"
import { getShopifyToken } from "./shopify-sessions"
import { SHOPIFY_STORES } from "./constants"
import { isUsadropOrderNo, type UsadropSwitch } from "./usadrop-switch"
import { slackPost, orderRef, EMOJI } from "./slack-format"
import { loadThreads, saveThreads } from "./tracking-slack"

const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const keyOf = (store: string, order: string) => `slack:address:${store}:${order}`

type SCOrder = { order_number: string; store: string; status: string; problem?: string | null; age_hours: number; created_at?: string }
type ShopOrder = {
  id?: number; name: string; email?: string | null
  customer?: { first_name?: string | null; email?: string | null } | null
  shipping_address?: { name?: string | null; first_name?: string | null; address1?: string | null; address2?: string | null; city?: string | null; zip?: string | null; province?: string | null; country?: string | null; phone?: string | null } | null
}

async function shopOrder(store: string, number: string): Promise<ShopOrder | null> {
  const digits = number.replace(/\D/g, "")
  const j = await shopify<{ orders: ShopOrder[] }>(store, `orders.json?status=any&name=${encodeURIComponent("#" + digits)}&fields=id,name,email,customer,shipping_address`)
  return j.orders?.find((o) => o.name.replace(/\D/g, "") === digits) || j.orders?.[0] || null
}

function parts(store: string, o: SCOrder, s: ShopOrder | null, sup: Supplier): { root: string; email: string } {
  const brand = BRAND[store] || store
  const a = s?.shipping_address
  const first = a?.first_name || s?.customer?.first_name || (a?.name || "").split(" ")[0] || "there"
  const email = s?.email || s?.customer?.email || "email not found in Shopify"
  const addr = a ? [a.address1, a.address2, a.zip, a.city, a.province, a.country].filter(Boolean).join(", ") : "address not found in Shopify"
  const who = sup === "usadrop" ? "USAdrop" : "ShipGoods"
  const cfg = SHOPIFY_STORES[store]
  const url = s?.id && cfg ? `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/orders/${s.id}` : null
  const angel = process.env.SLACK_ANGEL_MENTION ? `${process.env.SLACK_ANGEL_MENTION} ` : ""
  const root = slackPost({
    emoji: EMOJI["address-errors"], what: `${orderRef(o.order_number, store, url)} has a wrong address.`,
    todo: [`${angel}Customer service: email the customer (the email is in the thread).`, `${who}: don't ship yet.`], done: "shipped to the right address",
  })
  // First reply: who to send it to, and the email, ready to copy
  const mail = [
    `:email: Send this to ${email}${a?.phone ? ` (phone ${a.phone})` : ""}:`,
    "```",
    `Subject: Your ${brand} order #${o.order_number}`,
    "",
    `Hi ${first}, thank you for your order! Our courier can't find your address:`,
    addr,
    "Can you send us your full address and phone number? Then we ship right away.",
    "",
    brand,
    "```",
  ].join("\n")
  return { root, email: mail }
}

export async function runAddressSlack(origin: string, headers: Record<string, string>): Promise<{ posted: number; orders: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, orders: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const res = await fetch(`${origin}/api/supply-chain`, { headers, cache: "no-store" })
  const j = await res.json().catch(() => null)
  if (!res.ok || !j) throw new Error(j?.error || `supply-chain HTTP ${res.status}`)
  const errorsList = ((j.orders || []) as SCOrder[]).filter((o) => o.status === "address_error" && o.order_number)
  if (!errorsList.length) return { posted: 0, orders: 0, errors: [] }

  return postAddressErrors(errorsList, await loadUsadropSwitch())
}

async function postAddressErrors(errorsList: SCOrder[], sw: UsadropSwitch, only?: Supplier): Promise<{ posted: number; orders: number; errors: string[] }> {
  const db = getServiceClient()
  // Skip orders posted before (the claim below still guards against two runs at once)
  const prev = await db.from("todos").select("auto_key").in("auto_key", errorsList.map((o) => keyOf(o.store, o.order_number)))
  if (prev.error) throw new Error(prev.error.message)
  const done = new Set((prev.data || []).map((r) => String(r.auto_key)))
  const fresh = errorsList.filter((o) => !done.has(keyOf(o.store, o.order_number)))
  const errors: string[] = []
  let posted = 0, orders = 0
  // Group by supplier channel (ShipGoods / USAdrop, by order number)
  const groups = new Map<Supplier, SCOrder[]>()
  for (const o of fresh) {
    const sup = supplierForOrder(sw, o.store, String(o.created_at || "").slice(0, 10), o.order_number)
    if (only && sup !== only) continue
    groups.set(sup, [...(groups.get(sup) || []), o])
  }
  // One post per order (its own thread), the customer email as the first reply. Never twice: claimed first.
  const threads = await loadThreads()
  let dirty = false
  for (const [sup, list] of Array.from(groups)) {
    const name = channelName("address-errors", sup)
    let channel: string
    try { channel = await channelId(name) } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); continue }
    for (const o of list.slice(0, 15)) {
      const now = new Date().toISOString()
      const k = keyOf(o.store, o.order_number)
      const { error } = await db.from("todos").insert({ auto_key: k, label: `Address error posted in #${name}: ${o.store} #${o.order_number}`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
      if (error) continue // posted before, or by a parallel run
      const shop = await shopOrder(o.store, o.order_number).catch((e) => { errors.push(`#${o.order_number}: ${e instanceof Error ? e.message : String(e)}`); return null })
      const msg = parts(o.store, o, shop, sup)
      try {
        const ts = await postText(channel, msg.root)
        if (!ts) throw new Error("Slack returned no message id")
        threads[`${o.store}|${o.order_number}|address-errors`] = { store: o.store, order: o.order_number, channel, ts, opened_at: now, issue: "address_error" }
        dirty = true
        posted++
        orders++
        await postText(channel, msg.email, false, undefined, ts).catch((e) => errors.push(`#${o.order_number} email reply: ${e instanceof Error ? e.message : String(e)}`))
      } catch (e) {
        const m = e instanceof Error ? e.message : String(e)
        errors.push(/not_in_channel|channel_not_found/.test(m) ? `${m}: add the PnL Coach Report app to #${name}` : `#${name}: ${m}`)
        await db.from("todos").delete().eq("auto_key", k) // not posted: next run tries again
      }
    }
  }
  if (dirty) await saveThreads({ ...(await loadThreads()), ...threads })
  return { posted, orders, errors }
}

// ---- Shopify's address check → #usadrop-address-errors (USAdrop orders not shipped yet) ----
const ADDR_Q = `query($q: String!, $after: String) {
  orders(first: 50, query: $q, after: $after, sortKey: CREATED_AT) {
    nodes { name createdAt test cancelledAt displayFulfillmentStatus shippingAddress { validationResultSummary } }
    pageInfo { hasNextPage endCursor }
  }
}`
type AddrNode = { name: string; createdAt: string; test: boolean; cancelledAt: string | null; displayFulfillmentStatus: string | null; shippingAddress: { validationResultSummary: string | null } | null }
type AddrPage = { orders: { nodes: AddrNode[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }

// What Shopify's address check said about each store's USAdrop orders of the last 14 days (owner, 21 Dec 2026: no ADDRESS
// PROBLEM for the Google stores since ShipGoods stopped importing their orders, and no way to see whether this check
// worked). summary = Shopify's validationResultSummary; "none" = Shopify didn't check that address. open = not shipped yet.
export type AddressCheckStore = { orders: number; open: number; error: number; warning: number; no_issues: number; none: number; error_open: string[]; warning_open: string[] }

// days = how far back: 14 for the 2-hourly check, 3 for the check in every 15-minute run (case-sources.ts)
export async function shopifyAddressErrors(sw: UsadropSwitch, days = 14): Promise<{ orders: SCOrder[]; errors: string[]; stats: Record<string, AddressCheckStore> }> {
  const orders: SCOrder[] = []
  const errors: string[] = []
  const stats: Record<string, AddressCheckStore> = {}
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  for (const store of Object.keys(sw)) {
    const cfg = SHOPIFY_STORES[store]
    if (!cfg) continue
    try {
      const token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) { errors.push(`${store}: no Shopify token`); continue }
      let after: string | null = null
      for (let page = 0; page < 20; page++) {
        const j: AddrPage = await gql<AddrPage>(cfg.domain, token, ADDR_Q, { q: `created_at:>=${since}`, after })
        for (const o of j.orders.nodes) {
          if (o.test || o.cancelledAt || !isUsadropOrderNo(sw, store, o.name)) continue
          const st = (stats[store] ||= { orders: 0, open: 0, error: 0, warning: 0, no_issues: 0, none: 0, error_open: [], warning_open: [] })
          const summary = o.shippingAddress?.validationResultSummary || null
          const open = /UNFULFILLED|ON_HOLD|SCHEDULED|IN_PROGRESS|OPEN/i.test(String(o.displayFulfillmentStatus))
          st.orders++
          if (open) st.open++
          if (summary === "ERROR") st.error++
          else if (summary === "WARNING") st.warning++
          else if (summary === "NO_ISSUES") st.no_issues++
          else st.none++
          if (!open || (summary !== "ERROR" && summary !== "WARNING")) continue
          const list = summary === "ERROR" ? st.error_open : st.warning_open
          if (list.length < 20) list.push(o.name)
          const problem = summary === "ERROR" ? "Shopify's address check: the address is very likely invalid" : "Shopify's address check: the address might be wrong (warning)"
          orders.push({ order_number: o.name.replace(/^#/, ""), store, status: "address_error", problem, age_hours: (Date.now() - Date.parse(o.createdAt)) / 3600000, created_at: o.createdAt })
        }
        if (!j.orders.pageInfo.hasNextPage) break
        after = j.orders.pageInfo.endCursor
      }
    } catch (e) {
      errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { orders, errors, stats }
}

export async function runShopifyAddressSlack(): Promise<{ posted: number; orders: number; found: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, orders: 0, found: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const sw = await loadUsadropSwitch()
  const { orders, errors } = await shopifyAddressErrors(sw)
  if (!orders.length) return { posted: 0, orders: 0, found: 0, errors }
  const r = await postAddressErrors(orders, sw, "usadrop")
  return { ...r, found: orders.length, errors: [...errors, ...r.errors] }
}
