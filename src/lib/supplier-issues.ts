// USAdrop Issues: shared types and lists (page + API). Table from supabase/supplier-issues.sql.
import { materialsIn } from "./title-materials"
import type { Changes } from "./listing-materials"
import { chartRead, goesDown, listed, matchSizes } from "./issue-chart"

export const ISSUE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"] as const
export const ISSUE_DOMAINS: Record<string, string> = {
  "Walsh & Farley": "walshandfarley.com",
  "Carter & Collins": "carterandcollins.com",
  "Susan & Allen": "susanandallen.com",
  "Helen Downey": "maeveandshelby.com",
}
export const PROBLEMS = ["Colour difference", "Different style", "Size", "Material / quality", "Out of stock", "Other"] as const
export type Decision = "pending" | "approved" | "rejected"
// waiting_customer: an out-of-stock order where Keano is asking the customer (similar item / other product / refund)
export type IssueStatus = "waiting_owner" | "waiting_supplier" | "waiting_customer" | "resolved"
// kind: "problem" = what came from the factory; "alternative" = the option USAdrop suggests (the sheet's Image 1–3)
export type PhotoKind = "problem" | "alternative"
// "rejected" = an alternative Keano rejected (kept for the history, shown apart; set by the server only)
export type IssuePhoto = { path: string; name: string; by: string; uploaded_at: string; kind?: PhotoKind | "rejected" }
export type IssueMessage = { by: string; text: string; at: string }
export interface SupplierIssue {
  id: number
  created_at: string
  updated_at: string
  supplier: string
  store: string
  product_name: string
  product_id: string | null
  variant: string | null
  order_number: string | null
  problem: string
  details: string | null
  alt_link: string | null
  photos: IssuePhoto[]
  decision: Decision
  supplier_done: boolean
  status: IssueStatus
  messages: IssueMessage[]
  created_by: string | null
  // Keano's yes / no on the product fixes found in this issue (key from productFixes below). Owner only, never sent
  // to USAdrop or Slack. supabase/supplier-issues.sql adds the column.
  product_fixes?: Record<string, FixState> | null
  auto_off?: string | null // not a column: the out-of-stock automation turned it off on this day (stock-memory.ts offByIssue)
}

// A fix's state. Since 17 Dec 2026 (owner: "are these pushed? do it automatic") an approved fix that can be done from
// here is applied in Shopify at once and read back: applied = what was changed and how to put it back (undo);
// error = why it couldn't (the decision stays approved, so it can be tried again).
//   scope: for "pause", what goes offline (the variants named in the issue, or the whole product)
//   mapping: for "size-chart" when the sizes don't line up, Keano's pick: our size → the supplier's size ("" = none)
//   new_title, new_text, new_handle: for "material-title", what Keano approved (Claude's suggestion or Keano's own words).
//   new_text / new_handle left out = the description / URL stays. left = parts that didn't change, said in orange
export type FixUndo = { listing?: Changes; title?: { from: string; to: string; seo?: string | null }; product?: { from: string }; variants?: { id: string; title: string; policy: string; tracked: boolean }[] }
export type FixState = {
  status: "approved" | "rejected"; at: string
  scope?: "variants" | "product"; mapping?: Record<string, string>
  new_title?: string; new_text?: { description: string; features: string[] } | null; new_handle?: string | null
  applied?: { at: string; what: string; left?: string[]; undo?: FixUndo } | null
  error?: string | null
  auto?: boolean // the dashboard did it by itself (a supplier size chart that lines up with every size we sell)
}
// Which fixes the dashboard does itself; the rest stay a to-do done by hand (photos)
export const TITLE_FIX = "material-title"
export const autoFix = (key: string) => key === TITLE_FIX || key === "pause" || key.startsWith("remove-size:") || key === "size-chart"
// The sizes in the dashboard's "Size chart not changed" message: the supplier's and ours (for the size match picker)
export function chartSizes(it: SupplierIssue): { sup: string[]; ours: string[] } | null {
  const m = (it.messages || []).filter((x) => x.by === "Dashboard" && /^Size chart not changed/i.test(x.text)).pop()
  const r = m?.text.match(/supplier's sizes \(([^)]*)\) don't line up with ours \(([^)]*)\)/)
  if (!r) return null
  const list = (t: string) => t.split(",").map((x) => x.trim()).filter(Boolean)
  return { sup: list(r[1]), ours: list(r[2]) }
}
// The variants named on the issue ("Teal / XL", or several: "White / UK 6, White / UK 6.5")
export const issueVariants = (it: SupplierIssue) => (it.variant || "").split(/\s*[,，;]\s*/).map((x) => x.trim()).filter((x) => x.includes("/"))

// Owner, 15 Dec 2026: "auto find issues in our usadrop issues we need to fix for our products, that i can manually
// approve and disapprove". What an issue tells us to change on OUR product page, read only from what is in the issue
// (problem, variant, USAdrop's and the dashboard's messages). No guessing: no match = no fix. Approving applies the
// fixes the dashboard can do (autoFix: offline, size, chart, title) in Shopify at once (issue-fix-apply.ts); the rest are a to-do.
export type ProductFix = { key: string; title: string; why: string }
const SIZE = /\b(XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL)\b/
const NOT_THERE = /(doesn'?t|does not|don'?t|do not|can'?t|cannot|no longer|not) (have|has|available|make|produce|stock|supply)|not available|out of stock|sold out/i
function chartWhy(it: SupplierIssue): string {
  const r = chartRead(it)!, m = matchSizes(r, r.ours, it.store, it.product_name), down = goesDown(r)
  return [
    ...(m.none.length ? [`Not in their chart: ${listed(m.none)}`] : []),
    ...(m.many.length ? [`Two rows fit ${listed(m.many)}: pick one`] : []),
    ...(down.length ? [`${listed(down)} gets smaller in a bigger size: check the photo`] : []),
  ].join(". ") || "It has every size we sell"
}
export function productFixes(it: SupplierIssue): ProductFix[] {
  const out: ProductFix[] = []
  const add = (f: ProductFix) => { if (!out.some((x) => x.key === f.key)) out.push(f) }
  const said = (it.messages || []).filter((m) => m.by === "USAdrop")
  const all = [it.details || "", ...said.map((m) => m.text)]
  const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
  // 1. The supplier can't make a size → remove that size from our product (it can't be shipped)
  for (const m of said) {
    if (!NOT_THERE.test(m.text)) continue
    // The size from our variant when USAdrop names it ("Navy / XS" + "doesn't have XS"), else the first size named
    const ours = (it.variant || "").split(/[\/,]/).map((x) => x.trim()).filter((x) => SIZE.test(x) && x.match(SIZE)![0] === x)
    const size = ours.find((x) => new RegExp(`\\b${x}\\b`).test(m.text)) || (m.text.match(SIZE) || [])[1]
    if (size) add({ key: `remove-size:${size}`, title: `Take size ${size} offline on this product (all colours)`, why: `USAdrop (${day(m.at)}): "${m.text.slice(0, 160)}"` })
  }
  // 2. USAdrop's size chart, read from its photo (issue-size-chart.ts): done by itself when it lines up with every size we
  // sell, else Keano approves it here. Issues from before 30 Dec 2026 only have the dashboard's message.
  const read = chartRead(it)
  const chart = (it.messages || []).filter((m) => m.by === "Dashboard" && /^Size chart not changed: the supplier/i.test(m.text)).pop()
  if (read) add({ key: "size-chart", title: "USAdrop's size chart on our product", why: chartWhy(it) })
  else if (chart) add({ key: "size-chart", title: "Update our size chart to the supplier's measurements", why: `Dashboard (${day(chart.at)}): "${chart.text.slice(0, 180)}"` })
  // 3. The product can't be shipped at all
  const gone = said.filter((m) => /can'?t ship|cannot ship|can'?t be shipped|discontinued|no longer (available|produced)/i.test(m.text)).pop()
  if (gone || it.problem === "Out of stock") {
    const why = gone ? `USAdrop (${day(gone.at)}): "${gone.text.slice(0, 160)}"` : "Problem: Out of stock"
    add(it.decision === "approved"
      ? { key: "use-alternative", title: "Change the product page to the approved alternative (photos, colour names, description)", why }
      : { key: "pause", title: "Take this product (or variant) offline until USAdrop has a supplier", why })
  }
  // 4. What arrives looks different from our page, and Keano approved what USAdrop ships instead
  if ((it.problem === "Colour difference" || it.problem === "Different style") && it.decision === "approved")
    add({ key: "photos", title: "Update the photos / colour name to what the supplier ships", why: `Problem: ${it.problem}, alternative approved` })
  // 5. Material or quality differs from what our page says → a new title, description and URL that name no material (owner,
  // 23 Dec 2026: "this issue should then change the product title that it mentions non materials", then "Build it" for the
  // description, URL, Google search text and photo texts in the same Approve). A title without a material
  // word, or an issue whose old by-hand fix was decided already, keeps the description check.
  if (it.problem === "Material / quality" || all.some((t) => /material|fabric|polyester|cotton|leather/i.test(t) && /different|not the same|instead|isn'?t/i.test(t)))
    add({
      ...(it.product_id && !it.product_fixes?.material && materialsIn(it.product_name).length
        ? { key: TITLE_FIX, title: "New title, description and URL without materials" }
        : { key: "material", title: "Check the material in our description against what the supplier ships" }),
      why: it.problem === "Material / quality" ? "Problem: Material / quality" : "USAdrop mentions a different material",
    })
  return out
}
export const SETUP_HINT = "Run supabase/supplier-issues.sql once in Supabase → SQL editor (it makes the table and the photo bucket)."


// ======================= Out of stock on an order =======================
// Agreed 17 Dec 2026 (coach Kevin: "out of stock? > usadrop moet similar item opgeven en jij moet contact met klant
// zoeken"; Becky, USAdrop: "will provide a similar one if there are orders but item out of stock"):
//   1. USAdrop opens an issue the same day: problem "Out of stock", the order, which colour/size, and a similar item
//      (photos and/or link, price in the comments). USAdrop ships nothing until Keano says yes.
//   2. Keano emails the customer (CS playbook C8 / C9 with the similar item as option 1) and clicks "Asked the customer":
//      USAdrop is told to hold the order (status waiting_customer).
//   3. The customer's answer goes back to USAdrop with one click: similar item (= approve, ship it), another product
//      (link, USAdrop says stock + price, Keano approves), or refund (USAdrop cancels, credits what it billed; Keano
//      refunds in Shopify and sends T03-cancelled).
//   4. Out of stock for longer: the "Take offline" fix on this page (only those variants, or the whole product).
// The step is read from Keano's messages (these exact texts), so no extra column is needed.
export const OOS_TEXT = {
  asked: "We are asking the customer now. Please hold this order and don't ship anything until we reply here.",
  similar: "The customer said yes to your similar item. Please ship the similar item now, then click Mark handled.",
  other: "The customer picked another product instead (same value):",
  refund: "The customer wants a refund. Please cancel this order and don't ship it. If you already billed it, please take it off the next invoice. Then click Mark handled.",
} as const
export type OosStep = keyof typeof OOS_TEXT
export const isOrderOos = (it: Pick<SupplierIssue, "problem" | "order_number">) => it.problem === "Out of stock" && !!(it.order_number || "").replace(/\D/g, "")
// Keano taking a step back (owner, 18 Dec 2026 on #51123: clicked "I emailed the customer" by mistake, then wrote "nvm not
// yet. wrong sent ^"): the Undo text, or his own message saying so, cancels the step sent before it.
export const OOS_UNDO = "Sorry, ignore our last message: we haven't asked the customer yet. Don't ship anything until we write here."
const OOS_UNDO_WORDS = /^(nvm|never\s?mind)\b|\bwrong(ly)? sent\b|\bsent by mistake\b|^ignore (that|this|the last|my last)\b/i
export function oosStep(it: Pick<SupplierIssue, "messages">): OosStep | null {
  let undo = 0
  for (const m of [...(it.messages || [])].reverse()) {
    if (m.by !== "Keano") continue
    if (m.text.startsWith(OOS_UNDO) || OOS_UNDO_WORDS.test(m.text.trim())) { undo++; continue }
    const k = (Object.keys(OOS_TEXT) as OosStep[]).find((x) => m.text.startsWith(OOS_TEXT[x]))
    if (!k) continue
    if (undo) { undo--; continue }
    return k
  }
  return null
}
export const hasSimilar = (it: SupplierIssue) => !!it.alt_link || (it.photos || []).some((p) => p.kind === "alternative")
// USAdrop's own words say the whole style is gone (18 Dec 2026, #51123: variant "Dark Purple / 18", USAdrop: "The entire
// style is out of stock"): then it's C8, never "another size or colour".
export function wholeStyleOut(it: Pick<SupplierIssue, "details" | "messages">): boolean {
  const said = [it.details || "", ...(it.messages || []).filter((m) => m.by !== "Keano").map((m) => m.text)].join("\n")
  return /\b(entire|whole|complete)\s+(style|product|item|design)\b|\ball\s+(the\s+)?(sizes|colou?rs|variants)\b[^.\n]{0,30}\b(out of stock|sold out|unavailable)|\bdiscontinued\b/i.test(said)
}
// The size / colour that is out of stock, or "" when it's the whole product ("all", empty, or USAdrop says so)
export const oosVariant = (it: Pick<SupplierIssue, "variant" | "details" | "messages">) =>
  /^(all|whole( product)?|-|none|n\/a)?$/i.test((it.variant || "").trim()) || wholeStyleOut(it) ? "" : (it.variant || "").trim()
export const oosTemplate = (it: Pick<SupplierIssue, "variant" | "details" | "messages">) => (oosVariant(it) ? "C9" : "C8")
// The email to the customer: CS playbook C8 (product out of stock) or C9 (size / colour out of stock), with USAdrop's
// similar item as option 1 when there is one. Name, amount and signature stay placeholders (the issue has no customer
// data). The similar item goes to the customer as a photo, never as the 1688 link.
export function oosEmail(it: SupplierIssue): string {
  const order = (it.order_number || "").split(/[,\s]+/).find((x) => /\d/.test(x))?.replace(/^#?/, "#") || "[ORDER NUMBER]"
  const item = it.product_name.split(/\s+[–—-]\s+/)[0].trim()
  // "all" / empty = the whole product is out of stock (C8); a colour or size named = C9
  const variant = oosVariant(it)
  const store = ISSUE_DOMAINS[it.store] ? `https://${ISSUE_DOMAINS[it.store]}` : "[STORE LINK]"
  const similar = hasSimilar(it)
  const opts = variant
    ? [
        ...(similar ? ["A very similar item instead, at no extra cost (photo attached)."] : []),
        "The same item in another size or colour that is in stock: [AVAILABLE OPTIONS].",
        `Another item of a similar price from ${store}.`,
        "A refund of [AMOUNT + CURRENCY] for that item.",
      ]
    : [
        ...(similar ? ["A very similar item instead, at no extra cost (photo attached)."] : []),
        `Another item of a similar price (up to [AMOUNT]) from ${store}, at no extra cost.`,
        "A refund of [AMOUNT + CURRENCY] for that item.",
      ]
  return [
    `Subject: Order ${order} – ${variant ? "your size or colour is" : "an item is"} out of stock`,
    "",
    "Hi [CUSTOMER NAME],",
    "",
    `I'm sorry: ${item}${variant ? ` in ${variant}` : " from your order"} is out of stock${variant ? "" : " and we can't send it"}. You can choose:`,
    ...opts.map((o, i) => `${i + 1}. ${o}`),
    "",
    "[Your other item(s) will ship as normal.] Reply with your choice and I'll take care of it.",
    "",
    "[SIGNATURE]",
  ].join("\n")
}

// The same email filled in from the Shopify order, sent from the dashboard (owner, 18 Dec 2026: "can we automate the
// sent email to customer"). Only real data: the first name, what the customer paid for that item, whether the order
// has other items. Anything missing is named and the email isn't sent. No sign-off: the store's CommsLayer inbox adds
// "Kind regards, <Store> Customer Care" and the support address to every email. In stock sizes aren't known (USAdrop's
// stock isn't in Shopify), so the customer names the size and we check it.
export type OosOrderFacts = {
  firstName: string | null
  email: string | null
  currency: string
  item: { title: string; variant: string | null; qty: number; paid: number } | null // the out-of-stock line
  otherItems: number // other items in the order (they still ship)
  cancelled: boolean
  fulfilled: boolean
}
const SIGN: Record<string, string> = { USD: "$", GBP: "£", EUR: "€" }
export const oosMoney = (n: number, cur: string) => (SIGN[cur] ? `${SIGN[cur]}${n.toFixed(2)}` : `${n.toFixed(2)} ${cur}`)
export function oosEmailFor(it: SupplierIssue, f: OosOrderFacts): { subject: string; body: string; missing: string[] } {
  const missing: string[] = []
  if (!f.email) missing.push("the customer's email (not on the Shopify order)")
  if (!f.item) missing.push("this product in the Shopify order (no order line matches it)")
  if (f.cancelled) missing.push("nothing to ask: the order is cancelled in Shopify")
  if (f.fulfilled) missing.push("nothing to ask: the order is already fulfilled in Shopify")
  const order = (it.order_number || "").split(/[,\s]+/).find((x) => /\d/.test(x))?.replace(/^#?/, "#") || ""
  if (!order) missing.push("the order number")
  const item = it.product_name.split(/\s+[–—-]\s+/)[0].trim()
  const variant = oosVariant(it)
  const store = ISSUE_DOMAINS[it.store] ? `https://${ISSUE_DOMAINS[it.store]}` : ""
  if (!store) missing.push("the store's web address")
  const amount = f.item ? oosMoney(f.item.paid, f.currency) : "[AMOUNT]"
  const opts = [
    ...(hasSimilar(it) ? ["A very similar item instead, at no extra cost (photo attached)."] : []),
    ...(variant ? ["The same item in another size or colour: tell me which one and I'll check that it's in stock."] : []),
    `Another item of a similar price (up to ${amount}) from ${store}, at no extra cost.`,
    `A refund of ${amount} for ${f.item && f.item.qty > 1 ? "those items" : "that item"}.`,
  ]
  const body = [
    `Hi ${f.firstName || "there"},`,
    "",
    `I'm sorry: ${item}${variant ? ` in ${variant}` : " from your order"} is out of stock${variant ? "" : " and we can't send it"}. You can choose:`,
    ...opts.map((o, i) => `${i + 1}. ${o}`),
    "",
    `${f.otherItems > 0 ? "Your other item(s) will ship as normal. " : ""}Reply with your choice and I'll take care of it.`,
  ].join("\n")
  return { subject: `Order ${order} – ${variant ? "your size or colour is" : "an item is"} out of stock`, body, missing }
}
// Angel's line in the order's thread in the USAdrop chat (owner, 18 Dec 2026: "put a note for angel that we emailed
// customer and she should let us know what customer wants in slack", "in slack channels with usadrop"). Shown on the
// page before Send, so the owner reads the Slack text before it goes out.
// Ask Angel in Slack to email the customer herself (owner, 18 Dec 2026: "add a button that sent a message in the slack
// channel that says product out of stock ask customer if he wants different item or refund"). Goes in the order's thread
// in #usadrop-open-orders with Angel tagged; USAdrop reads the same thread, so the hold is in it too.
export function oosAskText(it: Pick<SupplierIssue, "product_name" | "variant" | "details" | "messages">, order: string, brandName: string): string {
  const item = `${it.product_name}${it.variant ? ` (${it.variant})` : ""}`
  return `Order #${order} (${brandName}): ${item} is out of stock. Please email the customer and ask if they want a different item or a refund (CS playbook ${oosTemplate(it)}). Reply here with what they choose. USAdrop: please hold this order until then.`
}
export const OOS_SLACK_NOTE = "We emailed the customer about the out-of-stock item (in CommsLayer, assigned to you). When the customer answers, reply here with what they want: the similar item, another product (paste its link) or a refund. USAdrop: please hold this order until then."
