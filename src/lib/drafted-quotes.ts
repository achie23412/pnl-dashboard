// Products that were live and are a draft now leave USAdrop's list (owner, 2 Jan 2027: "go fix all"; 79 at most were on it
// that day). A draft is the owner's decision and stays one, so USAdrop doesn't have to quote it. Same rule as "Was live
// before" on Product Launch (wasLive in launch-step.ts). One function for the To quote list, its Excel, the number in the
// menu and the number in the Slack message, so they always match. Only questions that are still open leave: a price
// USAdrop gave already stays where it is. Nothing is deleted, so a product that goes live again is asked again by itself.
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { wasLive } from "@/lib/launch-step"
import { quoteKey } from "@/lib/quote-key"

type Job = { id: number; store: string; source_url: string | null; status: string; published_at: string | null; notes: string | null }

// A quote is only left out when every listing of that product for that store is such a draft: one that is new, being
// written or live still needs its price. Added by hand on Ready for Quotation = no listing = it stays.
export function draftedQuoteIds(jobs: Job[]): Set<string> {
  const off = new Set<string>(), wanted = new Set<string>()
  for (const j of jobs) {
    if (!j.source_url || j.status === "rejected") continue
    ;(wasLive(j) ? off : wanted).add(quoteKey(j.store, j.source_url))
  }
  return new Set(Array.from(off).filter((k) => !wanted.has(k)))
}

// The listings can't be read = an error, never a list with too many or too few products on it
export async function withoutDrafted<Q extends { id: string; status: string }>(items: Q[]): Promise<Q[]> {
  if (!items.some((q) => q.status === "waiting")) return items
  const jobs = await selectAll<Job>(getServiceClient(), "listing_jobs", "id,store,source_url,status,published_at,notes", (q) => q.neq("status", "rejected"), "id")
    .catch((e) => { throw new Error(`Which products are a draft again couldn't be read: ${e instanceof Error ? e.message : String(e)}`) })
  const off = draftedQuoteIds(jobs)
  return items.filter((q) => q.status !== "waiting" || !off.has(q.id))
}
