// Is there anything on Product Ideas to pick from? The Full process looks before it starts: with an empty list it ran
// for every store, made nothing and gave each store the same long text (owner's picture, 22 Dec 2026: it was started while
// the competitor scan wasn't done).
import { isStrongPick } from "@/lib/competitor-rules"

export type ScanNow = { running?: boolean; error?: string | null } | null

// The same ideas the planner may pick (makePlan in UploadPlanner.tsx): open, and a validated competitor's bestseller
export const hasIdeas = (list: { status: string; priority_reason?: string | null }[]) =>
  list.some((o) => (o.status === "new" || o.status === "under_review") && isStrongPick(o.priority_reason))

// One line: why the list is empty and what to do. scan = /api/opportunities/scan-all, null = not read
export function emptyListText(scan: ScanNow): string {
  if (scan?.running) return "The competitor scan isn't done yet. Nothing was started. Try again when Product Ideas shows products."
  if (scan?.error) return `The last competitor scan stopped: ${scan.error.replace(/\.$/, "")}. Nothing was started.`
  if (scan) return "Product Ideas has no products to pick from. Nothing was started. Click Scan all competitors now there and try again when it shows products."
  return "Product Ideas shows no products yet. Nothing was started. Try again when it does."
}
