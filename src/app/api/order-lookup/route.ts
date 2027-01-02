// Order lookup for customer service (owner, 17 Dec 2026, Slack findings 9: "an order lookup for Angel"). One box: an order
// number (#1197, 51096) or the customer's email / name → per matching order: the store, which supplier ships it (Store
// Settings' switch order), its parcels with their tracking (owner, 2 Jan 2027: "go fix all"), which Slack chat to ask in, the supplier cases on it with their status, and USAdrop Issues.
// Read-only: Shopify, slack_cases and supplier_issues are only read.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { findOrders, orderDigits as digits, shopifyAdminUrl, STORE_NAME } from "@/lib/find-orders"
import { loadUsadropSwitch } from "@/lib/usadrop-switch"
import { supplierByNumber } from "@/lib/slack-words"
import { channelId } from "@/lib/slack-channels"
import { KIND, statusText, type Case } from "@/lib/slack-cases"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach" && role !== "cs") return NextResponse.json({ error: "Not available" }, { status: 403 })
  const q = String(req.nextUrl.searchParams.get("q") || "").trim().slice(0, 120)
  if (q.length < 3) return NextResponse.json({ error: "Type an order number, email or name" }, { status: 400 })
  const orders = await findOrders(q)
  if (!orders.length) return NextResponse.json({ q, results: [] })

  const db = getServiceClient()
  const sw = await loadUsadropSwitch()
  const nums = Array.from(new Set(orders.map((o) => digits(o.name))))
  const [casesR, issuesR] = await Promise.all([
    db.from("slack_cases").select("*").in("order_number", [...nums, ...nums.map((n) => `#${n}`)]).order("opened_at", { ascending: false }).limit(100),
    db.from("supplier_issues").select("id,store,order_number,problem,status,created_at,product_name").or(nums.map((n) => `order_number.ilike.%${n}%`).join(",")).limit(50),
  ])
  const chat = async (name: string) => ({ name: `#${name}`, link: await channelId(name).then((id) => `https://slack.com/app_redirect?channel=${id}`, () => null) })
  const results = await Promise.all(orders.map(async (o) => {
    const n = digits(o.name)
    const sup = supplierByNumber(sw[o.store]?.order ?? null, n) || "shipgoods"
    const pre = sup === "usadrop" ? "usadrop-" : ""
    const cases = ((casesR.data || []) as Case[]).filter((c) => digits(c.order_number) === n && (!c.store || c.store === o.store)).map((c) => {
      const th = (c.data?.thread as { channel?: string; ts?: string } | undefined) || (c.ts && c.channel ? { channel: c.channel, ts: c.ts } : undefined)
      return {
        id: c.id, what: (KIND as Record<string, { label: string }>)[c.kind]?.label || c.kind, title: c.title, supplier: c.supplier === "usadrop" ? "USAdrop" : "ShipGoods",
        status: statusText(c), open: !c.closed_at, opened_at: c.opened_at,
        slack: th?.channel && th.ts ? `https://slack.com/archives/${th.channel}/p${th.ts.replace(".", "")}` : null,
      }
    })
    const issues = ((issuesR.data || []) as { id: number; store: string; order_number: string | null; problem: string; status: string; created_at: string; product_name: string }[])
      .filter((i) => digits(i.order_number) === n && i.store === o.store).map((i) => ({ id: i.id, problem: i.problem, status: i.status, product: i.product_name, created_at: i.created_at }))
    return {
      store: STORE_NAME[o.store] || o.store, order: o.name, admin: shopifyAdminUrl(o.store, `orders/${o.id}`), created_at: o.created_at, customer: o.customer, email: o.email, items: o.items,
      fulfilled: o.fulfilled, cancelled: o.cancelled, partly: o.partly, parcels: o.parcels, supplier: sup === "usadrop" ? "USAdrop" : "ShipGoods",
      switch_from: sw[o.store]?.name || null,
      chats: { open_orders: await chat(`${pre}open-orders`), order_updates: await chat(`${pre}order-updates`), address: await chat(`${pre}address-errors`) },
      cases, issues,
    }
  }))
  return NextResponse.json({ q, results })
}
