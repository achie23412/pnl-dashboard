// Turns what the dashboard pages flag (refunds, disputes, supplier costs, order issues, stock,
// inbox SLA, quality, price deductions) into to-dos for the Main Hub list. Each to-do opens the
// page where you fix it. Pure: the route fetches the data, this decides what needs doing.
// Keys contain a short hash of the item ids, so a to-do ticked off comes back when new items appear. Each item also
// carries its ids (short hashes) so a tick can save which ones it covered: an item that only loses ids stays ticked
// (settleIssueTicks below).
import type { AutoTodo } from "@/lib/todo-rules"
import type { RefundToCancel } from "@/lib/refund-cancel"

export type IssueInput = {
  refunds?: { id: number; store: string; order_number: string | null; amount: number; currency: string; amount_eur: number | null; approval_status: string; shopify_status: string; threat: boolean; refund_confirmed_by?: string | null; refund_confirmed_at?: string | null }[]
  refundsToCancel?: RefundToCancel[] | null // refunded in full, supplier not asked to cancel (refund-cancel.ts); null = not read
  unloggedShopifyRefunds?: { store: string; order_id: string; amount: number; date: string }[]
  supplier?: {
    products: { title: string; variant_title: string; store: string; cogs_pct: number | null; cogs_alert: string | null; price_alert: string | null; total_qty: number; avg_cost?: number; sale_price?: number; sale_currency?: string; sale_price_usd?: number; cogs_unit?: number | null; cogs_source?: string; price_now?: number; price_now_usd?: number; price_now_live?: boolean; product_ids?: string[] }[]
    invoices: { id: number | string; store: string; order_number: string; has_price_discrepancy: boolean; quote_status?: string; amount?: number; charged_quoted_lines?: number; quoted_total?: number | null }[]
  } | null
  cogsToFix?: AutoTodo[] | null // products above 32% COGS that nothing is fixing (cogs-open.ts)
  overchargePosted?: string[] | null // ShipGoods invoice ids on a "Supplier credits" message that is in Slack
  creditsSync?: { ran_at: string; result: { errors?: string[]; shipgoods_over?: string[] } } | null // last credits run (case-sources.ts)
  slackMissing?: string[] | null // supplier/team channels the bot isn't in (src/lib/slack-channels.ts)
  slackCheckError?: string | null // the channel check itself failed (e.g. missing scope)
  addressSent?: string[] | null // "<store>:<order>" already posted in #address-errors / #usadrop-address-errors (todos "slack:address:…") // invoice ids already posted in #supplier-payments (todos "slack:overcharge:<id>")
  addressCases?: { store: string; order: string }[] | null // every address case (slack_cases kind "address"), posted by the case job
  priceFlags?: { store: string; product_title: string }[] | null // price-deduction flags already logged; null = not read
  supplyChain?: {
    orders: { order_number: string; store: string; status: string; age_hours: number }[]
    products_at_risk: { name: string; variant: string; stock: number; risk: string; reasons: string[] }[]
  } | null
  whopDisputes?: { account: string; needs_answer: string[] }[] | null // chargebacks on Whop that wait for our answer (whop-risk.ts)
  disputes?: { key: string; store: string; id: string; status: string; order_name: string | null; amount: number | null; currency: string | null; evidence_due_by: string | null; evidence_sent?: boolean }[] | null
  inbox?: { store: string; display_id: string | number; subject: string | null; sla_breached: boolean; waiting_on_us: boolean; priority: string | null; status: string }[] | null
  qualityFlags?: { store: string; product_title: string; status: string }[]
  gmcIssues?: { store: string; offer_id: string; product_id?: string | null; account?: boolean; title: string | null; issue_code: string; description: string | null }[] | null
  priceSuggestions?: { store: string; product_name: string; priority: string; cooldown_until: string | null; product_ids?: string[]; current_price?: number; suggested_price?: number }[] | null
  priceLadders?: { store: string; product_name: string; status: string; can_advance: boolean; is_last?: boolean; product_id?: string }[] | null
  // Open supplier cases and USAdrop Issues that wait on us (owner, 17 Dec 2026, Slack findings 5 and 8)
  // Supplier cases past their deadline after the one reminder (slack-cases.ts tickDeadlines, owner 20 Dec 2026)
  overdueCases?: { id: number; kind: string; supplier: string; store: string | null; ref: string; since: string; asked?: string }[] | null
  // Answers in the weekly price list's thread without line numbers (cost-week.ts)
  costWeekLoose?: { supplier: string; ts: string; text: string; link: string }[] | null
  costWeekQuiet?: { supplier: string; week: number; lines: number; posted: string; link: string }[] | null
  // Questions in Slack that wait for our answer (slack-asks.ts): supplier 12 h, Angel in #cs-angel 24 h
  slackAsks?: { key: string; chat: string; at: string; link: string; from: string; text: string; forWho: string }[] | null
  waitingOnUs?: { kind: "case" | "issue"; id: number; reply?: string; supplier: string; store: string | null; ref: string; status: string; since: string; customer_late?: boolean }[] | null
  // Live products that are not in the store's Google feed, per store (/api/gmc-health feed_gap); missing_3d = live for more than 3 days
  feedGap?: { store: string; missing_3d: number | null; items: { id: string; title: string; days_live: number | null }[] }[] | null
  // "<store>|<product id>" of the live products on USAdrop's To quote list (Ready for Quotation); null = not known
  toQuote?: string[] | null
  usadrop?: {
    sheet: string | null; missing: { store: string; product_id?: string | null; handle: string; title: string; variant: string; qty: number }[]
    // Orders USAdrop said in Slack it cancelled (supplier-cancels.ts) that Shopify still shows as not cancelled
    orders?: { store: string; order: string; date: string; supplier_cancelled?: boolean; financial?: string | null; shopify_id?: string | null }[]
  } | null
}

const hash = (s: string) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}
// The ids behind each group key (a short hash per id), attached to the items at the end of buildIssueTodos, which is
// synchronous, so this map only ever holds the current build. "cogs-high" keys are left out: the Supplier Costs list
// ticks those one product at a time by their exact key, and the two must agree.
const idsByKey = new Map<string, string[]>()
const keyOf = (type: string, store: string, ids: (string | number)[]) => {
  const key = `issue:${type}:${store}:${hash(ids.map(String).sort().join("|"))}`
  if (type !== "cogs-high") idsByKey.set(key, Array.from(new Set(ids.map((i) => hash(String(i))))).sort())
  return key
}
const list = (xs: string[], n = 3) => xs.slice(0, n).join(", ") + (xs.length > n ? ` +${xs.length - n} more` : "")
const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`

function byStore<T extends { store: string }>(xs: T[]): Map<string, T[]> {
  const m = new Map<string, T[]>()
  for (const x of xs) m.set(x.store, [...(m.get(x.store) || []), x])
  return m
}

const OUR_STORES = new Set(["LUMEGLASSES", "Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]) // Blinky stopped 26 Nov 2026
const ours = <T extends { store: string }>(xs: T[]) => xs.filter((x) => OUR_STORES.has(x.store))
const norm = (t: string) => t.trim().toLowerCase().replace(/\s+/g, " ")

type SupplierProduct = NonNullable<IssueInput["supplier"]>["products"][number]

// Lumé glasses to restock: sold in the last 30 days (`sold` = the products of /api/supplier-data) and 5 or less at
// ShipGoods. The to-do and Fulfillment Risks go by this one rule, so they show the same number (owner, 2 Jan 2027: "go fix
// all": the page listed 665 "high risk" products of ShipGoods' whole catalogue, the to-do 32 models).
export function lumeToRestock<P extends { name: string; stock: number }>(atRisk: P[], sold: { store: string; title: string }[]): { rows: P[]; models: number } {
  const selling = new Set(sold.filter((p) => p.store === "LUMEGLASSES").map((p) => norm(p.title)))
  const rows = atRisk.filter((p) => p.stock <= 5 && selling.has(norm(p.name)))
  return { rows, models: new Set(rows.map((p) => p.name.trim())).size }
}

// Products (all their variants together) with COGS above 32% of the sale price, worst first, with the
// supplier price (USD) that would give 30% / 32% COGS at today's sale price.
export type CogsHighProduct = { key: string; store: string; title: string; pct: number; variants: SupplierProduct[]; cost: number | null; cost30: number | null; cost32: number | null }
export function cogsHighProducts(products: SupplierProduct[]): CogsHighProduct[] {
  const high = ours(products).filter((p) => p.cogs_pct != null && p.cogs_pct > 32)
  const byProduct = new Map<string, SupplierProduct[]>()
  for (const p of high) {
    const k = `${p.store}|${p.title.trim()}`
    byProduct.set(k, [...(byProduct.get(k) || []), p])
  }
  return Array.from(byProduct.values())
    .map((vs) => {
      vs.sort((a, b) => (b.cogs_pct || 0) - (a.cogs_pct || 0))
      const top = vs[0]
      const saleUsd = top.price_now_usd ?? top.sale_price_usd ?? (top.sale_currency && top.sale_currency !== "USD" ? null : top.sale_price) ?? null
      return {
        key: keyOf("cogs-high", top.store, vs.map((v) => `${v.title}|${v.variant_title}`)),
        store: top.store,
        title: top.title.trim(),
        pct: top.cogs_pct || 0,
        variants: vs,
        cost: top.cogs_unit ?? top.avg_cost ?? null,
        cost30: saleUsd ? Math.floor(saleUsd * 30) / 100 : null,
        cost32: saleUsd ? Math.floor(saleUsd * 32) / 100 : null,
      }
    })
    .sort((a, b) => b.pct - a.pct)
}

// The message to send the supplier: every open high-COGS product with its current and target unit price.
// Same product in two stores = one line, at the lowest target.
// links: product key -> store page URL (left out while it's still loading or unknown)
export function cogsSupplierMessage(items: CogsHighProduct[], links: Record<string, string> = {}): string {
  const byTitle = new Map<string, { title: string; variants: Set<string>; cost: number; target: number; link?: string }>()
  for (const it of items) {
    if (it.cost == null || it.cost30 == null) continue
    const cur = byTitle.get(it.title) || { title: it.title, variants: new Set<string>(), cost: it.cost, target: it.cost30 }
    cur.link = cur.link || links[it.key]
    for (const v of it.variants) if (v.variant_title) cur.variants.add(v.variant_title)
    cur.cost = Math.max(cur.cost, it.cost)
    cur.target = Math.min(cur.target, it.cost30)
    byTitle.set(it.title, cur)
  }
  const rows = Array.from(byTitle.values())
  if (!rows.length) return ""
  // Product name, link and prices only (no variant names)
  const lines = rows.map((r, i) => `${i + 1}. ${r.title}${r.link ? `\n   Link: ${r.link}` : ""}\n   Current price: $${r.cost.toFixed(2)} per unit. Target price: $${r.target.toFixed(2)} per unit.`)
  return [
    "Hi,",
    "",
    `We'd like to review the unit price of the ${rows.length === 1 ? "product" : `${rows.length} products`} below. At the current price our margin is too low to keep selling ${rows.length === 1 ? "it" : "them"}.`,
    "",
    ...lines,
    "",
    "Could you lower the price to the target price? If that isn't possible, please send us the best price you can do for each one, so we can keep them in our stores.",
    "",
    "Thank you, looking forward to your offer.",
  ].join("\n")
}

// One issue per product with COGS above 32%: Supplier Costs' whole list. The to-do list and the numbers only take the
// ones nothing is fixing (cogs-open.ts), with the same key, so a tick counts in both.
// Lumé left out of the list and the to-dos (owner, 17 Dec 2026: "all for lumeglasses can be filtered out"): its COGS
// has no fix here (no Product Actions price rule for Lumé). Its ShipGoods price-request cases (case-costs.ts) stay.
export const COGS_LIST_SKIP = new Set(["LUMEGLASSES"])
export function cogsHighTodos(products: SupplierProduct[]): AutoTodo[] {
  return cogsHighProducts(products).filter((p) => !COGS_LIST_SKIP.has(p.store))
    .map(({ key, variants: vs, cost30, cost32 }) => {
      const top = vs[0]
      const pct = top.cogs_pct || 0
      const sym = (c?: string) => (c === "GBP" ? "£" : c === "EUR" ? "€" : c === "AUD" ? "A$" : "$")
      const variants = vs.map((v) => {
        const cost = v.cogs_unit ?? v.avg_cost
        const price = v.price_now ?? v.sale_price
        return `${v.variant_title || "default"} ${v.cogs_pct}%${price != null && cost != null ? ` (${v.cogs_source === "usadrop" ? "USAdrop" : "cost"} $${cost.toFixed(2)}, ${v.price_now_live ? "live price" : "sold at"} ${sym(v.sale_currency)}${price.toFixed(2)})` : ""}`
      })
      return {
        key,
        title: `COGS ${pct}%: ${top.title.trim()}`,
        group: "# products above 32% COGS that nothing is fixing",
        why: `${vs.length === 1 ? "Variant" : `${vs.length} variants`}: ${list(variants, 4)}. Target is 28–32%.`,
        source: "Supplier Costs: COGS target 28–32%",
        priority: pct > 40 ? "high" : "normal",
        store: top.store,
        // Owner, 13 Dec 2026: no more COGS price requests to the supplier; a high COGS is fixed with our own price.
        // The to-do is only about products without a ladder or a price change (owner, 2 Jan 2027), so it says how to start one
        fix: "No Price Ladder and no price change in Product Actions is running for it. 1. Open Price Ladder and click New ladder. 2. Pick the product and type the price that gives 28-32% COGS. The next steps go by themselves after 7 days if orders held.",
        href: "/price-ladder",
        hrefLabel: "Price Ladder",
      } as AutoTodo
    })
}

export function buildIssueTodos(input: IssueInput): AutoTodo[] {
  const out: AutoTodo[] = []
  idsByKey.clear()

  // ---- Refunds (Customer Service → Refunds) ----
  const refunds = input.refunds || []
  // No approval step any more (the Owner does every refund himself): only threats that aren't refunded yet
  // (pending = the full amount is on its way in Shopify: refunding again would pay twice; audit, 22 Dec 2026)
  const waiting = refunds.filter((r) => r.approval_status === "flagged" && !["refunded", "pending"].includes(r.shopify_status) && !r.refund_confirmed_by)
  if (waiting.length) {
    out.push({
      key: keyOf("refund-threat", "all", waiting.map((r) => r.id)),
      title: `Refund ${plural(waiting.length, "threat case")} in full first`,
      why: list(waiting.map((r) => `${r.store} ${r.order_number || ""} ${r.currency} ${Number(r.amount).toFixed(2)}`.replace(/\s+/g, " "))),
      source: "Refunds: chargeback / lawyer threat",
      priority: "high",
      fix: "Refund these orders in full in Shopify now, before the customer opens a dispute.",
      href: "/refunds?open=1",
      hrefLabel: "Refunds",
    })
  }
  // Partly refunded = the rest still has to go out. An order Shopify doesn't have can't be checked there, so it gets its
  // own to-do (audit, 22 Dec 2026: both never showed up on the list)
  const stillOpen = ours(refunds).filter((r) => r.approval_status !== "rejected" && r.approval_status !== "flagged" && !r.refund_confirmed_by)
  const notRefunded = stillOpen.filter((r) => ["not_refunded", "partial"].includes(r.shopify_status))
  const byHand = stillOpen.filter((r) => r.shopify_status === "no_order")
  // "I refunded it" but Shopify still shows no refund (done or pending) after 3 days: not verified
  const unverified = ours(refunds).filter((r) => r.refund_confirmed_by && r.refund_confirmed_at && ["not_refunded", "partial", "checking"].includes(r.shopify_status) && Date.now() - Date.parse(r.refund_confirmed_at) > 3 * 86400000)
  for (const [store, xs] of Array.from(byStore(unverified))) {
    out.push({
      key: keyOf("refund-unverified", store, xs.map((r) => r.id)),
      title: `${plural(xs.length, "refund")} said refunded but not verified in Shopify`,
      why: `Confirmed with "I refunded it" over 3 days ago, but Shopify still shows no refund: ${list(xs.map((r) => r.order_number || "?"))}.`,
      source: "Refunds: verification",
      priority: "high",
      store,
      fix: "Check the order in Shopify / Whop. Refunded somewhere else? Leave it. Not refunded? Refund it now.",
      href: "/refunds?open=1",
      hrefLabel: "Refunds",
    })
  }
  for (const [store, xs] of Array.from(byStore(notRefunded))) {
    out.push({
      key: keyOf("refund-not-done", store, xs.map((r) => r.id)),
      title: `${plural(xs.length, "logged refund")} not (fully) refunded in Shopify`,
      why: `Logged in the CS log but Shopify shows no refund or only a part: ${list(xs.map((r) => `${r.order_number || "?"}${r.shopify_status === "partial" ? " (partly)" : ""}`))}.`,
      source: "Refunds: Shopify check",
      priority: "high",
      store,
      fix: "Refund these orders (or the rest) in Shopify, or fix the logged amount. Then press 'Check Shopify now' on Refunds.",
      href: "/refunds?open=1",
      hrefLabel: "Refunds",
    })
  }
  for (const [store, xs] of Array.from(byStore(byHand))) {
    out.push({
      key: keyOf("refund-no-order", store, xs.map((r) => r.id)),
      title: `Check ${plural(xs.length, "refund")} by hand: order not in Shopify`,
      why: `Shopify doesn't show ${xs.length === 1 ? "this order" : "these orders"}, so the dashboard can't see if the money went out: ${list(xs.map((r) => r.order_number || "?"))}.`,
      source: "Refunds: order not in Shopify",
      priority: "high",
      store,
      fix: "Refund it, then click '✓ I refunded it' on Refunds (filter Refunded? = Can't check).",
      href: xs.length === 1 && xs[0].order_number ? `/refunds?store=${encodeURIComponent(store)}&order=${encodeURIComponent(xs[0].order_number)}` : "/refunds",
      hrefLabel: "Refunds",
    })
  }
  for (const [store, xs] of Array.from(byStore(ours(input.unloggedShopifyRefunds || [])))) {
    out.push({
      key: keyOf("refund-unlogged", store, xs.map((r) => r.order_id)),
      title: `Log the reason for ${plural(xs.length, "Shopify refund")}`,
      why: `Refunded in Shopify, but nobody filled in the reason (or it's only a guess): orders ${list(xs.map((r) => r.order_id))}.`,
      source: "Refund Report: unlogged Shopify refunds",
      priority: "normal",
      store,
      fix: "On Refund Report, press 'Log it' next to each order and fill in what really went wrong.",
      href: "/refund-report",
      hrefLabel: "Refund Report",
    })
  }

  // ---- Disputes ----
  const OPEN = ["NEEDS_RESPONSE", "needs_response", "open"]
  const now = Date.now()
  for (const d of input.disputes || []) {
    if (!OPEN.includes(d.status) || d.evidence_sent) continue
    const daysLeft = d.evidence_due_by ? Math.ceil((Date.parse(d.evidence_due_by) - now) / 86400000) : null
    out.push({
      key: `issue:dispute:${d.key}`,
      title: `Answer dispute ${d.order_name || d.id}${daysLeft != null ? ` (${daysLeft <= 0 ? "due today" : `${daysLeft}d left`})` : ""}`,
      group: "Answer # disputes", // else the list added up the order numbers: "Answer disputes 2092#" (audit, 22 Dec 2026)
      why: `${d.store}: open bank dispute${d.amount != null ? ` of ${d.currency || ""} ${Number(d.amount).toFixed(2)}` : ""}${d.evidence_due_by ? `, evidence due ${d.evidence_due_by.slice(0, 10)}` : ""}.`,
      source: "Disputes / Chargebacks",
      priority: "high",
      store: d.store,
      fix: "On Disputes, choose fight / accept, add the evidence, submit it in Shopify and mark it submitted.",
      href: "/disputes",
      hrefLabel: "Disputes",
    })
  }

  // Chargebacks on Whop: Shopify doesn't know these (audit, 22 Dec 2026)
  for (const w of input.whopDisputes || []) {
    if (!w.needs_answer.length) continue
    out.push({
      key: keyOf("whop-dispute", w.account, w.needs_answer),
      title: `Answer ${plural(w.needs_answer.length, "Whop dispute")}`,
      why: `${w.account}: ${plural(w.needs_answer.length, "customer")} opened a dispute at Whop that waits for our answer. Whop raises the reserve on this.`,
      source: "Disputes / Chargebacks: Whop",
      priority: "high",
      store: w.account,
      fix: "Answer it in Whop, with proof, before the deadline.",
      href: "/disputes",
      hrefLabel: "Disputes",
    })
  }

  // ---- Slack: the bot must be in every supplier channel, or its posts there fail ----
  if (input.slackMissing?.length) {
    out.push({
      key: keyOf("slack-missing", "all", input.slackMissing),
      title: `Add the Slack bot to ${plural(input.slackMissing.length, "channel")}`,
      why: `The automatic posts (address errors, price requests, overcharges, quality checks) can't go to: ${input.slackMissing.map((c) => `#${c}`).join(", ")}.`,
      source: "Slack channel check",
      priority: "high",
      fix: "In Slack, open each channel → channel name → Integrations → Add apps → PnL Coach Report. The to-do disappears by itself once the bot is in all of them.",
      href: "/workflows",
      hrefLabel: "Workflows",
    })
  }

  // ---- Supplier costs and invoices ----
  if (input.supplier) {
    // Orders that cost more than quoted AS A WHOLE (over $0.50) go to ShipGoods' #supplier-payments by themselves, on
    // the weekly "Supplier credits" message (case-sources.ts syncCreditCases, every 2 hours; posted by the 15-min run).
    // Owner, 17 Dec 2026: "these should be sent automatic in slack WHY DOES IT EVEN SHOW ME". So it's only a to-do
    // when that broke: the credits run failed, or a run saw the order 30+ min ago and it's still not in Slack.
    const posted = new Set((input.overchargePosted || []).map(String))
    const cs = input.creditsSync
    const seen = new Set((cs && Date.now() - Date.parse(cs.ran_at) > 30 * 60000 ? cs.result.shipgoods_over || [] : []).map(String))
    const runErrors = (cs?.result.errors || []).filter((e) => /ShipGoods|credits shipgoods|credit check/i.test(e))
    const extra = (i: (typeof input.supplier.invoices)[number]) => (i.charged_quoted_lines ?? i.amount ?? 0) - (i.quoted_total ?? 0)
    const notPosted = ours(input.supplier.invoices).filter((i) =>
      i.has_price_discrepancy && extra(i) > 0.5 && !posted.has(String(i.id)) && (seen.has(String(i.id)) || runErrors.length > 0))
    if (input.overchargePosted && input.creditsSync !== undefined) for (const [store, xs] of Array.from(byStore(notPosted))) {
      out.push({
        key: keyOf("over-quote", store, xs.map((i) => i.id)),
        title: `Overcharge on ${plural(xs.length, "order")} didn't reach Slack`,
        why: `Orders ${list(xs.map((i) => i.order_number))} cost more than the quote (over $0.50) and should be on ShipGoods' weekly "Supplier credits" message in #supplier-payments, but they aren't.${runErrors.length ? ` The last run said: ${runErrors.join("; ").slice(0, 300)}` : ""}`,
        source: "Supplier credits (Slack #supplier-payments)",
        priority: "high",
        store,
        fix: "Check that the PnL Coach Report app is in #supplier-payments. It goes out by itself on the next run once that's fixed.",
        href: "/supplier-chats",
        hrefLabel: "Supplier Chats",
      })
    }
    // Charged less than the quote: no to-do. We paid less, nothing to ask (owner, 2 Jan 2027: "go fix all")
    // Price deductions: 20+ units in 30 days and nothing asked yet
    const asked = new Set((input.priceFlags || []).map((f) => `${f.store}|${f.product_title.trim().toLowerCase()}`))
    // COGS above 32% that nothing is fixing: the same list as the menu's number and Supplier Costs (cogs-open.ts)
    out.push(...(input.cogsToFix || []))
    const qty = new Map<string, { store: string; title: string; qty: number }>()
    for (const p of ours(input.supplier.products)) {
      const k = `${p.store}|${p.title.trim().toLowerCase()}`
      const cur = qty.get(k) || { store: p.store, title: p.title, qty: 0 }
      cur.qty += p.total_qty
      qty.set(k, cur)
    }
    // Flags not read: everything would look like "nothing asked yet" (audit, 22 Dec 2026)
    const toAsk = input.priceFlags === null ? [] : Array.from(qty.entries()).filter(([k, v]) => v.qty >= 20 && !asked.has(k)).map(([, v]) => v)
    for (const [store, xs] of Array.from(byStore(toAsk))) {
      out.push({
        key: keyOf("price-deduction", store, xs.map((p) => p.title)),
        title: `Ask a volume discount on ${plural(xs.length, "product")}`,
        why: list(xs.map((p) => `${p.title} (${p.qty} units / 30d)`)),
        source: "Price Deductions: 20 / 60 unit tiers",
        priority: "normal",
        store,
        fix: "On Price Deductions, send the supplier the discount request and mark it 'asked'.",
        href: "/price-deductions",
        hrefLabel: "Price Deductions",
      })
    }
  }

  // ---- Supply chain (ShipGoods) ----
  if (input.supplyChain) {
    // Address errors become cases by themselves (case-sources.ts syncAddressCases): one post per order in
    // #address-errors or #usadrop-address-errors (by order number), then the day cycle, and a case waiting on the
    // customer for 2+ days is its own to-do ("stuck 2+ days waiting for the customer"). Owner, 18 Dec 2026 ("should
    // also be automatic sent in right slack channel"): this to-do only read the old bot's marker, so orders already in
    // Slack as a case showed as "not posted". Now an order with an address case (open or closed) is left out; only an
    // address error the case job hasn't posted yet is a to-do. Order numbers match on the last 4 digits (S&A #51086 =
    // ShipGoods 1086).
    const last4 = (store: string, n: string) => `${store}:${Number(String(n).replace(/\D/g, "")) % 10000}`
    const posted = new Set([
      ...(input.addressSent || []).map((k) => { const at = String(k).lastIndexOf(":"); return last4(String(k).slice(0, at), String(k).slice(at + 1)) }),
      ...(input.addressCases || []).map((c) => last4(c.store, c.order)),
    ])
    const addr = ours(input.supplyChain.orders).filter((o) => o.status === "address_error" && !posted.has(last4(o.store, o.order_number)))
    for (const [store, xs] of Array.from(byStore(addr))) {
      out.push({
        key: keyOf("address-error", store, xs.map((o) => o.order_number)),
        title: `Address error on ${plural(xs.length, "order")} not in Slack yet`,
        why: `Can't ship until the address is fixed: ${list(xs.map((o) => o.order_number))}.`,
        source: "Order Issues: address errors · Slack #address-errors / #usadrop-address-errors",
        priority: "high",
        store,
        fix: "Nothing to do by hand: the case job posts it in the right channel by itself on its next run (#address-errors for ShipGoods orders, #usadrop-address-errors from the USAdrop switch order on), and customer service emails the customer from there. Still here after a few hours? The bot can't post in that channel: add the PnL Coach Report app to it.",
        href: "/order-issues",
        hrefLabel: "Order Issues",
      })
    }
    const stuck = ours(input.supplyChain.orders).filter((o) => o.status === "waiting_process" && o.age_hours > 48)
    for (const [store, xs] of Array.from(byStore(stuck))) {
      out.push({
        key: keyOf("stuck", store, xs.map((o) => o.order_number)),
        title: `${plural(xs.length, "order")} stuck for 48h+ at ShipGoods`,
        why: list(xs.sort((a, b) => b.age_hours - a.age_hours).map((o) => `${o.order_number} (${Math.round(o.age_hours)}h)`)),
        source: "Order Issues: waiting over 48 hours",
        priority: xs.some((o) => o.age_hours > 72) ? "high" : "normal",
        store,
        fix: "On Order Issues, check why they're not processed and open a supplier case if needed.",
        href: "/order-issues",
        hrefLabel: "Order Issues",
      })
    }
    // Stock = ShipGoods' own warehouse count per variant (their product list). Only Lumé keeps stock there; the
    // Google stores are dropshipped (made per order, now by USAdrop), so their ShipGoods count means nothing
    // (owner, 11 Dec 2026: "almost out of stock, how did you get that"). Only Lumé products that sold in 30 days.
    const { rows: oos, models } = lumeToRestock(input.supplyChain.products_at_risk, input.supplier?.products || [])
    if (oos.length) {
      const byProduct = new Map<string, string[]>()
      const clean = (v: string | null | undefined) => (v || "default").replace(/\s*-\s*LOW STOCK/i, "").trim()
      for (const p of oos) byProduct.set(p.name.trim(), [...(byProduct.get(p.name.trim()) || []), p.stock < 0 ? `${clean(p.variant)} ${-p.stock} short` : `${clean(p.variant)} ${p.stock} left`])
      const short = oos.filter((p) => p.stock < 0).length
      out.push({
        key: keyOf("stock", "LUMEGLASSES", oos.map((p) => `${p.name}|${p.variant}`)),
        title: `Lumé: restock ${plural(models, "glasses model")} at ShipGoods`,
        why: `ShipGoods warehouse count${short ? ` (below 0 = more orders than units in the warehouse, so those orders wait)` : ""}: ${list(Array.from(byProduct.entries()).map(([n, v]) => `${n}: ${v.join(", ")}`), 5)}.`,
        source: "Fulfillment Risks: ShipGoods warehouse stock (Lumé only)",
        priority: short ? "high" : "normal",
        store: "LUMEGLASSES",
        fix: "Order a new batch from ShipGoods for these variants (biggest shortage first). If a variant can't be restocked soon, set it to out of stock in Shopify so no new orders come in.",
        href: "/fulfillment-risks",
        hrefLabel: "Fulfillment Risks",
      })
    }
  }

  // ---- Inbox (CommsLayer) ----
  const late = (input.inbox || []).filter((r) => r.sla_breached && r.status !== "resolved")
  if (late.length) {
    out.push({
      key: keyOf("sla", "all", late.map((r) => r.display_id)),
      title: `${plural(late.length, "customer")} waiting longer than 2 hours`,
      why: list(late.map((r) => `${r.store} #${r.display_id}${r.subject ? ` ${r.subject}` : ""}`)),
      source: "Inbox Queue: 2-hour reply SLA",
      priority: "high",
      fix: "Open Inbox Queue and answer the oldest ones first.",
      href: "/inbox-queue",
      hrefLabel: "Inbox Queue",
    })
  }
  const p1 = (input.inbox || []).filter((r) => r.priority === "P1" && r.status !== "resolved" && !r.sla_breached)
  if (p1.length) {
    out.push({
      key: keyOf("p1", "all", p1.map((r) => r.display_id)),
      title: `${plural(p1.length, "P1 ticket")} open`,
      why: list(p1.map((r) => `${r.store} #${r.display_id}`)),
      source: "Inbox Queue: P1",
      priority: "high",
      fix: "Open Inbox Queue and handle the P1 tickets.",
      href: "/inbox-queue",
      hrefLabel: "Inbox Queue",
    })
  }

  // ---- Quality checks still open ----
  const qOpen = (input.qualityFlags || []).filter((f) => ["open", "test_unit", "supplier"].includes(f.status))
  for (const [store, xs] of Array.from(byStore(qOpen))) {
    out.push({
      key: keyOf("quality", store, xs.map((f) => `${f.product_title}|${f.status}`)),
      title: `${plural(xs.length, "quality check")} still open`,
      why: list(xs.map((f) => `${f.product_title} (${f.status.replace("_", " ")})`)),
      source: "Quality Checks: 10% at 20+ units",
      priority: "normal",
      store,
      fix: "On Quality Checks, order a test unit or send it to the supplier, then mark it resolved or drafted.",
      href: "/quality-checks",
      hrefLabel: "Quality Checks",
    })
  }

  // ---- Google Merchant Center: products Google turned down ----
  for (const [store, xs] of Array.from(byStore(input.gmcIssues || []))) {
    // One product = one Shopify product, as GMC Health counts them (owner, 2 Jan 2027: "Fix 123 products" were the
    // colours and sizes of 11). Google's title is "Name, Colour / Size": only the name is shown
    const names = new Map<string, string>()
    for (const i of xs) {
      const id = i.product_id || i.offer_id
      if (!names.has(id)) names.set(id, (i.title || "").replace(/ \/ [^/]*$/, "|").replace(/(,[^,]*)?\|$/, "").trim() || i.offer_id)
    }
    const products = Array.from(names.values())
    // Every product turned down for the same account-level reason (e.g. Helen Downey, 11 Dec 2026: all 9,340 for
    // "misrepresentation") = Google suspended the account. Fixing products one by one does nothing then.
    const codes = new Map<string, number>()
    for (const i of xs) codes.set(i.issue_code, (codes.get(i.issue_code) || 0) + 1)
    const [topCode, topN] = Array.from(codes.entries()).sort((a, b) => b[1] - a[1])[0] || ["", 0]
    const ACCOUNT = /misrepresentation|suspend|policy_violation|account/i
    // 50 real products, or GMC Health's own mark for it: 20+ products and half of the store's feed. It was 50 colours and
    // sizes, so 7 products with one policy problem already read as "account suspended"
    const wide = products.length >= 50 || xs.some((i) => i.issue_code === topCode && i.account)
    if (ACCOUNT.test(topCode) && topN >= 0.9 * xs.length && wide) {
      out.push({
        key: keyOf("gmc-account", store, [topCode]),
        title: `${store}: Google suspended the Merchant Center account (${topCode.replace(/_/g, " ")})`,
        why: `All ${products.length.toLocaleString("en-GB")} products are off Google Shopping for one account-wide reason, not product problems. Nothing sells on Google until the review is approved.`,
        source: "GMC Health: account-level issue",
        priority: "high",
        store,
        fix: topCode === "misrepresentation"
          ? "1. Check the store as a shopper: real business name, email, phone and address on Contact and in the footer; refund, return, shipping and terms pages that match the published policy (30 days, no exchanges). 2. Remove anything Google sees as misleading: made-up reviews or ratings, \"was\" prices that were never charged, fake countdowns or stock badges. 3. In Merchant Center (Products → Needs attention / account issues) fill in the business info and request a review. Don't change products one by one."
          : "Open Merchant Center → account issues, fix what it lists for the whole store, then request a review. Don't change products one by one.",
        href: "/gmc-health",
        hrefLabel: "GMC Health",
      })
      continue
    }
    out.push({
      key: keyOf("gmc", store, xs.map((i) => `${i.offer_id}|${i.issue_code}`)),
      title: `Fix ${plural(products.length, "product")} Google turned down`,
      why: `Not shown on Google Shopping: ${list(products)}.`,
      source: "GMC Health: disapproved products",
      priority: "high",
      store,
      fix: "1. Open GMC Health. 2. Click the product. 3. Do the fix it shows.",
      href: "/gmc-health",
      hrefLabel: "GMC Health",
    })
  }

  // ---- Live in the store, but not in its Google feed (owner, 2 Jan 2027: "go fix all") ----
  // Google needs up to 3 days for a new product. A store that isn't in the list, or null = not known: no to-do, never "all in Google"
  for (const g of input.feedGap || []) {
    const n = g.missing_3d || 0
    if (!n) continue
    const longest = [...g.items].sort((a, b) => (b.days_live ?? -1) - (a.days_live ?? -1)).slice(0, n)
    out.push({
      key: keyOf("feed-gap", g.store, longest.map((i) => i.id)),
      title: `${n} live ${n === 1 ? "product is" : "products are"} not in Google`,
      why: `Live for more than 3 days and not in the store's Google feed: ${list(longest.map((i) => i.title), 5)}.`,
      source: "GMC Health: the store's Google feed",
      priority: "high",
      store: g.store,
      fix: "Open Product Launch to see which products they are.",
      href: "/product-launch",
      hrefLabel: "Product Launch",
    })
  }

  // ---- Price suggestions waiting for a decision ----
  const sugg = (input.priceSuggestions || []).filter((x) => x.priority === "high" && !x.cooldown_until)
  for (const [store, xs] of Array.from(byStore(sugg))) {
    out.push({
      key: keyOf("price-suggest", store, xs.map((x) => x.product_name)),
      title: `Check ${plural(xs.length, "price change")}`,
      why: `The system suggests a new price for ${list(xs.map((x) => x.product_name))}.`,
      source: "Price Suggestions",
      priority: "normal",
      store,
      fix: "1. Open Price Suggestions. 2. Read why. 3. Apply or skip each one.",
      href: "/product-actions?tab=prices",
      hrefLabel: "Price Suggestions",
    })
  }

  // ---- Price ladders ready for the next step ----
  const ready = (input.priceLadders || []).filter((l) => l.status === "active" && l.can_advance && !l.is_last)
  for (const [store, xs] of Array.from(byStore(ready))) {
    out.push({
      key: keyOf("ladder", store, xs.map((l) => l.product_name)),
      title: `Raise the price one step on ${plural(xs.length, "product")}`,
      why: `Ready for the next price step: ${list(xs.map((l) => l.product_name))}.`,
      source: "Price Ladder",
      priority: "normal",
      store,
      fix: "1. Open Price Ladder. 2. Press Next step on each ready product.",
      href: "/price-ladder",
      hrefLabel: "Price Ladder",
    })
  }

  // ---- USAdrop cancelled the order, Shopify still shows it paid (owner, 17 Dec 2026: #1169) ----
  // The supplier case is closed (nothing ships), so only the customer's money is left: refund or cancel it in Shopify.
  const supplierCancelled = (input.usadrop?.orders || []).filter((o) => o.supplier_cancelled && o.financial !== "REFUNDED" && o.financial !== "VOIDED")
  for (const [store, xs] of Array.from(byStore(supplierCancelled))) {
    out.push({
      key: keyOf("supplier-cancelled", store, xs.map((o) => o.order)),
      title: `Refund ${plural(xs.length, "order")} USAdrop cancelled`,
      why: `USAdrop cancelled ${list(xs.map((o) => `${o.order} (${o.date})`))} and won't ship it, but Shopify still shows it as ${list(Array.from(new Set(xs.map((o) => (o.financial || "paid").toLowerCase().replace(/_/g, " ")))))}.`,
      source: "USAdrop message in Slack (#usadrop-open-orders)",
      priority: "high",
      store,
      fix: "Cancel the order in Shopify with a full refund (Orders → the order → More actions → Cancel order), or if one item should still ship, tell USAdrop in Slack and refund only the cancelled item. The to-do clears itself once Shopify shows it refunded or cancelled.",
      href: "/refunds?open=1",
      hrefLabel: "Refunds",
    })
  }

  // ---- Refunded in full, but the supplier wasn't told (owner, 23 Dec 2026): also when it already shipped ----
  // One item per order, each with its own button; the button is on the To-do page, so that's where Home sends you
  for (const r of ours(input.refundsToCancel || [])) {
    const parcel = r.tracking.length ? ` (${r.tracking.join(", ")})` : ""
    out.push({
      key: keyOf("refund-cancel", r.store, [r.order_id]),
      title: `Cancel ${r.order} at ${r.supplier}: refunded, ${!r.on_the_way ? "not shipped yet" : r.to_ship ? "partly shipped" : "already shipped"}`,
      why: `The customer got ${r.amount.toFixed(2)} ${r.currency} back${r.refunded_at ? ` on ${new Date(r.refunded_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })}` : ""}${r.pending ? " (still processing)" : ""}. ${r.on_the_way ? `A parcel is on its way and not delivered${parcel}.` : "Nothing was shipped yet."} ${r.supplier} wasn't asked to cancel it: ${r.old ? "only refunds of the last 3 days go by themselves" : "it should have gone by itself and didn't"}.`,
      source: "Shopify refunds: full refund, supplier not told",
      priority: "high",
      store: r.store,
      fix: r.on_the_way ? `Send it: ${r.supplier} has to cancel the order, stop the parcel and refund the COG.` : `Send it: ${r.supplier} has to cancel the order, and refund the COG if we already paid it.`,
      href: "/todos",
      hrefLabel: "To-do",
      group: "Cancel # refunded orders at the supplier",
      cancel: { store: r.store, order_id: r.order_id, order: r.order },
    })
  }

  // ---- USAdrop: products sold without a quote (counted at $0) ----
  // One line per product, not per size. A live one is on USAdrop's own To quote list already, so there is nothing to type;
  // typing is only for what USAdrop won't quote there: not on sale any more, or USAdrop said no (owner, 2 Jan 2027: "go fix all")
  for (const [store, sizes] of Array.from(byStore(input.usadrop?.missing || []))) {
    const products = new Map(sizes.map((m) => [m.product_id || m.handle || m.title, m.title]))
    const waits = new Set((input.toQuote || []).filter((k) => k.startsWith(`${store}|`)).map((k) => k.slice(store.length + 1)))
    const ids = Array.from(products.keys())
    const waiting = ids.filter((id) => waits.has(id)), type = ids.filter((id) => !waits.has(id))
    const names = (xs: string[]) => list(xs.map((id) => products.get(id)!))
    if (waiting.length) out.push({
      key: keyOf("usadrop-wait", store, waiting),
      title: `Waiting for USAdrop's price for ${plural(waiting.length, "product")}`,
      why: `Sold without a USAdrop price, so the P&L counts their cost as $0 until it is in: ${names(waiting)}.`,
      source: "USAdrop quotes (Ready for Quotation)",
      priority: "normal",
      store,
      fix: "Nothing to type: they are on USAdrop's list in Ready for Quotation. The price comes in by itself when USAdrop quotes the product or bills the order.",
      href: "/quotations",
      hrefLabel: "Ready for Quotation",
    })
    if (type.length) out.push({
      key: keyOf("usadrop-quote", store, type),
      title: `Add the USAdrop price for ${plural(type.length, "product")}`,
      why: `Sold without a USAdrop price, so the P&L counts their cost as $0${input.toQuote ? ". Not on sale now, or USAdrop said no, so it isn't on USAdrop's list" : ""}: ${names(type)}.`,
      source: "USAdrop quotes (USAdrop dashboard)",
      priority: "normal",
      store,
      fix: "1. Open the USAdrop dashboard: My Orders → Quoted, and find the product's quote (product + shipping). 2. In Product Actions → Numbers, enter it as the product's USAdrop price. The P&L uses it from the next refresh.",
      href: "/product-actions?tab=numbers",
      hrefLabel: "Product Actions → Numbers",
    })
  }

  // ---- Waiting for the customer for 2 days (Slack findings 5): Angel follows up, or offers what the policy says ----
  const w = input.waitingOnUs || []
  const custLate = w.filter((x) => x.kind === "case" && x.customer_late)
  // One line per order: an order can have two cases (e.g. address + not shipped)
  const lateOrders = Array.from(new Set(custLate.map((x) => `${x.ref}${x.store ? ` (${x.store})` : ""}`)))
  if (custLate.length) {
    out.push({
      key: keyOf("customer-late", "all", custLate.map((x) => x.id)),
      title: `${plural(lateOrders.length, "order")} stuck 2+ days waiting for the customer or customer service`,
      why: list(lateOrders, 6),
      source: "Supplier cases: waiting for the customer",
      priority: "high",
      fix: "Follow up with the customer once more today (out of stock: offer the similar item again). No answer after that = offer the refund the policy gives. Nothing ships before the customer says yes, and nothing is refunded by itself.",
      href: "/supplier-chats",
      hrefLabel: "Supplier chats",
    })
  }
  // ---- The supplier waits for OUR answer for 12+ hours (Slack findings 8: USAdrop asks in three places) ----
  const h12 = Date.now() - 12 * 3_600_000
  for (const sup of ["USAdrop", "ShipGoods"]) {
    const xs = w.filter((x) => x.supplier === sup && !x.customer_late && (x.kind === "issue" ? x.status === "waiting_owner" : x.status === "waiting_keano") && Date.parse(x.since) < h12)
    if (!xs.length) continue
    const issues = xs.filter((x) => x.kind === "issue")
    out.push({
      key: keyOf("supplier-waits", sup, xs.map((x) => `${x.kind}${x.id}${x.reply || ""}`)),
      title: `${sup} has waited 12+ hours for our answer on ${plural(xs.length, "item")}`,
      why: list(xs.map((x) => `${x.ref}${x.store ? ` (${x.store})` : ""}`), 6),
      source: issues.length ? "USAdrop Issues + Supplier chats" : "Supplier chats",
      priority: "high",
      fix: `Answer each one today: ${issues.length ? `${plural(issues.length, "question")} on USAdrop Issues (Waiting on Keano)` : ""}${issues.length && issues.length < xs.length ? ", and " : ""}${issues.length < xs.length ? `${plural(xs.length - issues.length, "case")} in Supplier chats (waiting for Keano)` : ""}. One clear answer per item, in its own thread.`,
      href: issues.length ? "/supplier-issues" : "/supplier-chats",
      hrefLabel: issues.length ? "USAdrop Issues" : "Supplier chats",
    })
  }

  // ---- The supplier didn't answer after the one reminder (owner, 20 Dec 2026): one line per case for Keano ----
  const WHAT: Record<string, string> = {
    not_shipped: "not-shipped order", order_quote: "order quote", stuck: "stuck parcel", address: "address problem", change: "order change",
    qc: "best seller check", bad_item: "bad item", sizing: "sizing question", quote: "quote request", credits: "credit", question: "question",
    stock: "stock question",
  }
  const ORDER_ASK = new Set(["not_shipped", "order_quote", "stuck", "address", "change", "bad_item", "credits"])
  for (const c of input.overdueCases || []) {
    if (!WHAT[c.kind]) continue // lower prices come back on the weekly list instead
    const days = Math.max(1, Math.floor((Date.now() - Date.parse(c.since)) / 86_400_000))
    out.push({
      // Out of stock is asked again every week: each question is its own to-do
      key: `issue:overdue-${c.supplier.toLowerCase()}:${hash(`case${c.id}${c.kind === "stock" ? c.asked || "" : ""}`)}`,
      title: `${c.supplier} hasn't answered the ${WHAT[c.kind]} for ${c.ref} in ${plural(days, "day")}`,
      why: `Past its deadline after the one reminder in Slack. The bot doesn't remind again.`,
      source: "Supplier chats: overdue",
      priority: "high",
      // A person gets an answer faster than the dashboard (USAdrop 13 hours against 43): the message is ready on Slack Overview
      fix: `${ORDER_ASK.has(c.kind) ? `Write ${c.supplier} yourself: Slack Overview has one message with everything urgent, ready to copy` : `Chase ${c.supplier} yourself (a message or a call)`}, or decide without them. Ticked off here = done for this case.`,
      href: ORDER_ASK.has(c.kind) ? "/slack-overview" : "/supplier-chats",
      hrefLabel: ORDER_ASK.has(c.kind) ? "Copy the message" : "Supplier chats",
      group: `# ${c.supplier} cases with no answer`,
    })
  }
  // ---- The weekly price list got no answer in 3 days (cost-week.ts) ----
  for (const q of input.costWeekQuiet || []) {
    const days = Math.max(1, Math.floor((Date.now() - Date.parse(q.posted)) / 86_400_000))
    out.push({
      key: `issue:cost-week-quiet:${hash(`${q.supplier}${q.week}`)}`,
      title: `${q.supplier} hasn't answered the price list of week ${q.week} in ${plural(days, "day")}`,
      why: `${plural(q.lines, "product")} on the list. The bot doesn't remind.`,
      source: "Slack: weekly price list",
      priority: "high",
      fix: `Chase ${q.supplier} yourself (a message or a call). The open lines come back on next Monday's list by themselves.`,
      href: q.link,
      hrefLabel: "Open in Slack",
    })
  }
  // ---- An answer in the weekly price list's thread without line numbers: it can't go to a product by itself ----
  for (const l of input.costWeekLoose || []) {
    out.push({
      key: `issue:cost-week-loose:${hash(l.ts)}`,
      title: `${l.supplier} answered the weekly price list without line numbers: "${l.text.length > 60 ? `${l.text.slice(0, 58).trimEnd()}…` : l.text}"`,
      why: "Each answer needs its line number (1., 2., …) to reach the right product.",
      source: "Slack: weekly price list",
      priority: "normal",
      fix: "Read it in Slack and ask them to answer per line number, or put the price on the product on Supplier chats yourself.",
      href: l.link,
      hrefLabel: "Open in Slack",
    })
  }

  // ---- A question in Slack nobody of us answered (owner, 20 Dec 2026): one line per question, gone by itself once one of
  // us replies in that thread or puts ✅ on it. Order chats: Angel; prices, payments, discussions and Angel's own: Keano ----
  for (const q of input.slackAsks || []) {
    const days = Math.floor((Date.now() - Date.parse(q.at)) / 86_400_000)
    const ago = days >= 1 ? `${plural(days, "day")} ago` : "today"
    out.push({
      key: `issue:slack-ask-${q.forWho.toLowerCase()}:${hash(q.key)}`,
      title: `${q.from}: "${q.text.length > 70 ? `${q.text.slice(0, 68).trimEnd()}…` : q.text}"`, // the chat shows beside it
      why: `Asked ${ago}, no reply from us yet. For ${q.forWho}.`,
      source: `Slack #${q.chat}`,
      priority: days >= 2 ? "high" : "normal",
      fix: `${q.forWho === "Angel" ? "Angel answers" : "Answer"} in that thread, or put ✅ on the message when it's handled. It leaves this list by itself.`,
      href: q.link,
      hrefLabel: "Open in Slack",
      group: `# Slack questions for ${q.forWho}`,
    })
  }

  const rank = { high: 0, normal: 1 }
  return out.sort((a, b) => rank[a.priority] - rank[b.priority]).map((t) => (idsByKey.has(t.key) ? { ...t, ids: idsByKey.get(t.key) } : t))
}

// The ids a tick covered, as PATCH /api/todos saves them in the done row's note (short hashes, space-separated)
export const ISSUE_IDS_NOTE = /^[0-9a-z]+( [0-9a-z]+)*$/
export const issueIdsNote = (ids: unknown): string | null =>
  Array.isArray(ids) && ids.length ? ids.map(String).filter((x) => /^[0-9a-z]+$/.test(x)).slice(0, 5000).join(" ") || null : null

// Which issue to-dos are ticked (audit, 20 Dec 2026). A group's key is a hash of its item ids, so it changed when an item
// left: 3 refunds waiting, the group ticked, the hourly check resolves one, and the group came back open with 2 items
// already handled (the sidebar count went up after work was done). Now:
// - a done row with the item's exact key = done
// - else a done row of the same kind and store ("issue:<type>:<store>:") whose saved ids cover every current id keeps it
//   done, under that row's key (so unticking it unticks that row)
// - an id the tick didn't cover = open, with the new key (as before)
export function settleIssueTicks<T extends AutoTodo>(items: T[], doneRows: { auto_key: string; note?: string | null }[]): (T & { done: boolean })[] {
  const prefixOf = (k: string) => k.slice(0, k.lastIndexOf(":") + 1)
  const exact = new Set(doneRows.map((r) => r.auto_key))
  const taken = new Set(items.map((t) => t.key))
  const covers = new Map<string, { key: string; ids: Set<string> }[]>()
  for (const r of doneRows) {
    if (!r.note || !ISSUE_IDS_NOTE.test(r.note)) continue
    const p = prefixOf(r.auto_key)
    covers.set(p, [...(covers.get(p) || []), { key: r.auto_key, ids: new Set(r.note.split(" ")) }])
  }
  return items.map((t) => {
    if (exact.has(t.key)) return { ...t, done: true }
    const ids = t.ids || []
    const row = ids.length ? (covers.get(prefixOf(t.key)) || []).find((c) => !taken.has(c.key) && ids.every((id) => c.ids.has(id))) : undefined
    if (!row) return { ...t, done: false }
    taken.add(row.key) // one row is one item
    return { ...t, key: row.key, done: true }
  })
}
