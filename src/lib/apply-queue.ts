// The steps of an Approve and apply job, without the database and Shopify in them, so they can be tested
// (tests/apply-queue.test.mjs). Used by api/product-actions/job and apply-items.ts.

export interface QueueJob {
  ok: number; failed: number; busy: string[]; queued: string[]; finished: boolean; stop?: boolean
  results: Record<string, { ok: boolean; msg: string }>; tries?: Record<string, number>
}
type Item = { id: string; kind: string }
export interface QueueDeps<J, I> {
  load: () => Promise<J | null> // throws when it can't be read
  save: (j: J) => Promise<void> // throws when it isn't saved
  apply: (it: I) => Promise<{ ok: boolean; msg: string }>
  room: (it: I) => boolean // enough time left to start this one?
  done?: () => void // after each fix that went through
  pause?: () => Promise<void> // before a save is tried a second time
}

// A Shopify hiccup (busy, timeout, server error) gets one more try at the end of the queue before it counts as failed; a
// real "no" (feed room full, product not found) doesn't. Never a bestseller copy: Shopify can have made the product when
// the answer never came, so a second try makes a second copy (audit, 22 Dec 2026)
export const hiccup = (kind: string, r: { ok: boolean; msg: string }) =>
  !r.ok && kind !== "duplicate" && /Shopify (429|5\d\d)|timeout|aborted|fetch failed|ECONN/i.test(r.msg)

// Works through the queue, one fix at a time. error = progress could not be saved or read: it stops there, and the page
// offers to continue what isn't confirmed.
export async function runQueue<I extends Item, J extends QueueJob & { items: I[] }>(d: QueueDeps<J, I>): Promise<{ job: J | null; error?: string }> {
  const text = (e: unknown) => (e instanceof Error ? e.message : String(e))
  const save = async (j: J): Promise<string | null> => {
    try { await d.save(j); return null } catch { await d.pause?.() }
    try { await d.save(j); return null } catch (e) { return text(e) }
  }
  let job = await d.load()
  while (job && !job.finished && job.queued.length) {
    const next: I | undefined = job.items.find((x) => x.id === job!.queued[0])
    if (!next) { job.queued.shift(); continue }
    if (!d.room(next)) break
    job.queued.shift(); job.busy = [next.id]
    // Not saved that this fix is being made = not made: the record read back below would still have it first in the
    // queue, and it would run twice, e.g. two Price Ladder steps (audit, 22 Dec 2026)
    const claim = await save(job)
    if (claim) return { job, error: `Stopped before "${next.id}": progress could not be saved (${claim})` }
    let r: { ok: boolean; msg: string }
    try { const x = await d.apply(next); r = { ok: x.ok, msg: x.msg } } catch (e) { r = { ok: false, msg: text(e) } }
    // Re-read: a Stop may have come in meanwhile. Not readable = go on with our own copy
    const fresh = await d.load().catch(() => null)
    job = fresh && !fresh.finished ? fresh : job
    job.queued = job.queued.filter((id) => id !== next.id) // it was just done, whatever the record says
    const tries: Record<string, number> = (job.tries ||= {})
    tries[next.id] = (tries[next.id] || 0) + 1
    job.busy = []
    if (hiccup(next.kind, r) && tries[next.id] < 2 && !job.stop) job.queued.push(next.id)
    else {
      job.results[next.id] = r
      if (r.ok) { job.ok++; d.done?.() } else job.failed++
      if (job.stop) job.queued = []
      if (!job.queued.length) job.finished = true
    }
    const unsaved = await save(job)
    if (unsaved) return { job, error: `Stopped after "${next.id}": progress could not be saved (${unsaved})` }
  }
  return { job }
}

// What a feed change really did: "waiting" = it was in the queue already, so the product is still as it was (audit, 22 Dec
// 2026: a second approval of a queued draft said "Set to draft" while the product was still live)
export function feedOutcome(r: { status: string }[]): "failed" | "queued" | "waiting" | "applied" {
  const has = (s: string) => r.some((x) => x.status === s)
  return has("failed") ? "failed" : has("queued") ? "queued" : has("skipped") ? "waiting" : "applied"
}

// Put live on shoes whose size country isn't proven. failed = the competitor's page (or its currency) didn't come through:
// trying again can settle it, so the owner isn't sent to guess first (audit, 22 Dec 2026)
export const unsureSizes = (c: { why: string; failed?: string }) => c.failed
  ? `${c.why}. The competitor's page didn't answer (${c.failed}): try again in a few minutes. Still no answer? Look the sizes up there and name them with their country in Shopify`
  : `${c.why}. Name the sizes with their country in Shopify (UK 5, US 7), then put it live again`
