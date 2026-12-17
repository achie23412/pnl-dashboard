// USAdrop Issues: shared types and lists (page + API). Table from supabase/supplier-issues.sql.
export const ISSUE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"] as const
export const ISSUE_DOMAINS: Record<string, string> = {
  "Walsh & Farley": "walshandfarley.com",
  "Carter & Collins": "carterandcollins.com",
  "Susan & Allen": "susanandallen.com",
  "Helen Downey": "helendowney.com",
}
export const PROBLEMS = ["Colour difference", "Different style", "Size", "Material / quality", "Out of stock", "Other"] as const
export type Decision = "pending" | "approved" | "rejected"
export type IssueStatus = "waiting_owner" | "waiting_supplier" | "resolved"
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
}

// A fix's state. Since 17 Dec 2026 (owner: "are these pushed? do it automatic") an approved fix that can be done from
// here is applied in Shopify at once and read back: applied = what was changed and how to put it back (undo);
// error = why it couldn't (the decision stays approved, so it can be tried again).
//   scope: for "pause", what goes offline (the variants named in the issue, or the whole product)
//   mapping: for "size-chart" when the sizes don't line up, Keano's pick: our size → the supplier's size ("" = none)
export type FixUndo = { product?: { from: string }; variants?: { id: string; title: string; policy: string; tracked: boolean }[] }
export type FixState = {
  status: "approved" | "rejected"; at: string
  scope?: "variants" | "product"; mapping?: Record<string, string>
  applied?: { at: string; what: string; undo?: FixUndo } | null
  error?: string | null
}
// Which fixes the dashboard does itself; the rest stay a to-do done by hand (photos, description, material)
export const autoFix = (key: string) => key === "pause" || key.startsWith("remove-size:") || key === "size-chart"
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
// fixes the dashboard can do (autoFix: offline, size, chart) in Shopify at once (issue-fix-apply.ts); the rest are a to-do.
export type ProductFix = { key: string; title: string; why: string }
const SIZE = /\b(XXS|XS|S|M|L|XL|XXL|XXXL|[2-6]XL)\b/
const NOT_THERE = /(doesn'?t|does not|don'?t|do not|can'?t|cannot|no longer|not) (have|has|available|make|produce|stock|supply)|not available|out of stock|sold out/i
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
  // 2. The dashboard could not copy the supplier's size chart over ours → our chart needs a manual update
  const chart = (it.messages || []).filter((m) => m.by === "Dashboard" && /^Size chart not changed/i.test(m.text)).pop()
  if (chart) add({ key: "size-chart", title: "Update our size chart to the supplier's measurements", why: `Dashboard (${day(chart.at)}): "${chart.text.slice(0, 180)}"` })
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
  // 5. Material or quality differs from what our page says
  if (it.problem === "Material / quality" || all.some((t) => /material|fabric|polyester|cotton|leather/i.test(t) && /different|not the same|instead|isn'?t/i.test(t)))
    add({ key: "material", title: "Check the material in our description against what the supplier ships", why: it.problem === "Material / quality" ? "Problem: Material / quality" : "USAdrop mentions a different material" })
  return out
}
export const SETUP_HINT = "Run supabase/supplier-issues.sql once in Supabase → SQL editor (it makes the table and the photo bucket)."
