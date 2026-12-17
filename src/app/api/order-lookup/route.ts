// Order lookup for customer service (owner, 17 Dec 2026, Slack findings 9: "an order lookup for Angel"). One box: an order
// number (#1197, 51096) or the customer's email / name → per matching order: the store, which supplier ships it (Store
// Settings' switch order), which Slack chat to ask in, the supplier cases on it with their status, and USAdrop Issues.
// Read-only: Shopify, slack_cases and supplier_issues are only read.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { findOrder } from "@/lib/refund-link"
import { shopifyGql } from "@/lib/gmc-health"
import { loadUsadropSwitch } from "@/lib/usadrop-switch"
import { supplierByNumber } from "@/lib/slack-words"
import { channelId } from "@/lib/slack-channels"
import { KIND, statusText, type Case } from "@/lib/slack-cases"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey", "LUMEGLASSES"]
const NAME: Record<string, string> = { LUMEGLASSES: "Lumé" }
const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
type Found = { store: string; id: string; name: string; created_at: string; email: string | null; customer: string | null; fulfilled: boolean; cancelled: boolean; items: string[] }

async function byNumber(n: string): Promise<Found[]> {
  const out = await Promise.all(STORES.map(async (store) => {
    // ShipGoods writes Lumé's numbers without Shopify's leading "1" (#20877 = Shopify #120877)
    const o = (await findOrder(store, n).catch(() => null)) || (store === "LUMEGLASSES" && n.length <= 5 ? await findOrder(store, `1${n}`).catch(() => null) : null)
    if (!o) return null
    return { store, id: o.id, name: o.name, created_at: o.created_at, email: o.email, customer: null, fulfilled: o.fulfilled, cancelled: o.cancelled, items: o.items.map((i) => `${i.qty} × ${i.title}${i.variant ? ` (${i.variant})` : ""}`) } as Found
  }))
  return out.filter((x): x is Found => !!x)
}

type GqlOrders = { orders: { nodes: { id: string; name: string; createdAt: string; email: string | null; cancelledAt: string | null; displayFulfillmentStatus: string; customer: { displayName: string } | null; lineItems: { nodes: { title: string; quantity: number; variantTitle: string | null }[] } }[] } }
async function byCustomer(q: string): Promise<Found[]> {
  const query = q.includes("@") ? `email:${q.replace(/["\\]/g, "")}` : `"${q.replace(/["\\]/g, "")}"`
  const out = await Promise.all(STORES.map(async (store) => {
    const d = await shopifyGql<GqlOrders>(store, `query($q: String!) { orders(first: 5, query: $q, sortKey: CREATED_AT, reverse: true) { nodes { id name createdAt email cancelledAt displayFulfillmentStatus customer { displayName } lineItems(first: 10) { nodes { title quantity variantTitle } } } } }`, { q: query }).catch(() => null)
    return (d?.orders.nodes || []).map((o) => ({
      store, id: o.id.split("/").pop() || "", name: o.name, created_at: o.createdAt, email: o.email, customer: o.customer?.displayName || null,
      fulfilled: /FULFILLED/.test(o.displayFulfillmentStatus) && !/UNFULFILLED/.test(o.displayFulfillmentStatus), cancelled: !!o.cancelledAt,
      items: o.lineItems.nodes.map((i) => `${i.quantity} × ${i.title}${i.variantTitle ? ` (${i.variantTitle})` : ""}`),
    }) as Found)
  }))
  return out.flat()
}

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach" && role !== "cs") return NextResponse.json({ error: "Not available" }, { status: 403 })
  const q = String(req.nextUrl.searchParams.get("q") || "").trim().slice(0, 120)
  if (q.length < 3) return NextResponse.json({ error: "Type an order number, email or name" }, { status: 400 })
  const num = q.match(/^#?\s*(\d{3,7})$/)?.[1]
  const orders = num ? await byNumber(num) : await byCustomer(q)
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
      store: NAME[o.store] || o.store, order: o.name, created_at: o.created_at, customer: o.customer, email: o.email, items: o.items,
      fulfilled: o.fulfilled, cancelled: o.cancelled, supplier: sup === "usadrop" ? "USAdrop" : "ShipGoods",
      switch_from: sw[o.store]?.name || null,
      chats: { open_orders: await chat(`${pre}open-orders`), order_updates: await chat(`${pre}order-updates`), address: await chat(`${pre}address-errors`) },
      cases, issues,
    }
  }))
  return NextResponse.json({ q, results })
}
