// GET → { auto: AutoTodo & {done} } — what the dashboard pages flag, as to-dos.
// Reuses the pages' own data routes (same rules as the pages), with the caller's login cookie.
// The slow ones (ShipGoods, Shopify disputes, CommsLayer) are kept 10 minutes per server; ?fresh=1 (sent once after a
// save on the dashboard, lib/todo-pages.ts) reads them again, so a dispute just answered leaves the list at once.
import { unpackIssues, type PackedIssues } from "@/lib/gmc-issues"
import { checkRefunds } from "@/lib/refund-control"
import { NextRequest, NextResponse } from "next/server"
import { checkChannels } from "@/lib/slack-channels"
import { getServiceClient } from "@/lib/supabase"
import { buildIssueTodos, settleIssueTicks, type IssueInput } from "@/lib/issue-todos"
import { beingFixed, cogsToFix, FIXING_KEY } from "@/lib/cogs-open"
import { loadAsks } from "@/lib/slack-asks"
import { WEEK_TODO_HOURS } from "@/lib/cost-week-text"
import { loadCostWeek } from "@/lib/cost-week"
import { notChecked } from "@/lib/dispute-rules"
import { STOPPED_STORES, storeLabel } from "@/lib/constants"
import { withoutReason } from "@/lib/refund-rows"
import { refundsToCancel } from "@/lib/refund-cancel"
import { needsYou } from "@/lib/refund-cancel-rules"
import { isLowerPrice, latest } from "@/lib/case-rules"
import { loadSavedLive } from "@/lib/live-quote-rows"
import { getRole } from "@/lib/auth-role"
import { CHANGED_KEY, isFinished, savedKey, usableList } from "@/lib/saved-todos"

type DisputesPage = { disputes: IssueInput["disputes"]; stores?: { store: string; error: string | null }[]; whop?: { account: string; needs_answer: string[]; error: string | null }[] }
type InboxPage = { rows?: NonNullable<IssueInput["inbox"]>; pending?: number; errors?: string[] }

export const dynamic = "force-dynamic"
export const maxDuration = 60

const TTL = 10 * 60 * 1000
const stopped = Object.keys(STOPPED_STORES)
// A page that fails to answer is shown from its last answer only while that is at most 30 minutes old; older = the
// page counts as missing (before, a failed read served any old answer, however old; audit, 20 Dec 2026)
const STALE_MAX = 30 * 60 * 1000
const cache = new Map<string, { at: number; data: unknown }>()

// complete: an answer that misses a part (a store that didn't answer, tickets not read yet) is kept 1 minute instead of
// 10, so the next load reads the rest (audit, 22 Dec 2026)
// from: told when an answer from memory is used, and how old it is
async function pageData<T>(origin: string, cookie: string, path: string, timeoutMs: number, fresh = false, complete?: (d: T) => boolean, from?: (at: number) => void): Promise<T | null> {
  const hit = cache.get(path)
  const kept = () => { from?.(hit!.at); return hit!.data as T }
  if (!fresh && hit && Date.now() - hit.at < TTL) return kept()
  const old = () => (hit && Date.now() - hit.at < STALE_MAX ? kept() : null)
  try {
    const res = await fetch(origin + path, { headers: { cookie }, cache: "no-store", signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return old()
    const data = (await res.json()) as T
    cache.set(path, { at: complete && !complete(data) ? Date.now() - TTL + 60_000 : Date.now(), data })
    return data
  } catch {
    return old()
  }
}

// Every ticked issue key, with the item ids the tick covered (note; lib/issue-todos.ts settleIssueTicks). Supabase
// returns at most 1000 rows per request, so page through them.
async function doneIssueKeys(db: ReturnType<typeof getServiceClient>) {
  const rows: { auto_key: string; done: boolean; note: string | null }[] = []
  for (let i = 0; ; i += 1000) {
    const { data, error } = await db.from("todos").select("auto_key,done,note").eq("source", "auto").eq("done", true).like("auto_key", "issue:%").order("auto_key").range(i, i + 999)
    if (error) return { data: rows, error }
    rows.push(...(data || []))
    if (!data || data.length < 1000) return { data: rows, error: null }
  }
}

const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)

// Waits for all parts of an object at once instead of one after the other
async function together<T extends object>(x: T): Promise<{ [K in keyof T]: Awaited<T[K]> }> {
  const keys = Object.keys(x) as (keyof T)[]
  const values = await Promise.all(keys.map((k) => x[k]))
  return Object.fromEntries(keys.map((k, i) => [k, values[i]])) as { [K in keyof T]: Awaited<T[K]> }
}

export async function GET(req: NextRequest) {
  const origin = new URL(req.url).origin
  const fresh = new URL(req.url).searchParams.get("fresh") === "1"
  const cookie = req.headers.get("cookie") || ""
  const db = getServiceClient()
  const started = Date.now()
  const role = await getRole().catch(() => null) // null (a job without a login): nothing saved, nothing served

  // ?saved=1: the last finished list of this login at once, with today's ticks (lib/saved-todos.ts). auto null = there is none
  if (new URL(req.url).searchParams.get("saved") === "1") {
    const [saved, ticks] = await Promise.all([
      role ? db.from("sync_status").select("key,ran_at,result").in("key", [savedKey(role), CHANGED_KEY]) : null,
      doneIssueKeys(db),
    ])
    const list = !saved || saved.error || ticks.error ? null : usableList(saved.data, role, Date.now())
    return NextResponse.json(list ? { ...list, auto: settleIssueTicks(list.auto, ticks.data) } : { auto: null })
  }
  // Something was just saved on a page: lists from before this moment are not shown any more
  const noted = fresh ? db.from("sync_status").upsert({ key: CHANGED_KEY, ran_at: new Date(started).toISOString(), ok: true, result: {} }, { onConflict: "key" }).then(() => null, () => null) : null
  let oldest = started // the oldest page answer in this list
  const from = (at: number) => { oldest = Math.min(oldest, at) }

  // The refunds these to-dos would show are checked in Shopify first (at most 8 s), so a refund done there a minute
  // ago never shows as a to-do (owner, 17 Dec 2026: "this is already done... should be synced automatically"). Only the
  // read of those refunds waits for it; everything else starts at once (31 Dec 2026: up to 8 s on every load)
  const checked: Promise<unknown> = Promise.resolve(db.from("cs_refunds").select("id").gte("refund_date", daysAgo(45)).neq("shopify_status", "refunded")
    .or("approval_status.eq.flagged,shopify_status.in.(not_refunded,partial,checking,pending)").limit(40)
  ).then((open) => !open.data?.length ? null : Promise.race([
    checkRefunds(40, { ids: open.data.map((r) => Number(r.id)), olderThanMin: 5 }).catch(() => null),
    new Promise((r) => setTimeout(r, 8000)),
  ]))

  // Shopify's refunds of the last 14 days, and which of those orders the supplier still has to cancel
  const shopRefundsRead = Promise.resolve(db.from("refunds").select("store,order_id,amount,date,reason").eq("source", "shopify").gte("date", daysAgo(14)))
  const toCancelRead = Promise.race([
    shopRefundsRead.then((r) => (r.error ? null : refundsToCancel((r.data || []) as { store: string; order_id: string }[]))),
    new Promise<null>((r) => setTimeout(() => r(null), 25000)),
  ]).catch(() => null)

  const [overchargePosted, refunds, shopRefunds, logged, priceFlags, qualityFlags, todos, supplier, supplyChain, disputes, inbox, gmc, suggestions, ladders, usadrop, addressSent, slack, waitCases, waitIssues, addressCases, stockToRead, toQuote] = await Promise.all([
    // ShipGoods overpays go out on the weekly "Supplier credits" message (case-sources.ts syncCreditCases): posted =
    // on a credits message that is in Slack (has ts). The old 09:45 job (todos "slack:overcharge:") no longer runs.
    db.from("slack_cases").select("ts,data").eq("kind", "credits").eq("supplier", "shipgoods").limit(500),
    checked.then(() => db.from("cs_refunds").select("id,store,order_number,amount,currency,amount_eur,approval_status,shopify_status,threat,refund_confirmed_by,refund_confirmed_at").gte("refund_date", daysAgo(45))),
    shopRefundsRead,
    db.from("cs_refunds").select("shopify_order_id,logged_by,reason_note,created_at").gte("refund_date", daysAgo(30)),
    db.from("cs_product_flags").select("store,product_title").eq("kind", "price"),
    db.from("cs_product_flags").select("store,product_title,status").eq("kind", "quality"),
    doneIssueKeys(db),
    pageData<NonNullable<IssueInput["supplier"]> & { usadrop_unread?: Record<string, string | null> }>(origin, cookie, "/api/supplier-data", 40000, fresh, undefined, from),
    pageData<IssueInput["supplyChain"]>(origin, cookie, "/api/supply-chain", 30000, fresh, undefined, from),
    pageData<DisputesPage>(origin, cookie, "/api/disputes", 45000, fresh, (d) => !notChecked({ disputes: d, reads: [], stopped }).length, from),
    pageData<InboxPage>(origin, cookie, "/api/inbox", 20000, fresh, (d) => !notChecked({ inbox: d, reads: [] }).length, from),
    pageData<{ issues?: PackedIssues; feed_gap?: IssueInput["feedGap"] }>(origin, cookie, "/api/gmc-health", 45000, fresh, undefined, from),
    pageData<{ suggestions?: IssueInput["priceSuggestions"] }>(origin, cookie, "/api/price-suggestions", 30000, fresh, undefined, from),
    pageData<{ ladders?: IssueInput["priceLadders"] }>(origin, cookie, "/api/price-ladder", 20000, fresh, undefined, from),
    pageData<NonNullable<IssueInput["usadrop"]> & { errors?: string[] }>(origin, cookie, `/api/usadrop-cogs?from=${daysAgo(14)}`, 40000, fresh, undefined, from),
    db.from("todos").select("auto_key").like("auto_key", "slack:address:%").limit(5000),
    // Slack's channel list, at most once every 10 minutes per server (it used to be read on every call, with the bot
    // token the case system posts with; audit, 20 Dec 2026)
    Promise.race([checkChannels({ maxAgeMs: 10 * 60_000 }), new Promise<null>((r) => setTimeout(() => r(null), 8000))]).catch(() => null),
    // Waiting on us (Slack findings 5 and 8, 17 Dec 2026)
    db.from("slack_cases").select("id,kind,supplier,store,order_number,title,status,data,history,opened_at").is("closed_at", null).in("status", ["waiting_keano", "waiting_cs", "waiting_customer"]).limit(500),
    db.from("supplier_issues").select("id,store,product_name,order_number,status,updated_at").eq("status", "waiting_owner").limit(200),
    // Address cases the case job posted in Slack (ts) or that are closed (shipped, refunded): those orders are handled
    db.from("slack_cases").select("store,order_number,ts,closed_at").eq("kind", "address").not("store", "is", null).not("order_number", "is", null).limit(5000),
    db.from("slack_cases").select("id,supplier,store,title,updated_at,supplier_replied_at,data").eq("kind", "stock").is("closed_at", null).eq("needs_look", true).limit(200),
    // The live products USAdrop still has to quote, as last saved by Ready for Quotation or the quotation alert (every 2 hours)
    loadSavedLive().then((rows) => rows && rows.filter((r) => r.status === "needs_quote").map((r) => `${r.store}|${r.id}`), () => null),
  ])

  // The ticks not read = everything you ticked would open again: an error, so the page keeps its last list (audit, 22 Dec 2026)
  if (todos.error) return NextResponse.json({ error: `the ticked to-dos could not be read (${todos.error.message})` }, { status: 503 })

  // Shopify refunds without a reason from a person. One of the two reads failed = no list (it would name every refund)
  const unlogged = logged.error || shopRefunds.error ? [] : withoutReason(shopRefunds.data || [], logged.data || []).map((x) => x.refund)

  // Supplier Costs: only what nothing is fixing. The menu's number uses the same list (api/supplier-data), so it is saved
  const fixing = beingFixed(ladders?.ladders, suggestions?.suggestions)
  const fixingSaved = !fixing ? null : db.from("sync_status").upsert({ key: FIXING_KEY, ran_at: new Date().toISOString(), ok: true, result: { fixing } }, { onConflict: "key" }).then(() => null, () => null)

  const toCancel = await toCancelRead
  const parts = await together({
    refundsToCancel: toCancel?.orders.filter((o) => needsYou(o.refunded_at)) || null, // the rest goes by itself, in minutes
    addressCases: addressCases.error ? null : ((addressCases.data || []) as { store: string; order_number: string; ts: string | null; closed_at: string | null }[]).filter((c) => c.ts || c.closed_at).map((c) => ({ store: c.store, order: c.order_number })),
    refunds: refunds.data || [],
    unloggedShopifyRefunds: unlogged,
    supplier,
    cogsToFix: supplier && fixing ? cogsToFix(supplier.products, fixing) : null,
    slackMissing: slack && !slack.error ? slack.missing : null,
    slackCheckError: slack?.error || null,
    addressSent: addressSent.error ? null : (addressSent.data || []).map((r) => String(r.auto_key).slice("slack:address:".length)),
    overchargePosted: overchargePosted.error ? null : ((overchargePosted.data || []) as { ts: string | null; data: { items?: { key: string }[] } | null }[])
      .filter((r) => r.ts).flatMap((r) => (r.data?.items || []).map((i) => i.key)).filter((k) => k.startsWith("over:")).map((k) => k.slice(5)),
    creditsSync: db.from("sync_status").select("ran_at,result").eq("key", "credits-sync").maybeSingle().then((r) => r.data as { ran_at: string; result: { errors?: string[]; shipgoods_over?: string[] } } | null, () => null),
    priceFlags: priceFlags.error ? null : priceFlags.data || [],
    supplyChain,
    disputes: disputes?.disputes || null,
    whopDisputes: disputes?.whop || null,
    inbox: inbox?.rows || null,
    qualityFlags: qualityFlags.data || [],
    gmcIssues: gmc?.issues ? unpackIssues<NonNullable<IssueInput["gmcIssues"]>[number]>(gmc.issues) : null,
    feedGap: gmc?.feed_gap || null,
    priceSuggestions: suggestions?.suggestions || null,
    priceLadders: ladders?.ladders || null,
    usadrop: usadrop?.missing ? usadrop : null,
    toQuote,
    slackAsks: await loadAsks().catch(() => null),
    overdueCases: await db.from("slack_cases").select("id,kind,supplier,store,order_number,title,opened_at,supplier_replied_at,data").is("closed_at", null).eq("overdue", true).eq("status", "waiting_supplier").limit(500)
      .then((r) => r.error ? null : ((r.data || []) as { id: number; kind: string; supplier: string; store: string | null; order_number: string | null; title: string; opened_at: string; supplier_replied_at: string | null; data: { posted_at?: string; base_at?: string; last_reply_at?: string; value?: string } | null }[])
        .map((c) => ({ id: c.id, kind: c.kind, supplier: c.supplier === "usadrop" ? "USAdrop" : "ShipGoods", store: c.store,
          ref: c.order_number ? `#${String(c.order_number).replace(/\D/g, "")}${c.store ? ` (${c.store === "LUMEGLASSES" ? "Lumé" : c.store})` : ""}` : `${c.title.replace(/\s+—.*$/, "").slice(0, 60)}${c.kind === "stock" && c.data?.value ? `, ${c.data.value}` : ""}`,
          asked: c.data?.base_at,
          // Days without a word = since their newest reply, as the overdue clock counts them (audit, 22 Dec 2026).
          // Out of stock: since the day we asked, not since the message a week earlier
          since: latest((c.kind !== "stock" && c.data?.posted_at) || c.data?.base_at || c.opened_at, c.supplier_replied_at, c.data?.last_reply_at) }))
        .filter((c) => !isLowerPrice(c)), () => null), // the same cases as "Overdue at supplier" on Supplier Chats (case-rules.ts)
    costWeekLoose: Promise.all((["usadrop", "shipgoods"] as const).map(async (s) => {
      const st = await loadCostWeek(s)
      return [st.current, st.previous].flatMap((x) => x?.loose || []).filter((l) => Number(l.ts) > Date.now() / 1000 - 7 * 86400).map((l) => ({ ...l, supplier: s === "usadrop" ? "USAdrop" : "ShipGoods" }))
    })).then((x) => x.flat(), () => null),
    costWeekQuiet: Promise.all((["usadrop", "shipgoods"] as const).map(async (s) => {
      const c = (await loadCostWeek(s)).current
      if (!c || c.answered || Date.now() - Number(c.ts) * 1000 < WEEK_TODO_HOURS * 3600e3) return []
      return [{ supplier: s === "usadrop" ? "USAdrop" : "ShipGoods", week: Number(c.week.split("-W")[1]), lines: Math.max(...c.items.map((x) => x.n)), posted: new Date(Number(c.ts) * 1000).toISOString(), link: `https://slack.com/archives/${c.channel}/p${c.ts.replace(".", "")}` }]
    })).then((x) => x.flat(), () => null),
    waitingOnUs: waitCases.error && waitIssues.error ? null : [
      // Out of stock: an answer that isn't clear (or Shopify that won't turn it on) waits for Keano's click on Supplier chats
      ...((stockToRead.data || []) as { id: number; supplier: string; store: string | null; title: string; updated_at: string; supplier_replied_at: string | null; data: { value?: string; last_reply_at?: string } | null }[])
        .map((c) => { const since = c.data?.last_reply_at || c.supplier_replied_at || c.updated_at; return { kind: "case" as const, id: c.id, reply: since, supplier: c.supplier === "usadrop" ? "USAdrop" : "ShipGoods", store: c.store, ref: `${c.title.slice(0, 40)}${c.data?.value ? `, ${c.data.value}` : ""}`, status: "waiting_keano", since } }),
      ...((waitCases.data || []) as { id: number; kind: string; supplier: string; store: string | null; order_number: string | null; title: string; status: string; data: { status_at?: string; customer_late?: string } | null; history: { at: string; text: string }[] | null; opened_at: string }[])
        .map((c) => ({ kind: "case" as const, id: c.id, supplier: c.supplier === "usadrop" ? "USAdrop" : "ShipGoods", store: c.store, ref: c.order_number ? `#${String(c.order_number).replace(/\D/g, "")}` : c.title, status: c.status, since: c.data?.status_at || [...(c.history || [])].reverse().find((h) => h.text.startsWith("status →"))?.at || c.opened_at, customer_late: !!c.data?.customer_late })),
      ...((waitIssues.data || []) as { id: number; store: string | null; product_name: string | null; order_number: string | null; status: string; updated_at: string }[])
        .map((x) => ({ kind: "issue" as const, id: x.id, supplier: "USAdrop", store: x.store, ref: x.order_number ? `#${String(x.order_number).replace(/\D/g, "")}` : (x.product_name || `issue ${x.id}`).slice(0, 40), status: x.status, since: x.updated_at })),
    ],
  })

  const auto = buildIssueTodos(parts)

  // A ticked group stays ticked while its items only go away; it opens again when an item the tick didn't cover
  // appears (lib/issue-todos.ts settleIssueTicks; audit, 20 Dec 2026)
  const settled = settleIssueTicks(auto, todos.data)
  // A store that couldn't be read and has no older lines: its products are missing (owner, 2 Jan 2027)
  const missing = [!supplier && "Supplier Costs", ...Object.entries(supplier?.usadrop_unread || {}).filter(([, at]) => !at).map(([s]) => `Supplier Costs (${storeLabel(s)})`), !supplyChain && "Supply Chain", !disputes && "Disputes", !inbox?.rows && "Inbox Queue", !gmc?.issues && "GMC Health", !suggestions?.suggestions && "Price Suggestions", !ladders?.ladders && "Price Ladder", (!usadrop?.missing || !!usadrop.errors?.length) && "USAdrop prices", !toQuote && "Ready for Quotation",
    ...(toCancel ? toCancel.unread.map((s) => `Refunded orders to cancel (${storeLabel(s)})`) : ["Refunded orders to cancel"]),
    ...notChecked({ disputes, inbox, stopped, reads: [
      { name: "Refunds", result: refunds }, { name: "Refunds", result: shopRefunds }, { name: "Refunds", result: logged },
      { name: "Price Deductions", result: priceFlags }, { name: "Quality Checks", result: qualityFlags },
    ] })].filter((m): m is string => !!m)
  // Kept for the next first open, without the ticks; never a half list, and never one from before the last change
  const finished = isFinished(missing, [role, slack, parts.creditsSync, parts.slackAsks, parts.overdueCases, parts.costWeekLoose, parts.costWeekQuiet,
    ...[overchargePosted, addressSent, waitCases, waitIssues, addressCases, stockToRead].map((r) => !r.error)])
  const keep = async () => {
    const { data, error } = await db.from("sync_status").select("ran_at").eq("key", CHANGED_KEY).maybeSingle()
    if (error || oldest < (Date.parse(data?.ran_at || "") || 0)) return
    await db.from("sync_status").upsert({ key: savedKey(role!), ran_at: new Date(oldest).toISOString(), ok: true, result: { auto, missing } }, { onConflict: "key" })
  }
  await Promise.all([noted, fixingSaved]).then(() => (finished ? keep() : null)).catch(() => null)
  return NextResponse.json({ auto: settled, missing })
}
