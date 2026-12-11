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
}
export const SETUP_HINT = "Run supabase/supplier-issues.sql once in Supabase → SQL editor (it makes the table and the photo bucket)."
