// Deleted products leave Ready for Quotation and USAdrop's sheet (owner, 22 Dec 2026: "these deleted ones should also be
// removed from the quoting page make that work so usadrop doesnt quote products we dont need anymore").
// Deleted = every listing of that product for that store is rejected (deleted on Product Launch, rejected in the Product
// Importer, archived or deleted in Shopify), or its listing was deleted from the Product Importer. Products added by hand
// on Ready for Quotation have no listing and stay.
//   waiting for a quote → off the list; its row in the sheet goes too, or goes to the other store that still waits for it
//   answered already    → hidden (deleted_at), so USAdrop's price is still there when the product is listed again
// Runs right after a delete (listing-workflow "drop_quotes") and every 2 hours before new rows go into the sheet, so
// products deleted earlier, or in Shopify itself, go too.
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { loadQuotes, saveQuoteChanges, quoteBase, quoteKey, linkKey, type ProductQuote } from "@/lib/product-quotes"
import { cleanQuoteSheet, STORE_COUNTRY, type SheetClean } from "@/lib/usadrop-quote-sheet"

export type DroppedQuotes = { removed: string[]; hidden: number; sheet: SheetClean; sheet_error?: string }

export async function dropDeletedQuotes({ answersRead = false } = {}): Promise<DroppedQuotes> {
  // The quotes first: a listing is always saved before its quote is asked, so every quote read here has its listing below
  const items = await loadQuotes()
  const base = quoteBase(items)
  // Every listing; a failed read throws, so nothing is dropped on half a list
  const jobs = await selectAll<{ id: number; store: string; source_url: string; status: string }>(getServiceClient(), "listing_jobs", "id,store,source_url,status", undefined, "id")
  const wanted = new Set<string>(), wantedIds = new Set<number>(), rejected = new Set<string>()
  for (const j of jobs) {
    if (!j.source_url) continue
    const k = quoteKey(j.store, j.source_url)
    if (j.status === "rejected") rejected.add(k)
    else { wanted.add(k); wantedIds.add(j.id) }
  }
  const isDeleted = (q: ProductQuote) => !wanted.has(q.id) && (rejected.has(q.id) || (q.listing_job_id != null && !wantedIds.has(q.listing_job_id)))
  const gone = new Set(items.filter(isDeleted).map((q) => q.id))

  // The sheet. A row belongs to the store of its country; only rows USAdrop wrote nothing in are touched.
  let sheet: SheetClean = { removed: 0, moved: 0, answered: [] }
  let sheet_error: string | undefined
  const waiting = items.filter((q) => q.status === "waiting" && !gone.has(q.id))
  try {
    sheet = await cleanQuoteSheet(
      (store, link) => { const k = quoteKey(store, link); return gone.has(k) || (rejected.has(k) && !wanted.has(k)) },
      (link) => waiting.filter((q) => linkKey(q.source_url) === linkKey(link)).map((q) => STORE_COUNTRY[q.store]).filter(Boolean),
    )
  } catch (e) { sheet_error = e instanceof Error ? e.message : String(e) }

  // USAdrop answered it in the sheet and we haven't read that yet: it waits for the next read, so the price isn't lost.
  // The sheet couldn't be changed: a listing that no longer exists stays too, else its row would never be found again.
  const answered = new Set(answersRead ? [] : sheet.answered)
  const now = new Date().toISOString()
  const removed: string[] = []
  let hidden = 0
  const left = items.filter((q) => {
    if (!gone.has(q.id)) { if (q.deleted_at) delete q.deleted_at; return true } // listed again
    if (q.status !== "waiting") { if (!q.deleted_at) { q.deleted_at = now; hidden++ } return true }
    if (answered.has(q.id) || (sheet_error && !rejected.has(q.id))) return true
    removed.push(`${q.store} · ${q.title}`)
    return false
  })
  if (JSON.stringify(left) !== JSON.stringify(Array.from(base.values()))) await saveQuoteChanges(base, left)
  return { removed, hidden, sheet, ...(sheet_error ? { sheet_error } : {}) }
}
