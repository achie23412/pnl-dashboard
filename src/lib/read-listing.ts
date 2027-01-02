// One listing in full from the server, for a row that is opened (Product Importer, Product Launch). Never an answer the
// browser kept (fresh=1): what you edit or look at is the listing as it is now.
import type { FullJob } from "@/components/ListingWorkflow"

export async function readListing(id: number): Promise<FullJob> {
  const r = await fetch(`/api/listing-workflow?id=${id}&fresh=1`, { cache: "no-store" })
  const j = await r.json().catch(() => null)
  if (!r.ok || !j?.job) throw new Error(j?.error || `the server answered ${r.status}`)
  return j.job as FullJob
}
