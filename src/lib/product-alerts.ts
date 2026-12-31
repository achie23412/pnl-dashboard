import type { SizeOutInput } from "./insights"
import type { ExcludeInput } from "./scaling-marks"
import type { SizeFix } from "@/lib/size-format"
import type { SizeTodo } from "@/lib/size-todo"
// Product Alerts: turns Product Performance data (30 / 14 / 7 days and the 7
// days before) into alerts that say what the issue is, why (the numbers) and
// how to fix it (Ascend Drafting System SOP, rule numbers included).
// Pure functions, no imports (unit-testable with plain Node).

export interface WindowProduct {
  product_name: string
  store: string
  units_sold: number
  sales_revenue: number
  ad_spend: number | null
  ad_clicks?: number | null // Google clicks (rule 5's CPC)
  roas: number | null
  be_roas: number | null
  cogs_usd: number | null
  product_ids: string[]
}

// A live product and the day it went live (from /api/listings), for SOP rules 2 and 3
export interface LiveProduct { store: string; id: number | string; title: string; publishedAt: string }

export interface StoreWindow {
  store: string
  revenue: number
  ad_spend: number
  roas: number | null
  be_roas: number | null
  product_level_spend: boolean
  spend_threshold: number
  currency: string
}

export interface AlertInput {
  d30: WindowProduct[]
  d14: WindowProduct[]
  d7: WindowProduct[]
  prev7: WindowProduct[] // the 7 days before the last 7
  stores: StoreWindow[] // 30-day store totals
  // Since the store's first day (LIFE_FROM): the SOP's "since live" numbers for rules 1 and 4. Without it the
  // 30 days stand in (with a caveat).
  life?: WindowProduct[]
  d60?: WindowProduct[] // rule 3
  d90?: WindowProduct[] // rule 2
  live?: LiveProduct[] // live products with their live date (rules 2 and 3)
  // Season of the product's clothing type in the store's market (Seasons page, Keyword Planner data). Kevin (Slack,
  // 14 Dec 2026): a selling product under ROAS 1.9 is better drafted when it's no longer seasonal or searches fall.
  season?: (store: string, title: string) => SeasonHint | null
  // Applied changes of the last 30 days (Product Actions → changes): the price ones hold a review-rule draft for 7 days
  priceChanges?: PriceChangeInput[]
  // The changes list didn't load: a review-rule draft can't know its 7-day wait, so it's held (audit, 20 Dec 2026)
  priceChangesUnread?: boolean
  now?: string // tests: the moment the 7-day wait is counted from (default: now)
  // The last 7 and the last 14 whole days, yesterday included and today not, as Adgain and Product Performance count them
  // (the coach's rule "7 and 14 days red", r14). d7 and d14 above have today in them. Not loaded = that rule doesn't run.
  red7?: RedWindow | null
  red14?: RedWindow | null
  incomplete?: Set<string> // stores whose sales or ad spend could not all be read: no advice for them (incompleteStores)
}

export interface RedWindow { from: string; to: string; read_at?: string; products: WindowProduct[] }

// Stores whose Shopify sales are not complete in one of the windows the rules use. A window that did not load at all
// counts for every store. Never guess (owner): no draft, price or "Back live" advice on half the sales (19 Dec 2026).
// The same when a window has no Google spend per product: "no spend in 60 days" is then not known (audit, 22 Dec 2026).
export function incompleteStores(windows: ({ incomplete_sales?: string[]; errors?: string[] } | null | undefined)[], allStores: string[]): Set<string> {
  const out = new Set<string>()
  for (const w of windows) for (const s of w && !(w.errors || []).some((e) => e.startsWith("Google product spend: ")) ? w.incomplete_sales || [] : allStores) out.add(s)
  return out
}
export const incompleteText = (stores: string[]) =>
  `Not all sales or ad spend of ${stores.join(", ")} could be read just now. No draft or price advice for ${stores.length === 1 ? "this store" : "these stores"} until they are complete; the page tries again by itself.`

export interface PriceChangeInput { store: string; product_id: string | null; at: string; kind: string; old_value?: string | null; new_value?: string | null }

// Owner, 18 Dec 2026 ("Yes, make both", after C&C's Stand Collar Coat, Lace Up Boots and Waffle Knit Tracksuit were
// drafted 3-6 days after a price raise): a draft that only Kevin asks for (season over, 7 and 14 days red) waits until the
// product's last price change has had its 7 days, so the price test finishes first (Kevin's 7-day wait). SOP hard
// rules 1-5 still draft any day (SOP: "no exceptions").
export const PRICE_WAIT_DAYS = 7
// The review-rule drafts that wait for it (apply-items checks the wait again before it drafts)
export const SEASON_RULE = "Season over (Kevin)"
export const RED_RULE = "Coach rule: 7 and 14 days red"
export const WAIT_RULES: ReadonlySet<string> = new Set([SEASON_RULE, RED_RULE])

export interface SeasonHint { category: string; status: string; growth: number } // growth: next month's searches vs this month

// Season over: off-season, or phase out / past its peak with next month's searches 30%+ lower. Evergreen and in-season
// types (list now / indexing / push budget) never count.
export const SEASON_FALL = -0.3
export function seasonOver(h: SeasonHint | null | undefined): string | null {
  if (!h) return null
  const pct = `${Math.round(h.growth * 100)}%`
  if (h.status === "off_season") return `${h.category}: off-season in this market (Seasons page), searches next month ${pct} vs this month`
  // Phase out (the 2 months after the search peak) counts only with the same 30%+ fall as "at peak" (owner, 18 Dec
  // 2026: UK Coats & Jackets were "phase out" in December with January searches only 20% lower, which drafted C&C's
  // Stand Collar Coat with 6 sales)
  if ((h.status === "phase_out" || h.status === "at_peak") && h.growth <= SEASON_FALL) return `${h.category}: ${h.status === "phase_out" ? "season ending" : "past its peak"}, searches next month ${pct} vs this month (Seasons page)`
  return null
}

// "Since live": the Google stores' first sales and ads were after this day, so a window from here covers each
// product's whole life (a relisted product keeps its earlier numbers, which only makes a draft less likely).
export const LIFE_FROM = "2026-08-01"

export type Severity = "critical" | "warning" | "info"

export interface Alert {
  id: string
  severity: Severity
  store: string
  product: string | null
  product_ids: string[]
  rule: string // e.g. "Drafting SOP rule 1"
  issue: string
  why: string[]
  fix: string
  caveat: string | null
  action?: { href: string; label: string } // button to where it gets fixed
  numbers?: { spend30: number; revenue30: number; units30: number; beRoas: number | null } // for ranking when no product facts are found
  apply?: ApplyPayload // set when "Approve and apply" can make this change in Shopify by itself
  // Short card (owner, 18 Dec 2026: "simplify these clear and simple"): when set, the open card shows Change = this,
  // Why = why[0], Numbers = the rest of why, How = fix (price and ladder cards)
  change?: string
  optional?: boolean // in the list, never in a batch by itself
  source?: string // where the numbers come from and when they were read; its numbers are then shown one per line
  label?: string // what the fix does, when its kind's own label (ACTION_LABEL) says too little
}

// What /api/product-actions/apply needs to make a change in Shopify
export interface ApplyPayload {
  kind: "draft" | "price" | "ladder" | "duplicate" | "variants" | "republish" | "recheck" | "sizes" | "chart" | "remove_sizes" | "stock_offline" | "draft_price" | "product_type" | "exclude"
  item_ids?: string[] // "exclude": the Item IDs that get no ads any more in Google Ads
  product_type?: string; old_type?: string // "product_type": the new type (from the title) and the one it replaces ("" = none)
  job_id?: number // "draft_price": the listing on Product Launch behind the draft
  // "stock_offline": what the supplier says is out of stock (supplier-stock.ts): a colour in every size, or one variant.
  // all = nothing else is on sale, so the product goes to draft
  stock?: { scope: "colour" | "variant"; option: string | null; value: string; all: boolean; variant_ids?: string[]; reason?: string }
  // variant_ids: exactly these variants (the Insights size check, owner 21 Dec 2026); reason: the change log's words
  size_map?: Record<string, string> // "sizes": old size label → new label (one size format per store)
  remove?: string[] // "remove_sizes": the sizes to take off
  old_price?: number; new_price?: number
  rule_id?: string; rule?: string
  target_price?: number | null; all_steps?: { price: number }[]
  ladder_id?: number
  urgent?: boolean // loses money on every sale: skips the 7-day wait when it's logged
  no_sales?: boolean // no sales in 30 days: skips the 7-day wait too (owner, 15 Dec 2026)
  dup_live?: boolean // "republish" of a bestseller duplicate made as a draft: status active + every sales channel
  compare_at?: number | null // "variants": one compare-at for every variant (null = no sale shown); absent = each follows its own % off
}

// Products disapproved in Google Merchant Center (from /api/gmc-disapproved) as critical alerts
export interface DisapprovedInput {
  store: string; product_id: string; title: string; reasons: string[]; variants: number; colours: string[]; first_seen: string; fix: string; fix_url: string
  account?: boolean
  codes?: string[]
}
// Google couldn't open the product page when it crawled it (owner, 15 Dec 2026: "make this fixable via product
// actions"). When the page works again, the fix is to send the product to Google again so it re-crawls the page.
export const RECHECK_CODES = new Set(["landing_page_error", "mobile_landing_page_error"])
export const recheckable = (d: DisapprovedInput) => !d.account && !!d.codes?.length && d.codes.every((c) => RECHECK_CODES.has(c))
export function disapprovedAlerts(all: DisapprovedInput[]): Alert[] {
  // Account problem (Google rejected the store itself): one alert per store, never a draft per product
  const acct: Record<string, DisapprovedInput[]> = {}
  for (const d of all) if (d.account) (acct[d.store] ||= []).push(d)
  const storeAlerts: Alert[] = Object.entries(acct).map(([store, ds]) => ({
    id: `gmc-account|${store}`,
    severity: "critical" as Severity,
    store,
    product: `Whole store (${ds.length} products)`,
    product_ids: [],
    rule: "Google Merchant Center",
    issue: `Google rejected the store: ${Array.from(new Set(ds.flatMap((d) => d.reasons))).join(", ") || "account problem"}`,
    why: [`${ds.length} products / ${ds.reduce((n, d) => n + d.variants, 0)} variants not shown on Google Shopping`, `Open since ${ds.map((d) => d.first_seen).sort()[0]}`],
    fix: ds[0].fix,
    caveat: "Don't draft these products: it would take the store offline and not fix it. Clears once Google approves the review.",
    action: { href: "/gmc-health", label: "Open GMC Health →" },
  }))
  const list = all.filter((d) => !d.account)
  return [...storeAlerts, ...list.map((d) => ({
    id: `gmc-disapproved|${d.store}|${d.product_id}`,
    severity: "critical" as Severity,
    store: d.store,
    product: d.title,
    product_ids: [d.product_id],
    rule: "Google Merchant Center",
    issue: "Disapproved in Google Merchant Center",
    why: [
      `${d.variants} variant${d.variants === 1 ? "" : "s"}${d.colours.length ? ` (${d.colours.join(", ")})` : ""} not shown on Google Shopping`,
      `Google: ${d.reasons.join(", ") || "see GMC Health"}`,
      `Open since ${d.first_seen}`,
    ],
    fix: recheckable(d)
      ? "Tick it and click the store's Approve and apply: the dashboard first opens every flagged variant's page on the live store (it must load, stay on the product and be in stock). Only then is the product sent to Google again (a Shopify update the feed app syncs), so Google re-crawls the page. If a page doesn't work, nothing is sent and you see why."
      : d.fix,
    caveat: recheckable(d) ? "Google usually re-checks within 1–3 days; the alert clears by itself once it approves the product (synced hourly)." : "Clears by itself once Google approves the product (synced hourly).",
    action: { href: d.fix_url, label: "Fix disapproved product →" },
    ...(recheckable(d) ? { apply: { kind: "recheck" as const, rule: "Re-check product page with Google" } } : {}),
  }))]
}

// Must-fix listing problems on live Google-store products (the old Listings page, /api/listings).
// Only "critical" ones (Google would reject or mislead); tips are left out. GMC rejections come from disapprovedAlerts.
export interface ListingInput {
  id: number; store: string; title: string; adminUrl: string; publishedAt?: string
  issues: { level: string; field: string; message: string; fix: string }[]
  sizeFix?: SizeFix | null
  sizeTodo?: SizeTodo | null
  typeFix?: { from: string; to: string } | null // product type missing or copied from the competitor (lib/product-type.ts)
  priceFix?: { prices: number[]; maxOff: number; target: number; targetFrom: string; compareAfter: number | null; compares?: (number | null)[]; compareTarget?: number | null } | null
}

// Live products whose variants have different prices, or whose sale shows more than 70% off (owner, 11 Dec 2026:
// "always change all variants the same time", "compare price % sale should never go above 70%"). Fixed through the
// normal batches (1 feed change each), after the price changes.
export function variantPriceAlerts(list: ListingInput[], sign: (store: string) => string): Alert[] {
  return list.filter((l) => l.priceFix).map((l) => {
    const f = l.priceFix!
    const c = sign(l.store)
    const mixed = f.prices.length > 1
    const mixedCmp = (f.compares?.length || 0) > 1
    const cmpTxt = (v: number | null) => (v == null ? "no sale" : `${c}${v.toFixed(2)}`)
    const problems = [mixed ? `variants at ${f.prices.map((p) => `${c}${p.toFixed(2)}`).join(" / ")}` : "", f.maxOff > 70 ? `sale shows ${f.maxOff}% off` : "", mixedCmp ? `compare-at ${f.compares!.map(cmpTxt).join(" / ")}` : ""].filter(Boolean)
    return {
      id: `variants|${l.store}|${l.id}`,
      severity: "warning" as Severity,
      store: l.store,
      product: l.title,
      product_ids: [String(l.id)],
      rule: "One price, max 70% off",
      issue: `Fix variant prices: ${problems.join(" · ")} → all ${c}${f.target.toFixed(2)}${mixedCmp ? `, compare-at ${cmpTxt(f.compareTarget ?? null)}` : ""}`,
      why: [
        mixed ? `The collection page and Google show the lowest price (${c}${f.prices[0].toFixed(2)}), but other variants cost up to ${c}${f.prices[f.prices.length - 1].toFixed(2)}: a shopper sees a different price after clicking.` : "",
        f.maxOff > 70 ? `A sale above 70% off: the owner's limit is 70%.` : "",
        mixedCmp ? `The "was" price changes when a shopper picks another size or colour (${f.compares!.map(cmpTxt).join(" / ")}). Every variant gets ${cmpTxt(f.compareTarget ?? null)}: the product's original % off (the one most variants show, a tie takes the smaller sale) at this price, max 70% off.` : "",
        `New price from ${f.targetFrom}.`,
      ].filter(Boolean),
      fix: `Tick it and click the store's Approve and apply: every variant goes to ${c}${f.target.toFixed(2)}; ${mixedCmp ? `compare-at ${cmpTxt(f.compareTarget ?? null)} on every variant` : `compare-at moves with the price (same % off), max 70% off${f.compareAfter ? ` (highest ${c}${f.compareAfter.toFixed(2)})` : ""}`}. Counts toward today's 15%.`,
      caveat: "Closes by itself once all variants have one price within 70% off (live store checked every 15 minutes).",
      action: { href: l.adminUrl, label: "Open in Shopify →" },
      apply: { kind: "variants" as const, old_price: f.prices[0], new_price: f.target, rule: "One price, max 70% off", ...(mixedCmp ? { compare_at: f.compareTarget ?? null } : {}) },
    } satisfies Alert
  })
}
// Live products whose size labels aren't in the store's one format (owner, 15 Dec 2026: plain S, M, L, XL, 2XL… in
// order; the size chart shows "S (UK 8/10)" / "S (US 4-6)"). Fixed through the normal batches, last of the needed
// fixes (1 feed change each: Google sees the new size), so they spread over the next days within the 15%.
// A wrong shoe number sends the wrong shoe, so it goes before price changes (batchTier); sizes the competitor doesn't
// sell go with the other size fixes (owner, 19 Dec 2026; the checked list is size-todo.ts).
export const RIGHT_NUMBER = "Right size number"
export function sizeTodoAlerts(list: ListingInput[]): Alert[] {
  return list.filter((l) => l.sizeTodo).map((l) => {
    const t = l.sizeTodo!
    const span = (v: string[]) => `${v[0]} to ${v[v.length - 1]}`
    const mk = t.kind === "numbers" ? t.to[0].slice(0, 2) : ""
    const what = t.kind !== "remove" && t.clothes ? "sizes" : "shoe sizes"
    const base = { id: `sizes|${l.store}|${l.id}`, store: l.store, product: l.title, product_ids: [String(l.id)], action: { href: l.adminUrl, label: "Open in Shopify →" }, optional: t.optional }
    if (t.kind === "numbers") return {
      ...base,
      severity: (t.optional ? "warning" : "critical") as Severity,
      rule: RIGHT_NUMBER,
      label: t.optional ? `Show ${mk} sizes` : `Wrong ${what}`,
      issue: `${t.optional ? `Show ${mk} sizes` : `Wrong ${what}`}: ${span(t.from)} → ${span(t.to)}`,
      why: [t.why],
      fix: "Tick it and click the store's Approve and apply: only the size names change (and the size chart's rows with them), same variants and IDs. 1 feed change.",
      caveat: "Closes by itself once the live store shows the new sizes.",
      change: `Sizes ${t.from.join(", ")} → ${t.to.join(", ")}`,
      apply: { kind: "sizes" as const, size_map: t.map, rule: RIGHT_NUMBER },
    } satisfies Alert
    if (t.kind === "ask") return {
      ...base,
      severity: "warning" as Severity,
      rule: RIGHT_NUMBER,
      label: `Check ${what}`,
      issue: `Check ${what}: ${span(t.from)}, country not proven`,
      why: [t.why],
      fix: "Look at the competitor's page or ask the supplier which country's sizes these are. Wrong here: rename them in Shopify (UK 5, US 7). Right: click Mark done.",
      caveat: "The dashboard never guesses a size, so this one stays until you decide.",
    } satisfies Alert
    return {
      ...base,
      severity: "info" as Severity,
      rule: "Only sizes the competitor sells",
      label: `Remove ${t.remove.join(", ")}`,
      issue: `Remove ${t.remove.join(", ")}: not sold at ${t.stores} competitor store${t.stores === 1 ? "" : "s"}`,
      why: [t.why],
      fix: "Tick it and click the store's Approve and apply. A size that a customer bought in the last 60 days stays. 1 feed change.",
      caveat: "Shopify can't undo this. The dashboard keeps the removed sizes' price and SKU, so they can be made again.",
      change: `Remove ${t.remove.join(", ")}, keep ${t.to.join(", ")}`,
      apply: { kind: "remove_sizes" as const, remove: t.remove, rule: "Only sizes the competitor sells" },
    } satisfies Alert
  })
}
export function sizeFormatAlerts(list: ListingInput[]): Alert[] {
  return list.filter((l) => l.sizeFix).map((l) => {
    const f = l.sizeFix!
    const what = Object.keys(f.map).length ? `${f.from.join(", ")} → ${f.to.join(", ")}` : `order ${f.from.join(", ")} → ${f.to.join(", ")}`
    return {
      id: `sizes|${l.store}|${l.id}`,
      severity: "info" as Severity,
      store: l.store,
      product: l.title,
      product_ids: [String(l.id)],
      rule: "One size format",
      issue: `Size format: ${what}`,
      why: [
        "Every product in a store uses the same size labels (owner, 15 Dec 2026): plain S, M, L, XL, 2XL, 3XL… in that order, like the top competitors.",
        "The size chart shows the market number next to the letter: S (UK 8/10) in the UK and Ireland, S (US 4-6) in the US.",
      ],
      fix: "Tick it and click the store's Approve and apply: the size names change (same variants and IDs, so Google keeps the offers), the sizes are put in order, and the size chart rows get the UK / US numbers. Counts toward today's 15%.",
      caveat: "Closes by itself once the live store shows the new sizes (checked every 15 minutes).",
      action: { href: l.adminUrl, label: "Open in Shopify →" },
      apply: { kind: "sizes" as const, size_map: f.map, rule: "One size format" },
    } satisfies Alert
  })
}
// Size charts whose rows don't show the market number yet ("S" → "S (UK 8/10)", owner, 15 Dec 2026). Not in the Google
// feed, so they take no place in a store's 15%: all of them go in today's batch, ranked last (owner, 19 Dec 2026). Only
// the chart's rows change, never the variant sizes. A product that also needs a size rename gets its chart done by that
// fix (onePerProduct).
export interface ChartInput { store: string; productId: string; title: string; status: string; from: string[]; to: string[] }
export function chartLabelAlerts(list: ChartInput[]): Alert[] {
  return list.filter((c) => c.status === "ACTIVE").map((c) => ({
    id: `chart|${c.store}|${c.productId}`,
    severity: "info" as Severity,
    store: c.store,
    product: c.title,
    product_ids: [c.productId],
    rule: "One size format",
    issue: `Size chart labels: ${c.from.join(", ")} → ${c.to.join(", ")}`,
    why: ["The size chart shows the market number next to the letter (owner, 15 Dec 2026): S (UK 8/10) in the UK and Ireland, S (US 4-6) in the US. Measurements stay the same."],
    fix: "Tick it and click the store's Approve and apply: only the chart's size column is renamed, never the sizes on the product. Not a feed change: it uses none of the store's 15%.",
    caveat: "Closes by itself once the chart shows the new labels.",
    apply: { kind: "chart" as const, rule: "One size format" },
  } satisfies Alert))
}
// Product type missing or copied from the competitor ("Home", "AW - Womens - Sweaters"): the type the product's own title
// says (owner, 23 Dec 2026: "if we have room leftover it still shows things we can improve till we hit max"). Google gets
// the type in the feed. It fills the places the bigger fixes leave (fillsRoom).
export function productTypeAlerts(list: ListingInput[]): Alert[] {
  return list.filter((l) => l.typeFix).map((l) => {
    const f = l.typeFix!
    return {
      id: `ptype|${l.store}|${l.id}`,
      severity: "info" as Severity,
      store: l.store, product: l.title, product_ids: [String(l.id)],
      rule: "Product type",
      issue: `Product type ${f.from || "missing"} → ${f.to}`,
      label: `Product type → ${f.to}`,
      change: `Product type ${f.from ? `"${f.from}"` : "(none)"} → "${f.to}" in Shopify. Title, price and photos stay the same.`,
      why: [
        f.from ? `"${f.from}" came along from the store it was copied from; the title says ${f.to}.` : `It has no product type; the title says ${f.to}.`,
        "Google gets the product type in the feed and uses it to group products in Google Ads and its reports.",
      ],
      fix: "Tick it, then click Approve and apply. Uses 1 of today's 15%.",
      caveat: null,
      action: { href: l.adminUrl, label: "Open in Shopify →" },
      apply: { kind: "product_type" as const, product_type: f.to, old_type: f.from, rule: "Product type" },
    } satisfies Alert
  })
}
export function listingAlerts(list: ListingInput[]): Alert[] {
  return list.flatMap((l) => {
    const must = l.issues.filter((i) => i.level === "critical" && i.field !== "Google Merchant Center")
    if (!must.length) return []
    return [{
      id: `listing|${l.store}|${l.id}`,
      severity: "critical" as Severity,
      store: l.store,
      product: l.title,
      product_ids: [String(l.id)],
      rule: "Listing check",
      issue: `Listing problem: ${must.map((i) => `${i.field}: ${i.message}`).join(" · ")}`,
      why: must.map((i) => `${i.field}: ${i.message}`),
      fix: must.map((i) => i.fix).join(" "),
      caveat: "Clears by itself once the product is fixed in Shopify (checked every 15 minutes).",
      action: { href: l.adminUrl, label: "Open in Shopify →" },
    }]
  })
}

const SYM: Record<string, string> = { EUR: "€", GBP: "£", USD: "$" }
const money = (n: number, cur: string) => `${SYM[cur] || cur + " "}${n.toFixed(n >= 100 ? 0 : 2)}`
const x = (r: number | null) => (r == null ? "—" : `${r.toFixed(2)}x`)
const key = (p: { store: string; product_name: string }) => `${p.store}|${p.product_name}`

// Look-up by "store|name", with a fallback on Shopify product id: a product without sales in a short
// window is named after its Google Shopping title there, not its Shopify title as in the 30 days.
function index(list: WindowProduct[]) {
  const byKey = new Map(list.map((p) => [key(p), p]))
  const byId = new Map<string, WindowProduct>()
  for (const p of list) for (const pid of p.product_ids || []) if (!byId.has(`${p.store}|${pid}`)) byId.set(`${p.store}|${pid}`, p)
  return {
    get(p: WindowProduct): WindowProduct | undefined {
      const hit = byKey.get(key(p))
      if (hit) return hit
      for (const pid of p.product_ids || []) {
        const h = byId.get(`${p.store}|${pid}`)
        if (h) return h
      }
      return undefined
    },
  }
}

// Coach Kevin: a product that sells isn't drafted for its 30-day ROAS (1.9+ since 9 Dec; under 1.9 since 14 Dec = price
// change or duplicate instead). What does draft it: SOP rules 1–5 (rule 4 too, owner 18 Dec 2026), its season being over,
// and since 31 Dec 2026 the last 7 and 14 days both red (r14; Kevin said yes to every one he was shown on 22 Dec).
export const KEVIN_ROAS = 1.9
// A product SELLS (Kevin's rule: price change or duplicate, no draft unless r13 or r14) with 1+ sale in the last 30 days. Owner,
// 18 Dec 2026: "i think we should remove the 3 sales thing ... we may should have changed pricing for these that got
// sales but roas to low" (replaces the owner's 14 Dec "3+ sales"). Kevin (Slack, 14 Dec 2026, on products with sales
// under ROAS 1.9): "Ik zou die op beginnende stores niet draften / En je kan duplicaten / En of prijs aanpassen mits
// mogelijk". SOP rule 4 (has sold, ROAS since live under 1 on €50+) always drafts, also a product that sold in the
// last 30 days (owner, 18 Dec 2026; rule id r12).
export const SELLS_MIN_UNITS = 1

const SINCE_LIVE_CAVEAT =
  "The SOP counts since the product went live; the full history didn't load, so this uses the last 30 days."
const DAY = 86_400_000

// Drafting SOP (Ascend, ~/.claude/skills/drafting-system) + Coach Kevin (9 Dec 2026). Hard rules 1–5 first (always
// draft), then Kevin's drafts (season over, 7 and 14 days red), then his 1.9 line (sells under 1.9 = price change or
// duplicate, not a draft), then review rules 6, 7, 9 and 10 as checks only (Kevin keeps 30-day ROAS 1.9+ live). Nothing
// else: only the SOP and Kevin decide (owner, 14 Dec 2026).
export function buildAlerts(input: AlertInput): Alert[] {
  const alerts: Alert[] = []
  const i14 = index(input.d14)
  const i7 = index(input.d7)
  const iPrev = index(input.prev7)
  const i30 = index(input.d30)
  const iLife = input.life ? index(input.life) : null
  const storeInfo = new Map(input.stores.map((s) => [s.store, s]))
  const zero = (p: WindowProduct): WindowProduct => ({ ...p, units_sold: 0, sales_revenue: 0, ad_spend: 0, ad_clicks: 0, roas: null })

  // Rule 5 exception: CPC above €1 across the whole store for 7 days = the store's problem, not the product's
  const storeCpcHigh = new Set<string>()
  for (const st of input.stores) {
    const rows = input.d7.filter((p) => p.store === st.store && p.ad_spend != null)
    const spend = rows.reduce((n, p) => n + (p.ad_spend || 0), 0)
    const clicks = rows.reduce((n, p) => n + (p.ad_clicks || 0), 0)
    if (clicks > 0 && spend / clicks > st.spend_threshold / 30) storeCpcHigh.add(st.store)
  }

  // Newest real price change per product (same price before and after = a variant or compare-at fix, not a new price)
  const nowMs = input.now ? Date.parse(input.now) : Date.now()
  const lastPrice = new Map<string, string>()
  for (const c of input.priceChanges || []) {
    if (c.kind !== "price" || !c.product_id || !c.at) continue
    if (c.old_value != null && c.new_value != null && Number(c.old_value) === Number(c.new_value)) continue
    const k = `${c.store}|${c.product_id}`
    if (!lastPrice.has(k) || c.at > (lastPrice.get(k) as string)) lastPrice.set(k, c.at)
  }
  // The price change a review-rule draft still waits for (null = none in the last 7 days)
  const priceWait = (p: WindowProduct): string | null => {
    let at: string | null = null
    for (const pid of p.product_ids || []) {
      const t = lastPrice.get(`${p.store}|${pid}`)
      if (t && (!at || t > at)) at = t
    }
    return at && Date.parse(at) + PRICE_WAIT_DAYS * DAY > nowMs ? at : null
  }
  const dayLabel = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
  // Red as Adgain shows it: ad spend, and sales under it. Sales ÷ ad spend: refunds are never taken off (owner, 22 Dec 2026)
  const roasOf = (w: WindowProduct | undefined): number | null => (w && (w.ad_spend ?? 0) > 0 ? w.roas ?? w.sales_revenue / (w.ad_spend as number) : null)
  const isRed = (w: WindowProduct | undefined) => (roasOf(w) ?? 1) < 1
  // r14 reads a window by product id, never by name, and adds the rows up: a product that was listed again has the name of
  // its old one, and by name the old one's few unsold euros made a good seller red (31 Dec 2026)
  const byIds = (p: WindowProduct, list: WindowProduct[] | undefined): WindowProduct | undefined => {
    const rows = (list || []).filter((w) => w.store === p.store && (w.product_ids || []).some((id) => (p.product_ids || []).includes(id)))
    if (!rows.length) return undefined
    const sum = (f: (w: WindowProduct) => number | null) => rows.reduce((n, w) => n + (f(w) ?? 0), 0)
    return { ...p, units_sold: sum((w) => w.units_sold), sales_revenue: sum((w) => w.sales_revenue), ad_spend: sum((w) => w.ad_spend), roas: null }
  }

  // Every product with spend or sales since live (or in the 30 days when the history didn't load)
  const pool = input.life && input.life.length ? input.life : input.d30
  for (const lp of pool) {
    const st = storeInfo.get(lp.store)
    if (!st || !st.product_level_spend || lp.ad_spend == null || input.incomplete?.has(lp.store)) continue
    const p = i30.get(lp) || zero(lp)
    const life = iLife ? (iLife.get(lp) || lp) : null
    const cur = st.currency
    const th = st.spend_threshold
    const eur = th / 30 // €1 in store currency
    const spend = p.ad_spend ?? 0
    const roas30 = p.roas ?? (spend > 0 ? p.sales_revenue / spend : null)
    const lifeUnits = life ? life.units_sold : p.units_sold
    const lifeSpend = life ? (life.ad_spend ?? 0) : spend
    const lifeRev = life ? life.sales_revenue : p.sales_revenue
    const lifeRoas = lifeSpend > 0 ? lifeRev / lifeSpend : null
    const lifeCaveat = life ? null : SINCE_LIVE_CAVEAT
    const r14 = i14.get(p)
    const r7 = i7.get(p)
    const prev = iPrev.get(p)
    const roas14 = r14?.roas ?? null
    const roas7 = r7?.roas ?? null
    const base = { store: p.store, product: p.product_name, product_ids: p.product_ids }
    const id = (r: string) => `${key(p)}|${r}`
    // A review-rule draft for a product whose price changed under 7 days ago: shown, not drafted, until the wait is over
    const changedAt = priceWait(p)
    const holdDraft = (rule: string, why: string[]) => {
      if (!changedAt) {
        // Price changes not read: never "no change", so no draft on it (audit, 20 Dec 2026)
        alerts.push({
          ...base, id: id("wait"), severity: "info", rule: "Price test (7 days)", issue: `${rule}, but the price changes couldn't be read`,
          why: [...why, "Drafts from this rule wait 7 days after a price change; the list of price changes didn't load, so it isn't drafted now"],
          fix: "Keep it live. Checked again on the next load.",
          caveat: lifeCaveat,
        })
        return
      }
      const from = Date.parse(changedAt as string), until = from + PRICE_WAIT_DAYS * DAY
      alerts.push({
        ...base, id: id("wait"), severity: "info", rule: "Price test (7 days)", issue: `${rule}, but its price changed on ${dayLabel(from)}`,
        why: [...why, `Drafts from this rule wait 7 days after a price change, until ${dayLabel(until)} (Kevin's price test)`],
        fix: `Keep it live. Checked again on ${dayLabel(until)}: still under the line then = draft.`,
        caveat: lifeCaveat,
      })
    }

    // Rule 1: no sale since live, spend since live >= threshold
    if (lifeUnits === 0 && lifeSpend >= th) {
      alerts.push({
        ...base, id: id("r1"), severity: "critical", rule: "Drafting SOP rule 1", issue: "Spending with no sales",
        why: [`${money(lifeSpend, cur)} Google spend since live`, "0 sales since live", `Spend threshold: ${money(th, cur)} (€30)`],
        fix: "Draft the product now. Google stops spending on it as soon as it's a draft.",
        caveat: lifeCaveat,
      })
      continue
    }
    // Rule 4 (SOP, hard rule): has sold, spend since live >= €50, ROAS since live < 1 = draft, also when it sold in the
    // last 30 days. Owner, 18 Dec 2026 ("why this not" → "fix"): Kevin's "don't draft a seller" (14 Dec) was about
    // products under ROAS 1.9, not about ROAS since live under 1 (every sale has cost more in ads than it brought in).
    // From 14 to 18 Dec a selling rule-4 product got a price change / duplicate instead; that is undone.
    if (lifeUnits > 0 && lifeSpend >= 50 * eur && lifeRoas != null && lifeRoas < 1) {
      const sells = p.units_sold >= SELLS_MIN_UNITS
      alerts.push({
        ...base, id: id("r12"), severity: "critical", rule: "Drafting SOP rule 4",
        issue: sells ? "Loses money on ads since live (ROAS under 1)" : "Loses money on ads, no sale in 30 days",
        why: [
          `${money(lifeSpend, cur)} spend since live, ${money(lifeRev, cur)} revenue, ROAS since live ${x(lifeRoas)} (below 1.00x)`,
          sells
            ? `${p.units_sold} sold in 30 days · ROAS 7d ${roas7 != null ? x(roas7) : "—"} · 14d ${roas14 != null ? x(roas14) : "—"} · 30d ${roas30 != null ? x(roas30) : "—"}`
            : "No sale in the last 30 days",
          "SOP hard rule 4: has sold, €50+ spend since live, ROAS since live under 1 = draft",
        ],
        fix: "Draft the product.",
        caveat: lifeCaveat,
      })
      continue
    }
    // Kevin (Slack, 14 Dec 2026): a selling product under ROAS 1.9 is better drafted when its season is over or
    // its searches fall. Checked where the coach rule below would say "price / duplicate".
    const seasonWhy = seasonOver(input.season?.(p.store, p.product_name))
    const seasonDraft = (roasLine: string) => {
      if (changedAt || input.priceChangesUnread) { holdDraft("Season over", [roasLine, `${p.units_sold} sold in 30 days`, seasonWhy as string]); return }
      alerts.push({
        ...base, id: id("r13"), severity: "warning", rule: SEASON_RULE, issue: "Sells under ROAS 1.9, but its season is over or searches are falling",
        why: [roasLine, `${p.units_sold} sold in 30 days`, seasonWhy as string],
        fix: "Draft the product (Kevin: a seller that's no longer seasonal or loses searches is better drafted than repriced).",
        caveat: lifeCaveat,
      })
    }
    // Rule 5: has sold before; last 30 days spend >= €10, ROAS < 1, CPC > €1.05, no sale in the last 14 days.
    // Not when CPC is above €1 across the whole store for 7 days (SOP: domain switch advised instead).
    const clicks30 = p.ad_clicks ?? 0
    const cpc30 = clicks30 > 0 ? spend / clicks30 : null
    if (lifeUnits > 0 && spend >= 10 * eur && (roas30 ?? 0) < 1 && cpc30 != null && cpc30 > 1.05 * eur && (r14?.units_sold ?? 0) === 0 && !storeCpcHigh.has(p.store)) {
      alerts.push({
        ...base, id: id("r5"), severity: "critical", rule: "Drafting SOP rule 5", issue: "Expensive clicks, no recent sales",
        why: [`${money(spend, cur)} spend in 30 days, ROAS ${x(roas30 ?? 0)}`, `CPC ${money(cpc30, cur)} (over €1.05)`, "No sale in the last 14 days (sold before)"],
        fix: "Draft the product.",
        caveat: null,
      })
      continue
    }
    if (!input.d30.length || !i30.get(lp)) continue // nothing in the 30 days: rules below need 30-day numbers

    // Coach Kevin (Slack, 14 Dec 2026, replaces his 9 Dec "draft under 1.9"): a product that SELLS but runs under
    // ROAS 1.9 is not drafted on a beginning store. Change the price where possible, and/or duplicate it, and read the
    // 7 / 14 / 30-day and all-time ROAS to decide (ROAS trend tab). SOP rules 1–5 still draft.
    if (p.units_sold >= SELLS_MIN_UNITS && spend >= th && roas30 != null && roas30 < KEVIN_ROAS && seasonWhy) {
      seasonDraft(`ROAS 7d ${roas7 != null ? x(roas7) : "—"} · 14d ${roas14 != null ? x(roas14) : "—"} · 30d ${x(roas30)} · all-time ${lifeRoas != null ? x(lifeRoas) : "—"}`)
      continue
    }
    // Coach rule "7 and 14 days red" (owner, 31 Dec 2026: "2 reds 7day and 14 day is draft read the slack channel what my
    // coach said about it"). Slack, 22 Dec 2026: products with both red, 30-day ROAS 1.37 to 2.00, got "Yes zou ik ook doen"
    // and "Maar ik zou ze draften" from Kevin. The SOP's review line (€30+ in 30 days) comes first, and the 7 days with today
    // in them must be red too, so a sale today stops it. At 30-day ROAS 1.9+ Kevin also said "Roas 1.9+ niet draften" (9 Dec):
    // the same line, but the owner decides (optional). It goes on to the rules below then, so a better fix is never lost.
    const reds = spend >= th && roas30 != null // the cheap check first: most products stop here
    const w7 = reds ? byIds(p, input.red7?.products) : undefined, w14 = reds ? byIds(p, input.red14?.products) : undefined, now7 = reds ? byIds(p, input.d7) : undefined
    if (w7 && w14 && isRed(w7) && isRed(w14) && isRed(now7) && roas30 != null) {
      const ownerDecides = roas30 >= KEVIN_ROAS
      const span = (w: RedWindow) => `${dayLabel(Date.parse(w.from))} to ${dayLabel(Date.parse(w.to))}`
      const line = (w: WindowProduct) => `${money(w.ad_spend ?? 0, cur)} ad spend, ${w.units_sold} sold, ROAS ${x(roasOf(w))}`
      const numbers = [
        `Last 7 days (${span(input.red7!)}): ${line(w7)}. With today in it: ROAS ${x(roasOf(now7))}`,
        `Last 14 days (${span(input.red14!)}): ${line(w14)}`,
        `Last 30 days, with today: ${line(p)}`,
      ]
      const said = "Red = ROAS under 1 on ad spend. Kevin, 22 Dec 2026, on products with 7 and 14 days red: \"Maar ik zou ze draften\"."
      const wait = !!changedAt || !!input.priceChangesUnread
      if (wait && !ownerDecides) { holdDraft("7 and 14 days red", [...numbers, said]); continue }
      if (!wait) {
        const read = [input.red7!.read_at, input.red14!.read_at].filter(Boolean).sort()[0] // the oldest of the two
        alerts.push({
          ...base, id: id("r14"), severity: ownerDecides ? "info" : "warning", rule: RED_RULE,
          label: `Draft: 7 and 14 days red${ownerDecides ? `, 30 days ${x(roas30)}` : ""}`,
          issue: `ROAS ${x(roasOf(w7))} over 7 days and ${x(roasOf(w14))} over 14 days, 30 days ${x(roas30)}`,
          change: "Product goes to draft in Shopify (offline, out of the Google feed). Counts as 1 feed change and 1 of today's drafts.",
          why: [ownerDecides ? `${said} But its 30 days are ${x(roas30)}, and Kevin, 9 Dec 2026: "Roas 1.9+ niet draften". So you decide.` : said, ...numbers],
          source: `Shopify orders and Google ad spend, whole days, ${span(input.red7!)} and ${span(input.red14!)}${read ? `, read ${new Date(read).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}` : ""}.`,
          fix: "Draft the product.",
          caveat: ownerDecides ? "Not ticked by itself: the 30-day ROAS is 1.9 or higher." : null,
          ...(ownerDecides ? { optional: true } : {}),
        })
        if (!ownerDecides) continue
      }
    }
    if (p.units_sold >= SELLS_MIN_UNITS && spend >= th && roas30 != null && roas30 < KEVIN_ROAS) {
      alerts.push({
        ...base, id: id("r8"), severity: "warning", rule: "Coach rule", issue: `Sells, but 30-day ROAS under ${KEVIN_ROAS.toFixed(1)}`,
        why: [
          `ROAS 7d ${roas7 != null ? x(roas7) : "—"} · 14d ${roas14 != null ? x(roas14) : "—"} · 30d ${x(roas30)} · all-time ${lifeRoas != null ? x(lifeRoas) : "—"}`,
          `${p.units_sold} sold, ${money(spend, cur)} spend and ${money(p.sales_revenue, cur)} revenue in 30 days`,
        ],
        fix: "Don't draft it (Kevin: not on a beginning store, only when 7 and 14 days are both red). Change the price if possible (a price suggestion shows on the Prices tab when there is one) and/or duplicate it. Use the trend above: dropping = wait, stopped selling = price change.",
        caveat: lifeCaveat,
      })
      continue
    }

    // Review list: 30-day spend >= threshold and 30-day ROAS <= 2.2 (from here on ROAS is 1.9+ or no sale:
    // nothing below is a draft for a product that sells, per Kevin; the optional draft above is the owner's choice).
    const onReview = spend >= th && roas30 != null && roas30 <= 2.2
    // Sold before, nothing in these 30 days: the texts below said "30-day ROAS is 1.9 or higher", which it isn't (audit,
    // 22 Dec 2026). Same rules and same action, only the true numbers; what to do with it is up to the owner.
    const noSale30 = p.units_sold === 0 ? `Sold before (${lifeUnits} since live), 0 sales in the last 30 days on ${money(spend, cur)} ad spend` : null
    const noSaleFix = "Check it yourself: Kevin's \"keep it live\" is for 30-day ROAS 1.9 or higher, and this one sold nothing in the last 30 days."
    if (onReview) {
      const up = roas14 != null && roas7 != null && roas30! < roas14 && roas14 < roas7
      const down = roas14 != null && roas7 != null && roas30! > roas14 && roas14 > roas7
      const trend = `ROAS 30d ${x(roas30)} → 14d ${x(roas14)} → 7d ${x(roas7)}`
      if (up) {
        alerts.push({ ...base, id: id("r6"), severity: "info", rule: "Drafting SOP rule 6", issue: "Low ROAS but improving", why: [trend, `${money(spend, cur)} spend in 30 days`], fix: "Keep it live and re-check next week.", caveat: null })
        continue
      }
      const spend7 = r7?.ad_spend ?? 0
      const spend14 = r14?.ad_spend ?? 0
      // Was a draft rule; with 30d ROAS 1.9+ Kevin keeps it live, so it's a check (review) now
      if ((roas7 != null && roas7 < 2 && spend7 >= 100 * eur) || (roas14 != null && roas14 < 2 && spend14 >= 100 * eur)) {
        const which = roas7 != null && roas7 < 2 && spend7 >= 100 * eur ? `7d ROAS ${x(roas7)} on ${money(spend7, cur)}` : `14d ROAS ${x(roas14)} on ${money(spend14, cur)}`
        alerts.push({ ...base, id: id("r7"), severity: "warning", rule: "Drafting SOP rule 7", issue: noSale30 ? "High spend, no sale in 30 days" : "High spend at low ROAS", why: [...(noSale30 ? [noSale30] : []), which, "Rule: ROAS under 2 with at least €100 spend in that window"], fix: noSale30 ? noSaleFix : "Keep it live (30-day ROAS is 1.9 or higher, Kevin's rule). Watch it: under 1.9 it gets a price change or duplicate, or a draft when 7 and 14 days are both red (Kevin).", caveat: null })
        continue
      }
      if (down) {
        alerts.push({ ...base, id: id("r9"), severity: "warning", rule: "Drafting SOP rule 9", issue: "ROAS is falling", why: [trend], fix: "Raise the price by at least 10%, once, and re-check after 7 days. Don't draft it: the 30-day ROAS is 1.9 or higher (Kevin's rule). Under 1.9 it gets a price change or duplicate, or a draft when 7 and 14 days are both red (Kevin).", caveat: null })
        continue
      }
      const noSale14 = (r14?.units_sold ?? 0) === 0
      const prevSpend = prev?.ad_spend ?? 0
      if (noSale14 && spend7 <= prevSpend) {
        alerts.push({ ...base, id: id("r10"), severity: "warning", rule: "Drafting SOP rule 10", issue: noSale30 ? "Stagnating: no sale in 30 days" : "Stagnating: no sales in 14 days", why: [noSale30 || "0 sales in the last 14 days", `Spend last 7 days ${money(spend7, cur)} vs ${money(prevSpend, cur)} the 7 days before (not rising)`], fix: noSale30 ? noSaleFix : "Check it: no sales in 14 days. Kevin keeps 1.9+ ROAS products live, so don't draft it.", caveat: null })
        continue
      }
    }
  }

  // Rules 2 and 3: every live product by its live date (also those with no spend and no sales at all)
  if (input.live && input.d60 && input.d90) {
    const i60 = index(input.d60)
    const i90 = index(input.d90)
    const now = Date.now()
    for (const l of input.live) {
      const st = storeInfo.get(l.store)
      if (!st || !st.product_level_spend || !l.publishedAt || input.incomplete?.has(l.store)) continue
      const probe: WindowProduct = { product_name: l.title, store: l.store, units_sold: 0, sales_revenue: 0, ad_spend: 0, roas: null, be_roas: null, cogs_usd: null, product_ids: [String(l.id)] }
      const k = key(i30.get(probe) || probe)
      if (alerts.some((a) => a.store === l.store && a.product_ids.includes(String(l.id)) && /\|(r1|r4|r5|r12|r14)$/.test(a.id) && !a.optional)) continue
      const days = Math.floor((now - Date.parse(l.publishedAt)) / DAY)
      const base = { store: l.store, product: (i30.get(probe) || probe).product_name, product_ids: [String(l.id)] }
      const u90 = i90.get(probe)?.units_sold ?? 0
      if (days >= 90 && u90 < 2) {
        alerts.push({ ...base, id: `${k}|r2`, severity: "warning", rule: "Drafting SOP rule 2", issue: "Live 90+ days, under 2 sales", why: [`Live ${days} days`, `${u90} sale${u90 === 1 ? "" : "s"} in the last 90 days (2 needed)`], fix: "Draft the product.", caveat: null })
        continue
      }
      const r60 = i60.get(probe)
      if (days >= 60 && (r60?.units_sold ?? 0) === 0 && (r60?.ad_spend ?? 0) === 0) {
        alerts.push({ ...base, id: `${k}|r3`, severity: "warning", rule: "Drafting SOP rule 3", issue: "Live 60+ days, no spend and no sales", why: [`Live ${days} days`, "No ad spend and no sale in the last 60 days"], fix: "Draft the product.", caveat: null })
      }
    }
  }
  const order: Record<Severity, number> = { critical: 0, warning: 1, info: 2 }
  return alerts.sort((a, b) => order[a.severity] - order[b.severity] || a.store.localeCompare(b.store))
}

// ---- Shared with Product Rules, so both pages always give the same answer ----

// The "done" mark of an alert (saved in the todos table). Stable per alert (store + product + rule):
// once done it stays done, even when the numbers move. Older marks had a hash of the numbers at the
// end; they still count (matched on everything before the last ":").
// A price change marked done covers that price only: the next raise for the same product (a new suggestion, the
// next ladder step) is a new to-do. Owner, 18 Dec 2026 ("these products get pushed to Product Actions to get the
// pricing fixed right?"): 5 W&F 30% COGS raises stayed hidden behind "Done" marks on their 11 Dec raises.
const donePrice = (a: Alert) =>
  (a.apply?.kind === "price" || a.apply?.kind === "ladder") && a.apply.new_price != null ? `|${a.apply.new_price}` : ""
// "Not needed" on the owner's-choice draft (30-day ROAS 1.9+) covers that choice only: when the 30 days fall under 1.9 it is
// a real draft, and that one is a new to-do (31 Dec 2026).
const doneChoice = (a: Alert) => (optionalDraft(a) ? "|optional" : "")
export function alertDoneKey(a: Alert): string {
  return `alert:${a.id.slice(0, 120)}${donePrice(a)}${doneChoice(a)}:done`
}
const doneBase = (k: string) => k.replace(/:[^:]*$/, "")
export function markedDone(a: Alert, doneKeys: Set<string>): boolean {
  if (doneKeys.has(alertDoneKey(a))) return true
  const base = doneBase(alertDoneKey(a))
  let hit = false
  doneKeys.forEach((k) => { if (!hit && k.startsWith("alert:") && doneBase(k) === base) hit = true })
  return hit
}

// Facts from Shopify (the hourly feed check): status per "store|productId"
export type ProductFacts = Record<string, { status: string; since: string | null }>
export type AlertState =
  | { state: "open" }
  | { state: "done"; how: "marked" }
  | { state: "done"; how: "drafted"; status: string; since: string | null }

// Done = the product is no longer live in Shopify (drafted / archived: a fact, closes by itself),
// or someone marked it done. A done alert never goes back to open.
export function alertState(a: Alert, doneKeys: Set<string>, facts: ProductFacts): AlertState {
  const ids = a.product_ids || []
  // "Back live" is about a drafted product: it's done once the product is live again, not because it's a draft
  if (a.id.startsWith("back-live|") || a.id.startsWith("dup-live|")) {
    const st = ids.map((id) => facts[`${a.store}|${id}`]).filter(Boolean)
    if (st.length && st.every((f) => f.status === "active")) return { state: "done", how: "marked" }
    return markedDone(a, doneKeys) ? { state: "done", how: "marked" } : { state: "open" }
  }
  // The price of a draft: being a draft is not what makes it done, its price is (the list is read from Shopify)
  if (a.id.startsWith("draft-price|")) return markedDone(a, doneKeys) ? { state: "done", how: "marked" } : { state: "open" }
  if (ids.length) {
    // One product can have several Shopify numbers (an old listing that was deleted and the one after it): a number the
    // hourly check doesn't know is deleted, it doesn't keep the row open (owner, 23 Dec 2026: a drafted coat stayed)
    const st = ids.map((id) => facts[`${a.store}|${id}`]).filter(Boolean)
    if (st.length && st.every((f) => f.status === "draft" || f.status === "archived")) {
      const since = st.map((f) => f.since).filter(Boolean).sort().pop() || null
      return { state: "done", how: "drafted", status: st[0].status, since }
    }
    // Draft advice for a product that is gone from a store we did read
    if (!st.length && actionOf(a) === "draft" && Object.keys(facts).some((k) => k.startsWith(`${a.store}|`))) return { state: "done", how: "drafted", status: "deleted", since: null }
  }
  if (markedDone(a, doneKeys)) return { state: "done", how: "marked" }
  return { state: "open" }
}

// Alerts whose fix changes the Google feed (drafting): these use up the 15% daily feed room
const DRAFT_RULES = /\|(r1|r2|r3|r5|r12|r13|r14)$/ // r8 (sells, ROAS under 1.9) = price change or duplicate, not a draft (Kevin, 14 Dec 2026)
// The coach's draft the owner decides on himself (r14 at 30-day ROAS 1.9+): listed, never a verdict and never ticked by itself
const optionalDraft = (a: Alert) => !!a.optional && actionOf(a) === "draft"
// Only what's really needed goes into a batch (owner, 11 Dec 2026: "most critical first and not really needed then
// don't put it"). Needed: Google rejections, broken live prices, loses-money raises, drafts, due ladder steps and
// high-priority exact price changes (COGS 70%+, review raise, losing margin). Not needed: "watch", bestseller
// duplicates, plain raise/lower without an exact price, and normal-priority market nudges (under/over market band):
// they stay in the list as optional and never take a place in a batch.
// Small improvements that fill the places the needed fixes leave over (owner, 23 Dec 2026: "if we have room leftover it
// still shows things we can improve till we hit max ... so always full batches till max"): a price that doesn't end in
// …4.95/…9.95 yet, and a missing or copied product type. Always after every needed fix, never past the 15%, and never in
// the places today's new products still need. Unproven sizes (a.optional) stay out: those are ticked by hand.
export const fillsRoom = (a: Alert): boolean => !a.optional && (actionOf(a) === "ptype" || (actionOf(a) === "lower" && a.apply?.rule_id === "price_ending"))
export const batchNeeded = (a: Alert): boolean => {
  const k = actionOf(a)
  if (k === "watch" || a.optional) return false
  if (fillsRoom(a)) return true
  // Owner, 14 Dec 2026 ("fill the room"): bestseller duplicates go in too, but last (tier 8), so they only use the
  // room the needed fixes leave over
  if (k === "duplicate") return true
  // Owner, 12 Dec 2026: "increase our prices based on the usadrop prices, make the batches": every exact price RAISE
  // (from a real USAdrop cost: under market / Kevin's 1.9 line, no sales yet, COGS 70%+, review) goes into the batch.
  // A raise without an exact price stays optional; a price cut only when it's high priority.
  if (k === "raise") return !!a.apply
  if (k === "lower") return !!a.apply && a.severity !== "info"
  return true
}
// Batch order, most critical first (owner, 11 Dec 2026). Within a tier: euros per month at stake.
// 0 Google rejected it (no traffic at all)
// · 2 loses money on every sale · 3 urgent drafts (spend, no sales) · 4 Price Ladder step due · 5 other drafts
// · 6 needed price changes · 7 variant price fixes · 8 bestseller duplicates (leftover room) · 8.6 and 8.7 small
// improvements that fill what is left (price endings, then product types) · 9 optional (not in a batch)
// Owner, 12 Dec 2026 ("fix our product prices via product actions, sale price around 28-32% COGS"): variant fixes come
// AFTER price changes (S&A's 59 variant fixes took the whole 15% and every raise waited). They still have their own
// extra room up to the 20% maximum (planToday), and a raise on the same product covers its variant fix (onePerProduct).
export const batchTier = (a: Alert): number => {
  if (!batchNeeded(a)) return 9
  const k = actionOf(a)
  if (fillsRoom(a)) return k === "ptype" ? 8.7 : 8.6
  if (k === "fix") return 0
  if (k === "republish") return 1 // a product that sells but is offline loses sales every day
  if (k === "stock") return 1.5 // the supplier can't ship it, so every new order of it ends in a refund (21 Dec 2026)
  if (k === "exclude") return 5.4 // the same reason as the next one, without a feed change (31 Dec 2026)
  if (k === "size_out") return 5.5 // after drafts and price ladders, before plain price changes: it only stops ad spend (21 Dec 2026)
  if (k === "variants") return 7
  if (k === "draft_price") return 6.5 // not for sale yet, so after the prices of live products (23 Dec 2026)
  if (k === "sizes" && a.rule === RIGHT_NUMBER) return 2.5 // the customer gets the wrong shoe (19 Dec 2026)
  if (k === "sizes") return 7.5 // after every price fix, before bestseller duplicates (owner, 15 Dec 2026)
  if (k === "chart") return 8.5 // last of all, after bestseller duplicates (owner, 15 Dec 2026); takes no place in the 15%
  if (k === "raise" && a.rule === "Losing money on every sale") return 2
  if (k === "draft") return a.severity === "critical" ? 3 : 5
  if (k === "ladder") return a.rule === LADDER_HELD ? 6 : 4 // held = a normal price fix, it isn't planned by itself
  if (k === "duplicate") return 8
  return 6
}
export const needsFeedChange = (a: Alert) => actionOf(a) !== "watch" && actionOf(a) !== "duplicate" && !NO_PLACE.has(actionOf(a))

// What each alert asks you to do. Draft, fix (Google rejected it) and raise price all change the Google feed,
// so they share each store's daily 15% room; drafts are also capped by the drafts-per-day limit. Watch = no change.
export type ActionKind = "draft" | "fix" | "ladder" | "raise" | "lower" | "variants" | "sizes" | "chart" | "duplicate" | "republish" | "stock" | "size_out" | "exclude" | "draft_price" | "ptype" | "watch"
// Not in the Google feed, so they take no place in the store's 15%: size chart labels (on the product page), the price of a
// draft, and an exclusion (a setting in Google Ads)
export const NO_PLACE: ReadonlySet<ActionKind> = new Set<ActionKind>(["chart", "draft_price", "exclude"])
export const actionOf = (a: Alert): ActionKind =>
  a.id.startsWith("stock|") ? "stock"
  : a.id.startsWith("draft-price|") ? "draft_price"
  : a.id.startsWith("size-out|") ? "size_out"
  : a.id.startsWith("exclude|") ? "exclude"
  : a.id.startsWith("ptype|") ? "ptype"
  : a.id.startsWith("back-live|") || a.id.startsWith("dup-live|") ? "republish"
  : a.id.startsWith("gmc-disapproved") || a.id.startsWith("listing|") ? "fix"
  : a.id.startsWith("ladder|") ? "ladder"
  : a.id.startsWith("dup|") ? "duplicate"
  : a.id.startsWith("variants|") ? "variants"
  : a.id.startsWith("sizes|") ? "sizes"
  : a.id.startsWith("chart|") ? "chart"
  : a.id.startsWith("price-up|") ? "raise"
  : a.id.startsWith("price-down|") ? "lower"
  : DRAFT_RULES.test(a.id) ? "draft" : /\|r9$/.test(a.id) ? "raise" : "watch"
export const ACTION_LABEL: Record<ActionKind, string> = { draft: "Draft", ptype: "Product type", fix: "Fix listing", ladder: "Price ladder step", raise: "Raise price", lower: "Lower price", variants: "Fix variant prices", sizes: "Size format", chart: "Size chart labels", duplicate: "Duplicate", republish: "Back live", stock: "Out of stock", size_out: "Take size offline", exclude: "Exclude from ads", draft_price: "Draft price", watch: "Watch" }

// Price Suggestions (Prices tab) as fixes in the same ranked list. Waiting ones (changed < 7 days ago) are left out.
export interface PriceSuggestionInput {
  product_name: string; store: string; product_ids?: string[]; current_price: number; suggested_price: number; change_pct: number
  rule: string; rule_id: string; reason: string; priority: "high" | "normal" | "low"; cooldown_until: string | null; compare_at_note?: string
  target_price?: number | null; all_steps?: { price: number }[]
  metrics: { roas: number; be_roas: number | null; units_sold: number; ad_spend: number; margin_pct: number | null; cogs_usd?: number | null; cogs_local?: number | null }
}
// Loses money on every sale (owner, 11 Dec 2026, C&C Three-Piece Suit: USAdrop $62.02 vs 54.95 GBP): it sells, but
// less than 15% is left after COGS and fees and the ads don't cover it (ROAS under breakeven). Urgent, so the 7-day
// wait and an active ladder don't hold it back; it goes to the top as a priority raise.
export const losesMoney = (p: PriceSuggestionInput) =>
  p.change_pct > 0 && p.metrics.units_sold > 0 && p.metrics.margin_pct != null && p.metrics.margin_pct < 15 &&
  p.metrics.be_roas != null && p.metrics.roas < p.metrics.be_roas
// "£54.95 → £50.74 (-7.7%) on every variant. Then £46.85 → £43.26 → £39.95, one step every 7 days by itself if orders
// hold. Compare-at £109.95 → £101.95 (50% off, same as now)."
const money2 = (c: string, n: number) => `${c}${Number(n).toFixed(2)}`
function priceChange(c: string, from: number, to: number, steps: { price: number }[] | undefined, ladder: boolean, compareNote?: string) {
  const pct = Math.round(((to - from) / from) * 1000) / 10
  const rest = ladder && steps && steps.length > 1 ? steps.slice(1) : []
  const then = rest.length ? ` Then ${rest.map((x) => money2(c, x.price)).join(" → ")}, one step every 7 days by itself if orders hold.` : ""
  return `${money2(c, from)} → ${money2(c, to)} (${pct > 0 ? "+" : ""}${pct}%) on every variant.${then}${compareNote ? ` ${compareNote}` : ""}`
}
// The price fixes priceAlerts leaves out because the price changed less than 7 days ago: shown as "Waiting" under the
// store's batch with the moment they open (owner, 19 Dec 2026: "i dont see them in product actions"). First one first.
export interface WaitingPrice { store: string; product: string; product_id?: string; ladder?: boolean; up: boolean; change: string; ready: string; why: string }
export function waitingPrices(list: PriceSuggestionInput[], sign: (store: string) => string, nowIso = new Date().toISOString()): WaitingPrice[] {
  return list
    .filter((p) => !losesMoney(p) && p.change_pct !== 0 && !!p.cooldown_until && p.cooldown_until > nowIso)
    .map((p) => ({ store: p.store, product: p.product_name, up: p.change_pct > 0, change: `${money2(sign(p.store), p.current_price)} → ${money2(sign(p.store), p.suggested_price)}`, ready: p.cooldown_until!, why: p.reason }))
    .sort((x, y) => x.ready.localeCompare(y.ready))
}
export function priceAlerts(list: PriceSuggestionInput[], sign: (store: string) => string): Alert[] {
  const now = new Date().toISOString()
  return list.filter((p) => (losesMoney(p) || !(p.cooldown_until && p.cooldown_until > now)) && p.change_pct !== 0).map((p) => {
    const up = p.change_pct > 0
    const c = sign(p.store)
    const waiting = !!(p.cooldown_until && p.cooldown_until > now)
    if (losesMoney(p)) return {
      id: `price-up|${p.store}|${p.product_name}`,
      severity: "critical" as Severity,
      store: p.store,
      product: p.product_name,
      product_ids: p.product_ids || [],
      rule: "Losing money on every sale",
      issue: `Raise price ${c}${p.current_price} → ${c}${p.suggested_price} (+${p.change_pct}%): it loses money on every sale`,
      change: priceChange(c, p.current_price, p.suggested_price, p.all_steps, false, p.compare_at_note),
      why: [
        `Only ${(p.metrics.margin_pct ?? 0).toFixed(0)}% left after COGS and fees: ROAS ${p.metrics.roas.toFixed(2)}x is under break-even ${(p.metrics.be_roas ?? 0).toFixed(1)}x.${waiting ? " Skips the 7-day wait and any Price Ladder." : ""}`,
        `${p.metrics.units_sold} sold · COGS ${c}${(p.metrics.cogs_local ?? 0).toFixed(2)}${p.metrics.cogs_usd ? ` (USAdrop $${p.metrics.cogs_usd.toFixed(2)})` : ""}`,
      ],
      fix: "Check the competitor price, then tick it and click Approve and apply. Can't sell at this price? Pause its ads or draft it. Uses 1 of today's 15%.",
      caveat: null,
      action: { href: "/product-actions?tab=prices", label: "Open in Prices" },
      apply: { kind: "price", old_price: p.current_price, new_price: p.suggested_price, rule_id: p.rule_id, rule: p.rule, target_price: p.target_price ?? null, all_steps: p.all_steps || [], urgent: true },
      numbers: { spend30: p.metrics.ad_spend, revenue30: p.metrics.ad_spend * p.metrics.roas, units30: p.metrics.units_sold, beRoas: p.metrics.be_roas },
    } satisfies Alert
    return {
      id: `price-${up ? "up" : "down"}|${p.store}|${p.product_name}`,
      severity: p.priority === "high" ? "warning" : "info",
      store: p.store,
      product: p.product_name,
      product_ids: p.product_ids || [],
      rule: `Price Suggestions: ${p.rule}`,
      issue: `${up ? "Raise" : "Lower"} price ${c}${p.current_price} → ${c}${p.suggested_price} (${up ? "+" : ""}${p.change_pct}%)`,
      change: priceChange(c, p.current_price, p.suggested_price, p.all_steps, (p.all_steps?.length || 0) > 1 && !!p.target_price, p.compare_at_note),
      why: [p.reason, `ROAS ${p.metrics.roas.toFixed(2)}x${p.metrics.be_roas ? ` · break-even ${p.metrics.be_roas.toFixed(2)}x` : ""}${p.metrics.margin_pct != null ? ` · margin ${p.metrics.margin_pct.toFixed(0)}%` : ""} · ${p.metrics.units_sold} sold`],
      fix: "Tick it, then click Approve and apply. Uses 1 of today's 15%.",
      caveat: null,
      action: { href: "/product-actions?tab=prices", label: "Open in Prices" },
      apply: { kind: "price", old_price: p.current_price, new_price: p.suggested_price, rule_id: p.rule_id, rule: p.rule, target_price: p.target_price ?? null, all_steps: p.all_steps || [], ...(!((p.metrics?.units_sold || 0) > 0) ? { no_sales: true } : {}) },
      numbers: { spend30: p.metrics.ad_spend, revenue30: p.metrics.ad_spend * p.metrics.roas, units30: p.metrics.units_sold, beRoas: p.metrics.be_roas },
    } satisfies Alert
  })
}

// Drafts whose price doesn't fit USAdrop's quote (owner, 23 Dec 2026: "all these ones that are not good yet make them
// automatic get pushed to product actions"), from draft-prices.ts. One change to the quote price; the product stays a
// draft, so it is no feed change and there is nothing to step or to wait for.
export interface DraftPriceInput {
  job_id: number; store: string; product_id: string; title: string; now: number; now_max: number; price: number; compare_at: number | null
  usd: number; pct: number; new_pct: number; label: string; was_live: boolean
}
export function draftPriceAlerts(list: DraftPriceInput[], sign: (store: string) => string): Alert[] {
  return list.map((d) => {
    const c = sign(d.store)
    const sizes = d.now_max - d.now > 0.005
    const from = sizes ? `${money2(c, d.now)} – ${money2(c, d.now_max)}` : money2(c, d.now)
    return {
      id: `draft-price|${d.store}|${d.product_id}`,
      severity: d.label === "too low" ? "warning" : "info",
      store: d.store, product: d.title, product_ids: [d.product_id],
      rule: "Draft: price from USAdrop's quote",
      issue: `Draft price ${from} → ${money2(c, d.price)}`,
      label: `Draft price ${from} → ${money2(c, d.price)}`, // the row says old and new, before it's ticked
      change: `${from} → ${money2(c, d.price)} on every variant. ${d.compare_at ? `Compare-at ${money2(c, d.compare_at)}.` : "No compare-at."} It stays a draft.`,
      why: [
        `USAdrop quoted $${d.usd.toFixed(2)}: COGS is ${d.pct}% now (${d.label}), ${d.new_pct}% at ${money2(c, d.price)}.`,
        "Not live yet: a price change on a draft is no feed change.",
      ],
      fix: "It gets this price by itself within the hour. To do it now: tick it, then Approve and apply. Uses nothing of today's 15%.",
      caveat: null,
      apply: { kind: "draft_price", old_price: d.now, new_price: d.price, compare_at: d.compare_at, job_id: d.job_id, rule: "USAdrop's quote" },
      numbers: { spend30: 0, revenue30: 0, units30: 0, beRoas: null },
    } satisfies Alert
  })
}

// Price Ladder steps that are ready today. They're scheduled, so they get today's feed room before anything else.
// Since 24 Dec 2026 also the steps held because orders dropped 15% or more (owner: "these should automatically be pushed to
// product actions to get to 28-32%"): the morning run still never makes those by itself (Kevin: orders must hold), so they
// waited out of sight. Here the owner decides; the row and the reason say the orders dropped.
export interface LadderInput { id: number; store: string; product_name: string; product_id?: string; current_price: number; next_price: number | null; is_last: boolean; can_advance: boolean; advance_reason: string; status: string; compare_at_note?: string; orders_dropped?: boolean; ready_at?: string | null; by_hand?: string; cogs_pct_current?: number | null; cogs_pct_next?: number | null; cogs_estimated?: boolean }
const LADDER_HELD = "Price Ladder: orders dropped"
export function ladderAlerts(list: LadderInput[], sign: (store: string) => string): Alert[] {
  return list.filter((l) => l.status === "active" && (l.can_advance || l.orders_dropped) && !l.is_last && l.next_price != null).map((l) => ({
    id: `ladder|${l.store}|${l.id}`,
    severity: "warning" as Severity,
    store: l.store,
    product: l.product_name,
    product_ids: l.product_id ? [l.product_id] : [], // a renamed product is still the same one (audit, 22 Dec 2026)
    rule: l.can_advance ? "Price Ladder" : LADDER_HELD,
    issue: `Next ladder step ${sign(l.store)}${l.current_price} → ${sign(l.store)}${l.next_price}${l.can_advance ? "" : ": orders dropped"}`,
    ...(l.can_advance ? {} : { label: "Ladder step, orders dropped" }), // on the row, before it is ticked
    change: `${priceChange(sign(l.store), l.current_price, Number(l.next_price), undefined, false, l.compare_at_note)} Next Price Ladder step.`,
    why: [
      l.can_advance ? l.advance_reason : `${l.advance_reason.replace(/\.? ?Hold this price\.?.*$/, "")}. It doesn't go by itself (Kevin: only when orders hold), so you decide.`,
      ...(!l.cogs_estimated && l.cogs_pct_current != null && l.cogs_pct_next != null ? [`COGS is ${l.cogs_pct_current}% now, ${l.cogs_pct_next}% after this step (target 28-32%).`] : []),
    ],
    fix: l.can_advance && l.by_hand
      ? `Tick it, then Approve and apply. It doesn't go by itself: ${l.by_hand}.`
      : l.can_advance
      ? "Nothing to do: it goes to Shopify by itself at 07:45. To do it now: tick it, then Approve and apply. Uses 1 of today's 15%."
      : "Tick it, then Approve and apply to make this step anyway. Leave it unticked to stay on this price. Uses 1 of today's 15%.",
    caveat: null,
    action: { href: "/price-ladder", label: "Open Price Ladder" },
    apply: { kind: "ladder" as const, ladder_id: l.id, old_price: l.current_price, new_price: l.next_price ?? undefined },
  }))
}

// Ladders still in their 7 days: under Waiting, with the next price and the morning it goes (owner, 24 Dec 2026)
export function waitingLadders(list: LadderInput[], sign: (store: string) => string, nowIso = new Date().toISOString()): WaitingPrice[] {
  return list
    .filter((l) => l.status === "active" && !l.can_advance && !l.is_last && l.next_price != null && !!l.ready_at && l.ready_at > nowIso)
    .map((l) => ({
      store: l.store, product: l.product_name, ...(l.product_id ? { product_id: l.product_id } : {}), ladder: true, up: Number(l.next_price) > l.current_price,
      change: `${money2(sign(l.store), l.current_price)} → ${money2(sign(l.store), Number(l.next_price))}`, ready: l.ready_at!,
      why: l.by_hand
        ? `Next Price Ladder step. It comes in To apply after this wait and doesn't go by itself: ${l.by_hand}.`
        : "Next Price Ladder step. It goes to Shopify by itself at 07:45 if orders held; if they dropped 15% or more it comes in To apply.",
    }))
    .sort((x, y) => x.ready.localeCompare(y.ready))
}

// Bestseller duplicates (coach Kevin, 10 Dec 2026): top 10 sellers per Google store, copied into a new product at
// ~30% COGS with a new title and description. Made as a draft, so it uses no feed room until it is published.
export interface DuplicateInput { product_name: string; store: string; units_sold: number; current_price: number; cogs_local: number; cogs_pct_now: number; duplicate_price: number; rank: number }
export function duplicateAlerts(list: DuplicateInput[], sign: (store: string) => string): Alert[] {
  return list.map((d) => {
    const c = sign(d.store)
    return {
      id: `dup|${d.store}|${d.product_name}`,
      severity: "info",
      store: d.store,
      product: d.product_name,
      product_ids: [],
      rule: "Bestseller duplicate (Kevin)",
      issue: `Copy at ${c}${d.duplicate_price} (~30% COGS) next to the original at ${c}${d.current_price}`,
      why: [
        `#${d.rank} bestseller in ${d.store}: ${d.units_sold} sold in 30 days. COGS is ${d.cogs_pct_now}% of today's price.`,
        `Kevin: duplicate your top 10 bestsellers at a higher price (28–30% COGS) with a slightly different title and description; those often pick up too.`,
      ],
      fix: `Tick it and click the store's Approve and apply: a new product is made and put LIVE (every sales channel, read back) at ${c}${d.duplicate_price}, with a new title and description from your GMC SEO prompt and the same photos. A side and a back view are added too: by Higgsfield when it has credits, otherwise by ChatGPT (OpenAI) when its key is set; skipped if neither. The original stays as it is. It takes 1 place in today's 15% batch; connect it in USAdrop before you publish it.`,
      caveat: "Kevin: no issue for GMC. New photos are optional. It goes live right away (owner, 16 Dec 2026): check any AI photo (Higgsfield or ChatGPT) on it and delete it if it doesn't show the product exactly as it ships.",
      apply: { kind: "duplicate" as const, old_price: d.current_price, new_price: d.duplicate_price, rule: "Bestseller duplicate" },
    } satisfies Alert
  })
}

// Bestseller duplicates made as drafts before 16 Dec 2026 (owner: "they should've been put live ... put it in product
// actions"): one "Put live" item each until it is live. Since 16 Dec an approved duplicate goes live by itself.
// A copy without a real title (the "**" one) is left out: it would be disapproved in the feed.
export function duplicateLiveAlerts(changes: DraftedChange[], liveIds: Set<string>, loadedStores: Set<string>): Alert[] {
  const made = changes.filter((c) => /^Bestseller duplicate made \(draft/.test(c.reason))
  const done = new Set(changes.filter((c) => c.kind === "publish" && /duplicate put live/i.test(c.reason)).map((c) => `${c.store}|${c.product_id}`))
  return made
    .filter((c) => loadedStores.has(c.store) && !liveIds.has(`${c.store}|${c.product_id}`) && !done.has(`${c.store}|${c.product_id}`) && /[a-z]{3}/i.test(c.product || ""))
    .map((c) => ({
      id: `dup-live|${c.store}|${c.product_id}`,
      severity: "warning" as Severity,
      store: c.store,
      product: c.product,
      product_ids: [c.product_id],
      rule: "Bestseller duplicate (Kevin)",
      issue: "Duplicate is still a draft: put it live",
      why: [`Made as a draft on ${c.at.slice(0, 10)} in Product Actions. Since 16 Dec 2026 an approved duplicate goes live by itself (owner).`],
      fix: "Tick it and click the store's Approve and apply: status active and every sales channel (Online Store, Google & YouTube…), read back from Shopify. Takes a place in today's 15% batch.",
      caveat: "Only drafts: a copy that is already live or was deleted is skipped. Check any AI photo in it first.",
      apply: { kind: "republish" as const, dup_live: true, rule: "Bestseller duplicate: put live" },
    } satisfies Alert))
}

// A logged Product Actions change (drafts, publishes, prices)
export interface DraftedChange { at: string; store: string; product: string; product_id: string; kind: string; reason: string; by: string; old_value?: string | null; new_value?: string | null }

// "Back live" (owner, 18 Dec 2026: "he said to not draft it ... undo that rule drafting under roas 1.9. push those
// products live again to product actions"). Kevin (Slack, 14 Dec 2026, on products with sales under ROAS 1.9): "Ik zou
// die op beginnende stores niet draften / En je kan duplicaten / En of prijs aanpassen mits mogelijk". A Google product
// whose last status change is a draft by one of the old ROAS 1.9 rules (Kevin's 9 Dec "Coach rule", the owner's
// "under 3 sales", or a season-over draft the Seasons page no longer backs) and that still sells (1+ sale in 30 days)
// gets a "Back live" fix: the 30% COGS price first when there is one, then live again. It reaches Shopify only through
// Approve and apply, within the feed limit. Never when today's rules would draft it anyway (draftNow), never one that was
// drafted for 7 and 14 days red (r14, 31 Dec 2026: a rule that still counts, not one of the old ones), and never a product
// drafted by hand in Shopify (owner, 14 Dec 2026: "if i manually put it in draft dont turn it live again").
const ROAS_RULE_DRAFT = /coach rule|under 3 sales|roas too low|roas under 1\.9/i
const NEVER_BACK_LIVE = new Set(["11459633185110"]) // S&A Women's Chicken Print Pajama Set: drafted by the owner (14 Dec)
export function backLiveAlerts(
  changes: DraftedChange[], d30: WindowProduct[], suggestions: PriceSuggestionInput[], sign: (store: string) => string,
  opt: { season?: (store: string, title: string) => SeasonHint | null; draftNow?: Set<string>; now?: string } = {},
): Alert[] {
  const GOOGLE = new Set(["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"])
  const last = new Map<string, DraftedChange>()
  for (const c of changes) {
    if ((c.kind !== "draft" && c.kind !== "publish") || !c.product_id) continue
    const k = `${c.store}|${c.product_id}`
    const b = last.get(k)
    if (!b || c.at > b.at) last.set(k, c)
  }
  const nowIso = opt.now || new Date().toISOString()
  const out: Alert[] = []
  for (const c of Array.from(last.values())) {
    if (c.kind !== "draft" || !GOOGLE.has(c.store) || NEVER_BACK_LIVE.has(c.product_id)) continue
    if (/outside dashboard/i.test(c.by || "") || /changed in shopify|hourly check|by hand/i.test(c.reason || "")) continue
    const reason = c.reason || ""
    if (reason.includes(RED_RULE)) continue // it has "coach rule" in its name too
    const seasonDraft = /season over/i.test(reason)
    if (!seasonDraft && !ROAS_RULE_DRAFT.test(reason)) continue
    const p = d30.find((x) => x.store === c.store && (x.product_ids || []).includes(c.product_id))
      || d30.find((x) => x.store === c.store && x.product_name.toLowerCase() === (c.product || "").toLowerCase())
    if (!p || !(p.units_sold >= SELLS_MIN_UNITS)) continue // no sale in 30 days: not a seller, stays a draft
    if (seasonDraft && seasonOver(opt.season?.(c.store, p.product_name))) continue // its season is still over (Kevin)
    if (opt.draftNow?.has(`${c.store}|${c.product_id}`)) continue // today's rules (SOP hard rules) would draft it again
    const s = suggestions.find((x) => x.store === c.store && x.product_name.toLowerCase() === p.product_name.toLowerCase() && x.suggested_price > x.current_price && /^cogs/.test(x.rule_id) && !(x.cooldown_until && x.cooldown_until > nowIso))
    const to = s ? s.target_price ?? s.suggested_price : 0 // still a draft: the whole way at once, no ladder steps (24 Dec 2026)
    const cur = sign(c.store)
    const day = c.at.slice(0, 10)
    const roas = p.roas != null ? p.roas.toFixed(2) : "–"
    const was = reason.replace(/^Product Actions:\s*/i, "").replace(/^Owner:\s*/i, "")
    out.push({
      id: `back-live|${c.store}|${c.product_id}`,
      severity: (p.roas ?? 0) >= KEVIN_ROAS ? "critical" : "warning",
      store: c.store,
      product: p.product_name,
      product_ids: [c.product_id],
      rule: "Drafted while selling (Kevin)",
      issue: s ? `Back live at ${cur}${to} (28-32% COGS): drafted ${day}, sold ${p.units_sold} in 30 days` : `Back live: drafted ${day}, sold ${p.units_sold} in 30 days`,
      why: [
        `${p.units_sold} sold in the last 30 days, ROAS ${roas}. Drafted ${day}: ${was}.`,
        "Kevin (14 Dec): \"Ik zou die op beginnende stores niet draften\". A product that sells gets a price change and/or a duplicate instead.",
      ],
      fix: s
        ? `Tick it and click Approve and apply: every variant goes to ${cur}${to} first (28-32% COGS, compare-at moves with it), then the product goes live again. You can also duplicate it (Kevin).`
        : "Tick it and click Approve and apply: the product goes live again. With a USAdrop price it gets the 28-32% COGS price first; without one the price stays as it is. You can also duplicate it (Kevin).",
      caveat: null,
      apply: s ? { kind: "republish", old_price: s.current_price, new_price: to, rule_id: s.rule_id, rule: s.rule } : { kind: "republish" },
    })
  }
  return out
}
// One action per product: drafting beats fixing or repricing it (no point fixing a product that goes offline),
// fixing a rejection beats a price raise. Returns the alerts to keep, in the order given.
// The draft the owner decides on himself (r14 at 30-day ROAS 1.9+) stands next to the product's own fix: it never hides one
// (only a "keep an eye on it" line), and only a real draft hides it (31 Dec 2026).
export function onePerProduct(open: Alert[]): { keep: Alert[]; covered: Map<string, string> } {
  // A live product with mixed variant prices (or over 70% off) is fixed first: the live store check says the last
  // change didn't fully land, so a "raise" or "lower" for it waits (owner, 11 Dec 2026: half-changed products hid as done)
  const order: Record<ActionKind, number> = { draft: 0, stock: 0.25, draft_price: 0.4, republish: 0.5, fix: 1, variants: 1.5, ladder: 2, raise: 3, lower: 3, exclude: 3.4, size_out: 3.5, sizes: 4, chart: 4.5, ptype: 4.7, duplicate: 6, watch: 5 }
  const pk = (a: Alert) => (a.product ? `${a.store}|${(a.product_ids[0] || a.product).toLowerCase()}` : a.id)
  const pkTitle = (a: Alert) => (a.product ? `${a.store}|${a.product.toLowerCase()}` : a.id)
  // An exact price raise sets EVERY variant to the same new price, compare-at moving with it (max 70% off: lib/product-apply
  // setPrice), so it fixes mixed variant prices too. On a product that has both, the raise goes first (owner, 12 Dec 2026:
  // "fix our product prices, sale price around 28-32% COGS": S&A had 0 raises because 59 variant fixes took every place).
  const mixed = new Set(open.filter((x) => actionOf(x) === "variants").flatMap((x) => [pk(x), pkTitle(x)]))
  const exactRaiseOnMixed = (x: Alert) => actionOf(x) === "raise" && !!x.apply && (mixed.has(pk(x)) || mixed.has(pkTitle(x)))
  // A product that loses money on every sale is raised before its slow ladder step (owner, 11 Dec 2026)
  const rank = (x: Alert) => (optionalDraft(x) ? 4.9 : exactRaiseOnMixed(x) ? 1.4 : actionOf(x) === "raise" && x.rule === "Losing money on every sale" ? 1.8 : x.rule === RIGHT_NUMBER && !x.optional ? 1.6 : order[actionOf(x)])
  const best = new Map<string, Alert>()
  for (const a of open) {
    if (actionOf(a) === "duplicate" || actionOf(a) === "exclude") continue // a copy is a new product: it never clashes with a change to the original
    for (const k of [pk(a), pkTitle(a)]) {
      const b = best.get(k)
      // Same kind: a price suggestion (exact new price, can be applied in one go) beats a plain "raise 10%" alert
      const exact = (x: Alert) => (x.apply ? 0 : 1)
      if (!b || rank(a) < rank(b) || (rank(a) === rank(b) && exact(a) < exact(b))) best.set(k, a)
    }
  }
  const covered = new Map<string, string>()
  const keep = open.filter((a) => {
    if (actionOf(a) === "duplicate") return true
    // Excluding happens in Google Ads, next to a price or listing fix in Shopify. Only a fix that ends the ads itself covers
    // it: the draft of the product, or these same sizes going offline
    if (actionOf(a) === "exclude") {
      const sizes = (a.apply?.item_ids || []).map((x) => x.split("_").pop() || "")
      const winner = [best.get(pk(a)), best.get(pkTitle(a))].find((b) => b && actionOf(b) === "draft" && !b.optional)
        || open.find((b) => actionOf(b) === "size_out" && pk(b) === pk(a) && sizes.every((v) => b.apply?.stock?.variant_ids?.map(String).includes(v)))
      if (winner) covered.set(a.id, `${ACTION_LABEL[actionOf(winner)]} covers this: ${winner.issue}`)
      return !winner
    }
    if (optionalDraft(a)) {
      const winner = [best.get(pk(a)), best.get(pkTitle(a))].find((b) => b && actionOf(b) === "draft" && !b.optional)
      if (winner) covered.set(a.id, `Draft covers this: ${winner.issue}`)
      return !winner
    }
    // Same product twice (e.g. a "ROAS is falling" raise and a price suggestion): the higher-ranked one stays
    const winner = [best.get(pk(a)), best.get(pkTitle(a))].find((b) => b && b.id !== a.id && (rank(b) < rank(a) || (rank(b) === rank(a) && (b.apply ? 0 : 1) <= (a.apply ? 0 : 1))))
    if (winner) { covered.set(a.id, `${ACTION_LABEL[actionOf(winner)]} covers this: ${winner.issue}`); return false }
    return true
  })
  return { keep, covered }
}

// Today's batch: walk the ranked list (highest euros at stake first) and give each feed-changing action a slot
// in its store's 15% room for today; drafts also need a free draft slot. The rest waits until tomorrow.
export type Room = { left: number; draftsLeft: number; limit: number; used: number; pct: number; hard?: number; hardLeft?: number }
// One-day override (owner, 11 Dec 2026): today's batch is 30 changes per store, "Fix variant prices" first, so the
// mixed variant prices ($49.95 / $89.95) get fixed; then more variant fixes up to the 20% maximum ("add more"). Other days: the normal 15% room. Remove after the day has passed.
export const BATCH_OVERRIDE: { day: string; perStore: number } = { day: "2026-12-11", perStore: 30 }
export const batchOverrideToday = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()) === BATCH_OVERRIDE.day

// changed = the product changed in Shopify today already: the 15% counts a product once a day, so another fix on it takes no
// place. keep = places per store that today's new products still need (each one put live is 1 change): the small
// improvements leave those free (owner, 23 Dec 2026: "product launching 1 product counts as 1 change also").
export type PlanOpts = { changed?: (a: Alert) => boolean; keep?: Record<string, number> }
export function planToday(open: Alert[], room: Record<string, Room | undefined>, appliedToday: (store: string) => number = () => 0, opts: PlanOpts = {}): Map<string, "today" | "tomorrow"> {
  const out = new Map<string, "today" | "tomorrow">()
  const left: Record<string, number> = {}
  const drafts: Record<string, number> = {}
  const extra: Record<string, number> = {}
  // The list comes in the owner's order (GMC fixes, urgent drafts, ladder steps, drafts, prices), so walk it as given
  for (const a of open) {
    const kind = actionOf(a)
    if (kind === "watch") continue
    // Size chart labels sit on the product page (metaobject / metafield), not in the Google feed, so they never take
    // a place: all of them, today (owner, 19 Dec 2026: "in the sizechart doesn't count as feed change so do for all
    // stores"; replaces "fill the room left" of 18 Dec). Size format renames the variants, which Google reads, so it
    // is a feed change like the others.
    // The price of a draft isn't in the feed either (23 Dec 2026)
    if (NO_PLACE.has(kind)) { out.set(a.id, "today"); continue }
    // Duplicates are made as drafts, but they still take a place in the store's 15% batch (owner, 10 Dec 2026:
    // the whole batch stays within 15%); they come last, so they only get in when there is room left
    const r = room[a.store]
    const fill = fillsRoom(a)
    if (!r || !r.limit) { if (fill) out.set(a.id, "tomorrow"); continue } // not a Google store, or the limit isn't known yet
    if (left[a.store] === undefined) { left[a.store] = Math.max(0, batchOverrideToday() ? Math.min(r.left, Math.max(0, BATCH_OVERRIDE.perStore - Math.max(r.used, appliedToday(a.store)))) : r.left); drafts[a.store] = r.draftsLeft }
    // Today only (owner, 11 Dec 2026: "add more", 112 products still had mixed variant prices): after the 30, "Fix
    // variant prices" may use the rest of the 20% maximum. Other kinds stay within the normal room.
    // Every day until they're all fixed (owner, 11 Dec 2026): variant fixes may also use the room up to the 20% maximum
    if (extra[a.store] === undefined) extra[a.store] = Math.max(0, (r.hardLeft ?? r.left) - left[a.store])
    if (kind !== "duplicate" && opts.changed?.(a) && (kind !== "draft" || drafts[a.store] > 0)) { out.set(a.id, "today"); if (kind === "draft") drafts[a.store]--; continue }
    const fits = left[a.store] > (fill ? opts.keep?.[a.store] || 0 : 0) && (kind !== "draft" || drafts[a.store] > 0)
    if (fits) { out.set(a.id, "today"); left[a.store]--; if (kind === "draft") drafts[a.store]-- }
    // Owner, 15 Dec 2026 ("add them to today's batch, we have room left over"): competitor price raises may also use
    // the room up to the 20% maximum
    // Owner, 16 Dec 2026 ("put them in Product Actions for today ... do this direct"): a bestseller duplicate that is
    // still a draft goes into TODAY's batch, using the room up to the 20% maximum when the 15% is full
    // A colour the supplier can't ship goes today too, up to the 20% maximum (21 Dec 2026)
    else if ((kind === "variants" || kind === "stock" || (kind === "raise" && a.apply?.rule_id === "competitor_price") || a.id.startsWith("dup-live|")) && extra[a.store] > 0) { out.set(a.id, "today"); extra[a.store]-- }
    else out.set(a.id, "tomorrow")
  }
  return out
}

// The room with today's newest changes in it. A page hears of a change a few seconds before the room is read again, and
// without this the batch would shortly offer more than fits (the same count as the feed bar: one per product per day).
export function roomNow(room: Record<string, Room | undefined>, changed: Record<string, { product_id: string }[]>): Record<string, Room | undefined> {
  return Object.fromEntries(Object.entries(room).map(([store, r]) => {
    const n = new Set((changed[store] || []).map((c) => c.product_id)).size
    if (!r || !r.limit || n <= r.used) return [store, r]
    return [store, { ...r, used: n, left: Math.max(0, r.limit - n), ...(r.hard ? { hardLeft: Math.max(0, r.hard - n) } : {}) }]
  }))
}

// How full a store's day is: places taken by fixes, places kept for new products, and what is still free
export function batchPlaces(today: Alert[], left: number, keep: number, changed: (a: Alert) => boolean): { fixes: number; launches: number; free: number } {
  const fixes = today.filter((a) => !NO_PLACE.has(actionOf(a)) && actionOf(a) !== "watch" && (actionOf(a) === "duplicate" || !changed(a))).length
  const launches = Math.min(keep, Math.max(0, left - fixes))
  return { fixes, launches, free: Math.max(0, left - fixes - launches) }
}

export type ProductVerdict = "scale" | "live" | "review" | "draft" | "new"
export type ProductStatus = { verdict: ProductVerdict; rule: string; alert: Alert | null }

// Status per product (key "store|product"), from the same alerts as Product Alerts:
// SOP rules 1, 2, 3, 4, 5, a seller whose season is over and 7 and 14 days red (30-day ROAS under 1.9) = Draft · Kevin's rule (sells, €30+ spend, 30-day ROAS under 1.9: price change or duplicate) and rules 6, 7, 9, 10 = Review
// (Kevin keeps 30-day ROAS 1.9+ live) · no alert = rule 11 / Live / Scale / New.
export function productStatuses(input: AlertInput, alerts: Alert[]): Map<string, ProductStatus> {
  const byProduct = new Map<string, Alert>()
  for (const a of alerts) {
    if (!a.product) continue
    const k = `${a.store}|${a.product}`
    const b = byProduct.get(k)
    // The owner's-choice draft goes before a "keep an eye on it" line of the same product, as in To do (onePerProduct)
    if (!b || (optionalDraft(a) && actionOf(b) === "watch")) byProduct.set(k, a)
  }
  const DRAFT = new Set(["r1", "r2", "r3", "r5", "r12", "r13", "r14"]) // r13 = season over, r14 = 7 and 14 days red (Kevin): a draft in To do too
  const storeInfo = new Map(input.stores.map((s) => [s.store, s]))
  const out = new Map<string, ProductStatus>()
  for (const p of input.d30) {
    const k = key(p)
    const a = byProduct.get(k) || null
    if (a) {
      const code = a.id.split("|").pop() || ""
      out.set(k, { verdict: DRAFT.has(code) && !a.optional ? "draft" : "review", rule: `${a.rule.replace("Drafting SOP", "SOP")}: ${a.issue}`, alert: a })
      continue
    }
    if (input.incomplete?.has(p.store)) { out.set(k, { verdict: "live", rule: "Waiting for all sales and ad spend", alert: null }); continue }
    const st = storeInfo.get(p.store)
    const spend = p.ad_spend
    const roas30 = p.roas ?? (spend && spend > 0 ? p.sales_revenue / spend : null)
    if (!st || !st.product_level_spend || spend == null) {
      // No product-level ad spend for this store (e.g. Meta): judge on sales and breakeven only
      if (p.units_sold === 0) out.set(k, { verdict: "new", rule: "No sales yet", alert: null })
      else if (p.be_roas != null && p.roas != null && p.roas < p.be_roas) out.set(k, { verdict: "review", rule: "Below breakeven (whole store)", alert: null })
      else out.set(k, { verdict: "live", rule: "Active product", alert: null })
      continue
    }
    const th = st.spend_threshold
    if (spend < 1 && p.units_sold === 0) out.set(k, { verdict: "new", rule: "No spend, no sales", alert: null })
    else if (spend >= th && roas30 != null && roas30 <= 2.2) out.set(k, { verdict: "review", rule: "SOP rule 11: keep, check again next week", alert: null })
    else if (spend >= th && roas30 != null && roas30 > 2.2 && p.units_sold >= 3) out.set(k, { verdict: "scale", rule: `ROAS ${x(roas30)}: can scale`, alert: null })
    else if (p.units_sold > 0 && spend < 1) out.set(k, { verdict: "live", rule: "Selling (no ad spend found)", alert: null })
    else out.set(k, { verdict: "live", rule: "Active product", alert: null })
  }
  return out
}

// The supplier says a colour (or one variant) is out of stock and Shopify still sells it (/api/supplier-stock,
// supplier-stock.ts). Owner, 21 Dec 2026: "this color blue should then be drafted and be put in product actions".
// Since 24 Dec 2026 they turn off by themselves (stock-auto.ts); one that is still here says when it goes or why it can't.
export interface StockInput {
  store: string; product_id: string; title: string; scope: "colour" | "variant"; option: string | null; value: string
  variants: string[]; all: boolean; said: string; source: string; at: string; other_store?: string
  auto?: string // "It turns off by itself within about 15 minutes…", or why it didn't
}
export function stockAlerts(list: StockInput[]): Alert[] {
  return list.map((s) => {
    const whole = s.value === "whole product"
    const what = whole ? "it (every variant)" : s.scope === "colour" ? `${s.value} (every size)` : s.value
    return {
      id: `stock|${s.store}|${s.product_id}|${s.value}`,
      severity: "critical" as Severity,
      store: s.store,
      product: s.title,
      product_ids: [s.product_id],
      rule: "Supplier: out of stock",
      label: whole ? "Turn off every variant" : `Turn off ${s.value}`,
      issue: `Supplier can't ship ${what}: still on sale here`,
      why: [`Supplier: "${s.said}" (${s.source}${s.other_store ? `, about the ${s.other_store} order: same product here` : ""})`, `Still on sale: ${s.variants.join(", ")}`],
      fix: `${s.auto ? `${s.auto} ` : ""}To do it now: tick it and click the store's Approve and apply. Read back from Shopify. 1 feed change.`,
      caveat: `The supplier hears it in Slack and is asked again after 7 days. A yes turns it on again by itself.${s.all ? " Nothing else of this product is on sale: it stays live and shows sold out." : ""}`,
      change: `"Continue selling when out of stock" goes off for ${what}: ${s.variants.length === 1 ? "that variant shows" : `those ${s.variants.length} variants show`} sold out${s.all ? "" : ", the rest stays on sale"}`,
      apply: { kind: "stock_offline" as const, rule: "Supplier: out of stock", stock: { scope: s.scope, option: s.option, value: s.value, all: s.all } },
    } satisfies Alert
  })
}

// Sizes / colours the Drafting SOP takes out on their own (Insights page, /api/insights?view=sizes; owner, 21 Dec 2026:
// "also make a own version of [Adgain]"): €30+ ad spend since live and ROAS since live under 0.7, still on sale.
// Approve and apply shows them sold out (takeOffline), the rest of the product stays live.
export function sizeOutAlerts(list: SizeOutInput[]): Alert[] {
  return list.map((s) => {
    const SIZE_OUT_SPEND_EUR = s.spend_min_eur, SIZE_OUT_ROAS = s.roas_under // the SOP's numbers, as the server checked them
    const names = s.variants.map((v) => v.title)
    const spend = Math.round(s.variants.reduce((n, v) => n + v.spend_eur, 0))
    return {
      id: `size-out|${s.store}|${s.product_id}|${s.variants.map((v) => v.id).sort().join(",")}`,
      severity: "warning" as Severity,
      store: s.store,
      product: s.title,
      product_ids: [s.product_id],
      rule: "Drafting SOP: size or colour",
      label: s.all ? "Draft: no size sells" : `Take ${names.length === 1 ? names[0] : `${names.length} sizes`} offline`,
      issue: `${names.join(", ")}: €30+ ad spend since live, ROAS under ${SIZE_OUT_ROAS}`,
      why: [
        `Drafting SOP: a size or colour with €${SIZE_OUT_SPEND_EUR}+ ad spend and ROAS under ${SIZE_OUT_ROAS} since live goes offline on its own`,
        ...s.variants.map((v) => `${v.title}: €${Math.round(v.spend_eur)} ad spend, ROAS ${v.roas.toFixed(2)} (since ${s.from})`),
      ],
      fix: "Tick it and click the store's Approve and apply. Read back from Shopify. 1 feed change.",
      caveat: s.all ? "These are all the sizes still on sale, so the whole product goes to draft." : "To sell it again: in Shopify, turn off Track quantity on these variants.",
      change: s.all ? "Draft the product: no size on sale earns its ad spend back" : `${names.join(", ")} show${names.length === 1 ? "s" : ""} sold out, the rest stays on sale`,
      numbers: { spend30: spend, revenue30: 0, units30: 0, beRoas: null },
      apply: { kind: "stock_offline" as const, rule: "Drafting SOP: size or colour", stock: { scope: "variant" as const, option: null, value: names.join(", "), all: s.all, variant_ids: s.variants.map((v) => v.id), reason: `Drafting SOP size check: ${names.join(", ")} (€${SIZE_OUT_SPEND_EUR}+ spend, ROAS under ${SIZE_OUT_ROAS} since live)` } },
    } satisfies Alert
  })
}

// The Exclude list of Google Ads Scaling (SOP 5) in Product Actions (owner, 31 Dec 2026). One line per product; Approve and
// apply excludes exactly these sizes in Google Ads, the product stays for sale. The SOP spares what "is selling
// profitably" and says to cross-check in Shopify: a product whose sales in Shopify reach the target ROAS as a whole is
// listed under Optional, so it is never ticked by itself. The same when that check can't be made: "only act based on data".
// Every line says which rule, the numbers of each size, and where and when they were read ("show exact why and where it
// came from"). sales = the days of d30, the whole product's numbers.
export function excludeAlerts(list: ExcludeInput[], d30: WindowProduct[], stores: { store: string; currency: string }[], sales: { from: string; to: string }): Alert[] {
  const byId = new Map(d30.flatMap((p) => p.product_ids.map((id) => [`${p.store}|${id}`, p] as const)))
  const eur = (n: number) => `€${n.toFixed(2)}`
  const many = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
  const day = (iso: string, time = false) => new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).toLocaleString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}) })
  return list.map((e) => {
    const p = byId.get(`${e.store}|${e.product_id}`), l = e.limits
    const roas = p ? p.roas ?? (p.ad_spend ? p.sales_revenue / p.ad_spend : null) : null
    const unread = !p || (p.units_sold > 0 && roas == null)
    const sells = !unread && p.units_sold > 0 && roas != null && roas >= l.profit
    const n = e.items.length, sizes = many(n, "size")
    const sum = (f: (x: ExcludeInput["items"][number]) => number) => e.items.reduce((t, x) => t + f(x), 0)
    const spend = sum((x) => x.spend), value = sum((x) => x.value), clicks = sum((x) => x.clicks)
    const names = e.items.map((x) => x.name || x.id)
    const cur = stores.find((s) => s.store === e.store)?.currency || ""
    const RULE = {
      cpc: `a click costs more than ${eur(l.cpc)} ($1.50) after ${eur(l.cpcSpend)} ($5) spent, and ROAS is under ${l.profit}`,
      roas: `${eur(l.spend)} ($25) or more spent, and ROAS is under ${l.roas}`,
      sales: `${eur(l.spend)} ($25) or more spent, and the product had no sale in Shopify`,
    }
    const back = value > 0 ? `ROAS ${(value / spend).toFixed(2)}` : "0 sales"
    return {
      id: `exclude|${e.store}|${e.product_id}|${n}|${e.items.map((x) => x.id.split("_").pop()).sort().join(",")}`,
      severity: sells || unread ? "info" : "warning",
      store: e.store,
      product: p?.product_name || e.title,
      product_ids: [e.product_id],
      rule: "Google Ads SOP 5",
      label: `Exclude ${sizes} · €${Math.round(spend)} on ${many(clicks, "click")}, ${back}`,
      issue: `${sizes} waste${n === 1 ? "s" : ""} ad spend: ${eur(spend)} on ${many(clicks, "click")}, ${back}${sells ? `, but the product sells well (ROAS ${x(roas)})` : ""}`,
      change: `Google Ads stops showing ${names.slice(0, 6).join(", ")}${n > 6 ? ` and ${n - 6} more` : ""}. The product stays live and for sale in every size.`,
      why: [
        `Google Ads SOP 5: ${(["roas", "cpc", "sales"] as const).filter((r) => e.items.some((x) => x.rule === r)).map((r) => RULE[r]).join("; or ")}.`,
        ...e.items.map((x, i) => `${names[i]}: ${eur(x.spend)} on ${many(x.clicks, "click")}${x.clicks ? ` = ${eur(x.spend / x.clicks)} a click` : ""}, ${x.value > 0 ? `${many(x.sales, "sale")} worth ${eur(x.value)}, ROAS ${(x.value / x.spend).toFixed(2)}` : "0 sales"}`),
        !p ? "Whole product: its sales weren't found"
          : `Whole product: ${p.units_sold} sold in Shopify for ${money(p.sales_revenue, cur)}${p.ad_spend != null ? ` on ${money(p.ad_spend, cur)} ad spend` : ""}, ROAS ${roas != null ? roas.toFixed(2) : "not known"} (the SOP spares it from ${l.profit})`,
      ],
      source: `Sizes: Google Ads of this store, ${day(e.from)} to ${day(e.to)}, read ${day(e.read_at, true)}. Whole product: Shopify orders and Google ad spend, ${day(sales.from)} to ${day(sales.to)}.`,
      action: { href: "/google-scaling", label: "See it in Google Ads Scaling →" },
      fix: "Tick it and click the store's Approve and apply. Read back from Google Ads. Uses nothing of today's 15%.",
      caveat: sells ? `Not ticked by itself: the whole product earns ${x(roas)}, and the SOP spares it from ${l.profit}.`
        : unread ? "Not ticked by itself: the sales of the whole product couldn't be checked."
        : "The SOP excludes every 2 days, because Google's sales come in late. To undo it: remove the exclusion in Google Ads.",
      ...(sells || unread ? { optional: true } : {}),
      numbers: { spend30: Math.round(spend), revenue30: 0, units30: 0, beRoas: null },
      apply: { kind: "exclude" as const, rule: "Google Ads SOP 5", item_ids: e.items.map((x) => x.id) },
    } satisfies Alert
  })
}
