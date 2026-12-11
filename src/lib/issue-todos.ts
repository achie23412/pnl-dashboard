// Turns what the dashboard pages flag (refunds, disputes, supplier costs, order issues, stock,
// inbox SLA, quality, price deductions) into to-dos for the Main Hub list. Each to-do opens the
// page where you fix it. Pure: the route fetches the data, this decides what needs doing.
// Keys contain a short hash of the item ids, so a to-do ticked off comes back when new items appear.
import type { AutoTodo } from "@/lib/todo-rules"

export type IssueInput = {
  refunds?: { id: number; store: string; order_number: string | null; amount: number; currency: string; amount_eur: number | null; approval_status: string; shopify_status: string; threat: boolean; refund_confirmed_by?: string | null; refund_confirmed_at?: string | null }[]
  unloggedShopifyRefunds?: { store: string; order_id: string; amount: number; date: string }[]
  supplier?: {
    products: { title: string; variant_title: string; store: string; cogs_pct: number | null; cogs_alert: string | null; price_alert: string | null; total_qty: number; avg_cost?: number; sale_price?: number; sale_currency?: string; sale_price_usd?: number }[]
    invoices: { id: number | string; store: string; order_number: string; has_price_discrepancy: boolean; quote_status?: string; amount?: number; charged_quoted_lines?: number; quoted_total?: number | null }[]
  } | null
  overchargePosted?: string[] | null // invoice ids already posted in #supplier-payments (todos "slack:overcharge:<id>")
  priceFlags?: { store: string; product_title: string }[] // price-deduction flags already logged
  supplyChain?: {
    orders: { order_number: string; store: string; status: string; age_hours: number }[]
    products_at_risk: { name: string; variant: string; stock: number; risk: string; reasons: string[] }[]
  } | null
  disputes?: { key: string; store: string; id: string; status: string; order_name: string | null; amount: number | null; currency: string | null; evidence_due_by: string | null; submitted_at: string | null }[] | null
  inbox?: { store: string; display_id: string | number; subject: string | null; sla_breached: boolean; waiting_on_us: boolean; priority: string | null; status: string }[] | null
  qualityFlags?: { store: string; product_title: string; status: string }[]
  gmcIssues?: { store: string; offer_id: string; title: string | null; issue_code: string; description: string | null }[] | null
  priceSuggestions?: { store: string; product_name: string; priority: string; cooldown_until: string | null }[] | null
  priceLadders?: { store: string; product_name: string; status: string; can_advance: boolean; is_last?: boolean }[] | null
  usadrop?: { sheet: string | null; missing: { store: string; handle: string; title: string; variant: string; qty: number }[] } | null
}

const hash = (s: string) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0
  return (h >>> 0).toString(36)
}
const keyOf = (type: string, store: string, ids: (string | number)[]) => `issue:${type}:${store}:${hash(ids.map(String).sort().join("|"))}`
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
      const saleUsd = top.sale_price_usd ?? (top.sale_currency && top.sale_currency !== "USD" ? null : top.sale_price) ?? null
      return {
        key: keyOf("cogs-high", top.store, vs.map((v) => `${v.title}|${v.variant_title}`)),
        store: top.store,
        title: top.title.trim(),
        pct: top.cogs_pct || 0,
        variants: vs,
        cost: top.avg_cost ?? null,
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

// One issue per product with COGS above 32%.
// Used by the Calendar to-do list and the Supplier Costs page, so both show the same issues and the same tick.
export function cogsHighTodos(products: SupplierProduct[]): AutoTodo[] {
  return cogsHighProducts(products)
    .map(({ key, variants: vs, cost30, cost32 }) => {
      const top = vs[0]
      const pct = top.cogs_pct || 0
      const sym = (c?: string) => (c === "GBP" ? "£" : c === "EUR" ? "€" : c === "AUD" ? "A$" : "$")
      const variants = vs.map((v) => `${v.variant_title || "default"} ${v.cogs_pct}%${v.sale_price != null && v.avg_cost != null ? ` (cost $${v.avg_cost.toFixed(2)}, sold at ${sym(v.sale_currency)}${v.sale_price.toFixed(2)})` : ""}`)
      return {
        key,
        title: `COGS ${pct}%: ${top.title.trim()}`,
        group: "# products with COGS above 32%",
        why: `${vs.length === 1 ? "Variant" : `${vs.length} variants`}: ${list(variants, 4)}. Target is 28–32%.`,
        source: "Supplier Costs: COGS target 28–32%",
        priority: pct > 40 ? "high" : "normal",
        store: top.store,
        fix:
          (cost30 && cost32 && top.avg_cost
            ? `First ask the supplier to lower the cost from $${top.avg_cost.toFixed(2)} to $${cost30.toFixed(2)} (30% COGS at today's price), or at least $${cost32.toFixed(2)} (32%). `
            : "First ask the supplier for a lower cost. ") +
          (pct > 40
            ? "If they can't get close, ask a second supplier for a quote. Only then raise the price a little, or draft the product."
            : "Only if they can't, raise the price a little. Then tick it off."),
        href: "/supplier-costs",
        hrefLabel: "Supplier Costs",
      } as AutoTodo
    })
}

export function buildIssueTodos(input: IssueInput): AutoTodo[] {
  const out: AutoTodo[] = []

  // ---- Refunds (Customer Service → Refunds) ----
  const refunds = input.refunds || []
  // No approval step any more (the Owner does every refund himself): only threats that aren't refunded yet
  const waiting = refunds.filter((r) => r.approval_status === "flagged" && r.shopify_status !== "refunded" && !r.refund_confirmed_by)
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
  const notRefunded = ours(refunds).filter((r) => r.shopify_status === "not_refunded" && r.approval_status !== "rejected" && r.approval_status !== "flagged" && !r.refund_confirmed_by)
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
      title: `${plural(xs.length, "logged refund")} not refunded in Shopify`,
      why: `Logged in the CS log but Shopify shows no refund: ${list(xs.map((r) => r.order_number || "?"))}.`,
      source: "Refunds: Shopify check",
      priority: "high",
      store,
      fix: "Refund these orders in Shopify (or fix the logged amount). Then press 'Check Shopify now' on Refunds.",
      href: "/refunds?open=1",
      hrefLabel: "Refunds",
    })
  }
  for (const [store, xs] of Array.from(byStore(ours(input.unloggedShopifyRefunds || [])))) {
    out.push({
      key: keyOf("refund-unlogged", store, xs.map((r) => r.order_id)),
      title: `Log the reason for ${plural(xs.length, "Shopify refund")}`,
      why: `Refunded in Shopify without a CS log entry: orders ${list(xs.map((r) => r.order_id))}.`,
      source: "Refund Report: unlogged Shopify refunds",
      priority: "normal",
      store,
      fix: "On Refund Report, press 'Log it' next to each order and fill in the reason.",
      href: "/refund-report",
      hrefLabel: "Refund Report",
    })
  }

  // ---- Disputes ----
  const OPEN = ["NEEDS_RESPONSE", "needs_response", "open"]
  const now = Date.now()
  for (const d of input.disputes || []) {
    if (!OPEN.includes(d.status) || d.submitted_at) continue
    const daysLeft = d.evidence_due_by ? Math.ceil((Date.parse(d.evidence_due_by) - now) / 86400000) : null
    out.push({
      key: `issue:dispute:${d.key}`,
      title: `Answer dispute ${d.order_name || d.id}${daysLeft != null ? ` (${daysLeft <= 0 ? "due today" : `${daysLeft}d left`})` : ""}`,
      why: `${d.store}: open bank dispute${d.amount != null ? ` of ${d.currency || ""} ${Number(d.amount).toFixed(2)}` : ""}${d.evidence_due_by ? `, evidence due ${d.evidence_due_by.slice(0, 10)}` : ""}.`,
      source: "Disputes / Chargebacks",
      priority: "high",
      store: d.store,
      fix: "On Disputes, choose fight / accept, add the evidence, submit it in Shopify and mark it submitted.",
      href: "/disputes",
      hrefLabel: "Disputes",
    })
  }

  // ---- Supplier costs and invoices ----
  if (input.supplier) {
    // Same rule as the daily Slack post (src/lib/overcharge-slack.ts): only orders that cost more than quoted AS A
    // WHOLE (over $0.50 and 3%). Orders the bot already posted in #supplier-payments are handled there, so they're
    // not a to-do (owner, 11 Dec 2026: "these can be sent automatic in the right slack channels right?").
    const posted = new Set((input.overchargePosted || []).map(String))
    const extra = (i: (typeof input.supplier.invoices)[number]) => (i.charged_quoted_lines ?? i.amount ?? 0) - (i.quoted_total ?? 0)
    const overQuote = ours(input.supplier.invoices).filter((i) =>
      i.has_price_discrepancy && extra(i) > 0.5 && extra(i) > 0.03 * (i.quoted_total ?? 0) && !posted.has(String(i.id)))
    for (const [store, xs] of Array.from(byStore(overQuote))) {
      out.push({
        key: keyOf("over-quote", store, xs.map((i) => i.id)),
        title: `Supplier charged above quote on ${plural(xs.length, "order")} (not posted in Slack yet)`,
        why: `Orders ${list(xs.map((i) => i.order_number))} cost more than the quote in total (>$0.50 and >3%), and the bot hasn't posted them in #supplier-payments yet.`,
        source: "COGS Invoices: charged above quote · Slack post 09:45",
        priority: "high",
        store,
        fix: "The bot posts these in the supplier's #supplier-payments channel every day at 09:45 Amsterdam. Still here after that? Open COGS Invoices and press the Slack button, or check that the PnL Coach Report app is in that channel.",
        href: "/cogs-invoices",
        hrefLabel: "COGS Invoices",
      })
    }
    const underQuote = ours(input.supplier.invoices).filter((i) => i.quote_status === "under")
    for (const [store, xs] of Array.from(byStore(underQuote))) {
      out.push({
        key: keyOf("under-quote", store, xs.map((i) => i.id)),
        title: `Supplier charged less than the quote on ${plural(xs.length, "order")}`,
        why: `Orders ${list(xs.map((i) => i.order_number))}. The quote or the bill is wrong.`,
        source: "COGS Invoices: charged below quote",
        priority: "normal",
        store,
        fix: "1. Open COGS Invoices. 2. Copy the message. 3. Ask the supplier which price is right.",
        href: "/cogs-invoices",
        hrefLabel: "COGS Invoices",
      })
    }
    out.push(...cogsHighTodos(input.supplier.products))
    // Price deductions: 20+ units in 30 days and nothing asked yet
    const asked = new Set((input.priceFlags || []).map((f) => `${f.store}|${f.product_title.trim().toLowerCase()}`))
    const qty = new Map<string, { store: string; title: string; qty: number }>()
    for (const p of ours(input.supplier.products)) {
      const k = `${p.store}|${p.title.trim().toLowerCase()}`
      const cur = qty.get(k) || { store: p.store, title: p.title, qty: 0 }
      cur.qty += p.total_qty
      qty.set(k, cur)
    }
    const toAsk = Array.from(qty.entries()).filter(([k, v]) => v.qty >= 20 && !asked.has(k)).map(([, v]) => v)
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
    const addr = ours(input.supplyChain.orders).filter((o) => o.status === "address_error")
    for (const [store, xs] of Array.from(byStore(addr))) {
      out.push({
        key: keyOf("address-error", store, xs.map((o) => o.order_number)),
        title: `Fix the address on ${plural(xs.length, "order")}`,
        why: `ShipGoods can't ship: address validation failed on ${list(xs.map((o) => o.order_number))}.`,
        source: "Order Issues: address errors",
        priority: "high",
        store,
        fix: "On Order Issues, correct the address in ShipGoods (ask the customer if needed).",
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
    // Only products that actually sold in the last 30 days (ShipGoods bills), not the whole catalog
    const selling = new Set(ours(input.supplier?.products || []).map((p) => norm(p.title)))
    const oos = input.supplyChain.products_at_risk.filter((p) => p.risk === "high" && selling.has(norm(p.name)))
    if (oos.length) {
      const byProduct = new Map<string, string[]>()
      for (const p of oos) byProduct.set(p.name.trim(), [...(byProduct.get(p.name.trim()) || []), `${p.variant || "default"} ${p.stock}`])
      out.push({
        key: keyOf("stock", "all", oos.map((p) => `${p.name}|${p.variant}`)),
        title: `${plural(byProduct.size, "selling product")} out of stock or almost (≤5)`,
        why: list(Array.from(byProduct.entries()).map(([n, v]) => `${n} (${v.length} variant${v.length === 1 ? "" : "s"})`), 5),
        source: "Fulfillment Risks: stock",
        priority: "high",
        fix: "On Fulfillment Risks, restock with the supplier or draft the product so no new orders come in.",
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
    const products = Array.from(new Set(xs.map((i) => i.title || i.offer_id)))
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

  // ---- USAdrop: products sold without a quote (costed at the store average for now) ----
  for (const [store, xs] of Array.from(byStore(input.usadrop?.missing || []))) {
    out.push({
      key: keyOf("usadrop-quote", store, xs.map((m) => `${m.handle}|${m.variant}`)),
      title: `Add the USAdrop price for ${plural(xs.length, "product")}`,
      why: `Sold without a USAdrop quote, so the P&L uses a guess: ${list(xs.map((m) => m.title))}.`,
      source: "USAdrop quotes (USAdrop dashboard)",
      priority: "normal",
      store,
      fix: "1. Open the USAdrop dashboard: My Orders → Quoted, and find the product's quote (product + shipping). 2. In Product Actions → Numbers, enter it as the product's USAdrop price. The P&L uses it from the next refresh.",
      href: "/product-actions?tab=numbers",
      hrefLabel: "Product Actions → Numbers",
    })
  }

  const rank = { high: 0, normal: 1 }
  return out.sort((a, b) => rank[a.priority] - rank[b.priority])
}
