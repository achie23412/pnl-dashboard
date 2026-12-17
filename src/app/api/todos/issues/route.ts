// GET → { auto: AutoTodo & {done} } — what the dashboard pages flag, as to-dos.
// Reuses the pages' own data routes (same rules as the pages), with the caller's login cookie.
// The slow ones (ShipGoods, Shopify disputes, CommsLayer) are kept 10 minutes per server.
import { checkRefunds } from "@/lib/refund-control"
import { NextRequest, NextResponse } from "next/server"
import { checkChannels } from "@/lib/slack-channels"
import { getServiceClient } from "@/lib/supabase"
import { buildIssueTodos, type IssueInput } from "@/lib/issue-todos"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const TTL = 10 * 60 * 1000
const cache = new Map<string, { at: number; data: unknown }>()

async function pageData<T>(origin: string, cookie: string, path: string, timeoutMs: number): Promise<T | null> {
  const hit = cache.get(path)
  if (hit && Date.now() - hit.at < TTL) return hit.data as T
  try {
    const res = await fetch(origin + path, { headers: { cookie }, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return hit ? (hit.data as T) : null
    const data = (await res.json()) as T
    cache.set(path, { at: Date.now(), data })
    return data
  } catch {
    return hit ? (hit.data as T) : null
  }
}

// Every ticked issue key. Supabase returns at most 1000 rows per request, so page through them.
async function doneIssueKeys(db: ReturnType<typeof getServiceClient>) {
  const rows: { auto_key: string; done: boolean }[] = []
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db.from("todos").select("auto_key,done").eq("source", "auto").eq("done", true).like("auto_key", "issue:%").order("auto_key").range(i, i + 999)
    if (error) return { data: rows, error }
    rows.push(...(data || []))
    if (!data || data.length < 1000) return { data: rows, error: null }
  }
}

const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

export async function GET(req: NextRequest) {
  const origin = new URL(req.url).origin
  const cookie = req.headers.get("cookie") || ""
  const db = getServiceClient()

  // The refunds these to-dos would show are checked in Shopify first (at most 8 s), so a refund done there a minute
  // ago never shows as a to-do (owner, 17 Dec 2026: "this is already done... should be synced automatically")
  const open = await db.from("cs_refunds").select("id").gte("refund_date", daysAgo(45)).neq("shopify_status", "refunded")
    .or("approval_status.eq.flagged,shopify_status.in.(not_refunded,partial,checking,pending)").limit(40)
  if (open.data?.length) {
    await Promise.race([
      checkRefunds(40, { ids: open.data.map((r) => Number(r.id)), olderThanMin: 5 }).catch(() => null),
      new Promise((r) => setTimeout(r, 8000)),
    ])
  }

  const [overchargePosted, refunds, shopRefunds, logged, priceFlags, qualityFlags, todos, supplier, supplyChain, disputes, inbox, gmc, suggestions, ladders, usadrop, addressSent, slack] = await Promise.all([
    // ShipGoods overpays go out on the weekly "Supplier credits" message (case-sources.ts syncCreditCases): posted =
    // on a credits message that is in Slack (has ts). The old 09:45 job (todos "slack:overcharge:") no longer runs.
    db.from("slack_cases").select("ts,data").eq("kind", "credits").eq("supplier", "shipgoods").limit(500),
    db.from("cs_refunds").select("id,store,order_number,amount,currency,amount_eur,approval_status,shopify_status,threat,refund_confirmed_by,refund_confirmed_at").gte("refund_date", daysAgo(45)),
    db.from("refunds").select("store,order_id,amount,date").eq("source", "shopify").gte("date", daysAgo(14)),
    db.from("cs_refunds").select("shopify_order_id").gte("refund_date", daysAgo(30)),
    db.from("cs_product_flags").select("store,product_title").eq("kind", "price"),
    db.from("cs_product_flags").select("store,product_title,status").eq("kind", "quality"),
    doneIssueKeys(db),
    pageData<IssueInput["supplier"]>(origin, cookie, "/api/supplier-data", 40000),
    pageData<IssueInput["supplyChain"]>(origin, cookie, "/api/supply-chain", 30000),
    pageData<{ disputes: IssueInput["disputes"] }>(origin, cookie, "/api/disputes", 45000),
    pageData<{ rows?: IssueInput["inbox"] }>(origin, cookie, "/api/inbox", 20000),
    pageData<{ issues?: IssueInput["gmcIssues"] }>(origin, cookie, "/api/gmc-health", 45000),
    pageData<{ suggestions?: IssueInput["priceSuggestions"] }>(origin, cookie, "/api/price-suggestions", 30000),
    pageData<{ ladders?: IssueInput["priceLadders"] }>(origin, cookie, "/api/price-ladder", 20000),
    pageData<NonNullable<IssueInput["usadrop"]>>(origin, cookie, `/api/usadrop-cogs?from=${daysAgo(14)}`, 40000),
    db.from("todos").select("auto_key").like("auto_key", "slack:address:%").limit(5000),
    Promise.race([checkChannels(), new Promise<null>((r) => setTimeout(() => r(null), 8000))]).catch(() => null),
  ])

  const loggedIds = new Set((logged.data || []).map((r) => digits(r.shopify_order_id)).filter(Boolean))
  const unlogged = (shopRefunds.data || []).filter((r) => digits(r.order_id) && !loggedIds.has(digits(r.order_id)))

  const auto = buildIssueTodos({
    refunds: refunds.data || [],
    unloggedShopifyRefunds: unlogged,
    supplier,
    slackMissing: slack && !slack.error ? slack.missing : null,
    slackCheckError: slack?.error || null,
    addressSent: addressSent.error ? null : (addressSent.data || []).map((r) => String(r.auto_key).slice("slack:address:".length)),
    overchargePosted: overchargePosted.error ? null : ((overchargePosted.data || []) as { ts: string | null; data: { items?: { key: string }[] } | null }[])
      .filter((r) => r.ts).flatMap((r) => (r.data?.items || []).map((i) => i.key)).filter((k) => k.startsWith("over:")).map((k) => k.slice(5)),
    creditsSync: await db.from("sync_status").select("ran_at,result").eq("key", "credits-sync").maybeSingle().then((r) => r.data as { ran_at: string; result: { errors?: string[]; shipgoods_over?: string[] } } | null, () => null),
    priceFlags: priceFlags.data || [],
    supplyChain,
    disputes: disputes?.disputes || null,
    inbox: inbox?.rows || null,
    qualityFlags: qualityFlags.data || [],
    gmcIssues: gmc?.issues || null,
    priceSuggestions: suggestions?.suggestions || null,
    priceLadders: ladders?.ladders || null,
    usadrop: usadrop?.missing ? usadrop : null,
  })

  const doneKeys = new Set((todos.data || []).map((t) => t.auto_key))
  const missing = [!supplier && "Supplier Costs", !supplyChain && "Supply Chain", !disputes && "Disputes", !inbox?.rows && "Inbox Queue", !gmc?.issues && "GMC Health", !suggestions?.suggestions && "Price Suggestions", !ladders?.ladders && "Price Ladder"].filter(Boolean)
  return NextResponse.json({ auto: auto.map((t) => ({ ...t, done: doneKeys.has(t.key) })), missing })
}
