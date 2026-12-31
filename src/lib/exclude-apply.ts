// "Exclude from ads" of Approve and apply on Product Actions (owner, 31 Dec 2026). A store's ticked exclusions go to Google
// Ads as one request: every request reads the whole campaign twice and counts for Google's daily limit, and 30 products one
// by one would take that 30 times. Google does all of it or nothing; each product then gets its own answer.
import { excludeItems, type ExcludeAnswer } from "@/lib/google-exclude"

type Item = { id: string; kind: string; store: string; product_ids: string[]; item_ids?: string[] }
type Result = { id: string; ok: boolean; status: "applied" | "failed"; msg: string }
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))
// Only Item IDs of the product that was approved
const idsOf = (it: Item) => (it.item_ids || []).filter((x) => /^shopify_[a-z]+_\d+_\d+$/i.test(x) && it.product_ids.includes(x.split("_")[2]))

/** One per job: the first exclusion sends them all, the next ones read their answer. */
export function excluder(send: (store: string, ids: string[]) => Promise<ExcludeAnswer> = excludeItems) {
  let sent: Promise<ExcludeAnswer> | null = null
  return async (it: Item, together: Item[] = [it]): Promise<Result> => {
    const ids = idsOf(it)
    if (!ids.length) return { id: it.id, ok: false, status: "failed", msg: "Not excluded: no Item ID. Reload Product Actions." }
    sent ||= send(it.store, Array.from(new Set([it, ...together.filter((x) => x.kind === "exclude" && x.store === it.store)].flatMap(idsOf))))
    let r: ExcludeAnswer
    try { r = await sent } catch (e) { return { id: it.id, ok: false, status: "failed", msg: why(e) } }
    const left = ids.filter((x) => !r.done.includes(x)).length
    if (left) return { id: it.id, ok: false, status: "failed", msg: `${left} of ${ids.length} not excluded when read back: check in Google Ads` }
    return { id: it.id, ok: true, status: "applied", msg: `Excluded in Google Ads (${ids.length} size${ids.length === 1 ? "" : "s"})${r.note ? `. ${r.note}` : ""}` }
  }
}
