// Address errors → Slack (server only). Owner, 11 Dec 2026: Angel emails the customer directly, from a Slack message,
// automatically; the ORDER NUMBER decides the chat: before the store's USAdrop switch order → #address-errors
// (ShipGoods), from it on → #usadrop-address-errors. Each post has the customer's name, email, the address as
// entered and a ready-to-send email. Angel emails the customer, puts the corrected address in the thread for the
// supplier and reacts ✅.
// Never twice: each order is CLAIMED in todos (auto_key "slack:address:<store>:<order>", unique) BEFORE posting.
// Only orders this run claimed are posted; if the post fails the claims are removed so the next run tries again.
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { shopify } from "./gmc-health"
import { loadUsadropSwitch } from "./usadrop-switch"
import { channelId, channelName, supplierForOrder, type Supplier } from "./slack-channels"

const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const keyOf = (store: string, order: string) => `slack:address:${store}:${order}`

type SCOrder = { order_number: string; store: string; status: string; problem?: string | null; age_hours: number; created_at?: string }
type ShopOrder = {
  name: string; email?: string | null
  customer?: { first_name?: string | null; email?: string | null } | null
  shipping_address?: { name?: string | null; first_name?: string | null; address1?: string | null; address2?: string | null; city?: string | null; zip?: string | null; province?: string | null; country?: string | null; phone?: string | null } | null
}

async function shopOrder(store: string, number: string): Promise<ShopOrder | null> {
  const digits = number.replace(/\D/g, "")
  const j = await shopify<{ orders: ShopOrder[] }>(store, `orders.json?status=any&name=${encodeURIComponent("#" + digits)}&fields=name,email,customer,shipping_address`)
  return j.orders?.find((o) => o.name.replace(/\D/g, "") === digits) || j.orders?.[0] || null
}

function block(store: string, o: SCOrder, s: ShopOrder | null): string {
  const brand = BRAND[store] || store
  const a = s?.shipping_address
  const first = a?.first_name || s?.customer?.first_name || (a?.name || "").split(" ")[0] || "there"
  const email = s?.email || s?.customer?.email || "email not found in Shopify"
  const addr = a ? [a.address1, a.address2, a.zip, a.city, a.province, a.country].filter(Boolean).join(", ") : "address not found in Shopify"
  return [
    `*${brand} #${o.order_number}* · ${a?.name || first} · ${email}${a?.phone ? ` · ${a.phone}` : ""}`,
    `Address as entered: ${addr}`,
    `Problem: ${o.problem || "Address validation failed"} (waiting ${Math.round(o.age_hours)} h)`,
    "Email to send:",
    "```",
    `Subject: Quick check on your ${brand} order #${o.order_number}`,
    "",
    `Hi ${first},`,
    "",
    `Thank you for your order! Our courier couldn't confirm your delivery address:`,
    addr,
    "",
    "Could you reply with your full address (street and house number, apartment if any, postcode, city and country) and a phone number for the courier? We'll ship your order as soon as we have it.",
    "",
    `Kind regards,`,
    `${brand} Customer Service`,
    "```",
  ].join("\n")
}

export async function runAddressSlack(origin: string, headers: Record<string, string>): Promise<{ posted: number; orders: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, orders: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const res = await fetch(`${origin}/api/supply-chain`, { headers, cache: "no-store" })
  const j = await res.json().catch(() => null)
  if (!res.ok || !j) throw new Error(j?.error || `supply-chain HTTP ${res.status}`)
  const errorsList = ((j.orders || []) as SCOrder[]).filter((o) => o.status === "address_error" && o.order_number)
  if (!errorsList.length) return { posted: 0, orders: 0, errors: [] }

  const db = getServiceClient()
  const sw = await loadUsadropSwitch()
  // Skip orders posted before (the claim below still guards against two runs at once)
  const prev = await db.from("todos").select("auto_key").in("auto_key", errorsList.map((o) => keyOf(o.store, o.order_number)))
  if (prev.error) throw new Error(prev.error.message)
  const done = new Set((prev.data || []).map((r) => String(r.auto_key)))
  const fresh = errorsList.filter((o) => !done.has(keyOf(o.store, o.order_number)))
  const errors: string[] = []
  let posted = 0, orders = 0
  // One post per supplier channel (ShipGoods / USAdrop, by order number)
  const groups = new Map<Supplier, SCOrder[]>()
  for (const o of fresh) {
    const sup = supplierForOrder(sw, o.store, String(o.created_at || "").slice(0, 10), o.order_number)
    groups.set(sup, [...(groups.get(sup) || []), o])
  }
  for (const [sup, list] of Array.from(groups)) {
    const name = channelName("address-errors", sup)
    let channel: string
    try { channel = await channelId(name) } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); continue }
    // Claim first: the unique auto_key makes a second run (or a parallel one) skip what this run took
    const now = new Date().toISOString()
    const mine: SCOrder[] = []
    for (const o of list.slice(0, 15)) {
      const { error } = await db.from("todos").insert({ auto_key: keyOf(o.store, o.order_number), label: `Address error posted in #${name}: ${o.store} #${o.order_number}`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
      if (!error) mine.push(o)
    }
    if (!mine.length) continue
    const parts: string[] = []
    for (const o of mine) {
      const s = await shopOrder(o.store, o.order_number).catch((e) => { errors.push(`#${o.order_number}: ${e instanceof Error ? e.message : String(e)}`); return null })
      parts.push(block(o.store, o, s))
    }
    const mention = process.env.SLACK_ANGEL_MENTION ? `${process.env.SLACK_ANGEL_MENTION} ` : "Angel: "
    const text = [
      `:house_with_garden: *Address problem: ${mine.length === 1 ? "1 order" : `${mine.length} orders`} can't ship*`,
      `${mention}please email ${mine.length === 1 ? "this customer" : "these customers"} (text below). Put the corrected address in this thread for ${sup === "usadrop" ? "USAdrop" : "ShipGoods"} and react ✅ when it's fixed.`,
      "",
      parts.join("\n\n"),
    ].join("\n")
    try {
      await postText(channel, text)
      posted++
      orders += mine.length
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #${name}` : `#${name}: ${msg}`)
      // Not posted: give the orders back so the next run tries again
      await db.from("todos").delete().in("auto_key", mine.map((o) => keyOf(o.store, o.order_number)))
    }
  }
  return { posted, orders, errors }
}
