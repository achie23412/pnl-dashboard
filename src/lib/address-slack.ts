// Address errors → Angel in Slack (server only). Owner, 11 Dec 2026: "for address issue make Angel email the customer
// direct, via message in Slack channel, automatic". Every order ShipGoods can't ship because the address failed
// validation is posted once in #cs-angel with the customer's name, email, the address as entered and a ready-to-send
// email. Angel emails the customer, corrects the address on Order Issues / ShipGoods and reacts ✅.
// Each order is remembered in todos (auto_key "slack:address:<store>:<order>"), so it's posted only once.
import { getServiceClient } from "./supabase"
import { postText, slackApi } from "./coach-report"
import { shopify } from "./gmc-health"

const BRAND: Record<string, string> = { LUMEGLASSES: "Lumé" }
const keyOf = (store: string, order: string) => `slack:address:${store}:${order}`

type SCOrder = { order_number: string; store: string; status: string; problem?: string | null; age_hours: number }
type ShopOrder = {
  name: string; email?: string | null
  customer?: { first_name?: string | null; email?: string | null } | null
  shipping_address?: { name?: string | null; first_name?: string | null; address1?: string | null; address2?: string | null; city?: string | null; zip?: string | null; province?: string | null; country?: string | null; phone?: string | null } | null
}

// #cs-angel's id: SLACK_ANGEL_CHANNEL in Vercel, otherwise looked up by name (needs the channels:read scope)
async function angelChannel(): Promise<string> {
  if (process.env.SLACK_ANGEL_CHANNEL) return process.env.SLACK_ANGEL_CHANNEL
  let cursor = ""
  for (let i = 0; i < 10; i++) {
    const j = await slackApi("conversations.list", { types: "public_channel,private_channel", exclude_archived: true, limit: 1000, ...(cursor ? { cursor } : {}) }, false)
    const hit = ((j.channels || []) as { id: string; name: string }[]).find((c) => c.name === "cs-angel")
    if (hit) return hit.id
    cursor = j.response_metadata?.next_cursor || ""
    if (!cursor) break
  }
  throw new Error("#cs-angel not found: add the PnL Coach Report app to #cs-angel, or set SLACK_ANGEL_CHANNEL in Vercel")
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
  const { data, error } = await db.from("todos").select("auto_key").in("auto_key", errorsList.map((o) => keyOf(o.store, o.order_number)))
  if (error) throw new Error(error.message)
  const done = new Set((data || []).map((r) => String(r.auto_key)))
  const todo = errorsList.filter((o) => !done.has(keyOf(o.store, o.order_number))).slice(0, 15)
  if (!todo.length) return { posted: 0, orders: 0, errors: [] }

  const channel = await angelChannel()
  const errors: string[] = []
  const parts: string[] = []
  for (const o of todo) {
    const s = await shopOrder(o.store, o.order_number).catch((e) => { errors.push(`#${o.order_number}: ${e instanceof Error ? e.message : String(e)}`); return null })
    parts.push(block(o.store, o, s))
  }
  const text = [
    `:house_with_garden: *Address problem: please email ${todo.length === 1 ? "this customer" : `these ${todo.length} customers`}*`,
    "ShipGoods can't ship these orders until the address is fixed. Email the customer (text below), then correct the address on Order Issues (ShipGoods) and react ✅ on this post.",
    "",
    parts.join("\n\n"),
  ].join("\n")
  try {
    await postText(channel, text)
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    throw new Error(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #cs-angel` : msg)
  }
  const now = new Date().toISOString()
  const up = await db.from("todos").upsert(
    todo.map((o) => ({ auto_key: keyOf(o.store, o.order_number), label: `Address error sent to Angel: ${o.store} #${o.order_number}`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })),
    { onConflict: "auto_key" },
  )
  if (up.error) errors.push(`posted, but couldn't save it as posted: ${up.error.message}`)
  return { posted: 1, orders: todo.length, errors }
}
