// One store of a run filled to the number asked for (owner, 22 Dec 2026: "make it here so if i press run all get
// pushed"; that day's run made 2 of 10, 12 of 17 and 6 of 10). Used by the Full process and by Refill.
//   - a pick is approved FOR THE STORE IT WAS PICKED FOR. Since that day a store may pick a bestseller first meant for
//     another store; approving kept that other store, so it was sent there and this store came up short.
//   - a product that drops out after all (gone at the competitor) is replaced by the next best one, until none drops out.
//   - what is said about a product that wasn't sent is the server's own reason, never a guess.
import type { PlannerOpp } from "@/lib/upload-plan"

export type SentLink = { id: number; url: string }
type Post = (url: string, body: unknown) => Promise<{ error?: string; results?: { id: number; ok: boolean; error?: string }[]; byStore?: Record<string, SentLink[]> }>
export type Filled = { picks: PlannerOpp[]; links: SentLink[]; reused: number; notSent: string[]; notes: string[] }

const MAX_ROUNDS = 6

export async function fillStore(a: {
  store: string
  wanted: number
  // The planner's picks for this many places. sent = already sent for this store in this run
  pick: (amount: number, sent: { url: string; title: string }[]) => Promise<{ picks: PlannerOpp[]; notes: string[] }>
  post: Post
  shared?: Map<number, string> // picked for an earlier store of the run: idea → its product link, no new approval
  tried: Set<number> // every idea picked in this run is added: never picked twice
  step?: (text: string) => void
  ready?: (ids: number[]) => Promise<void> // told which ideas will be approved, before it happens; throws = don't
}): Promise<Filled> {
  const { store } = a
  const step = a.step || (() => {})
  const out: Filled = { picks: [], links: [], reused: 0, notSent: [], notes: [] }
  let need = a.wanted
  for (let round = 0; need > 0 && round < MAX_ROUNDS; round++) {
    // Something failed: said. With products already sent, those are kept and listed; without any, the store failed.
    const fail = (text: string) => { if (!out.links.length) throw new Error(text); out.notes.push(text) }
    let plan: { picks: PlannerOpp[]; notes: string[] }
    const title = new Map(out.picks.map((p) => [p.id, p.title]))
    try { plan = await a.pick(need, out.links.map((l) => ({ url: l.url, title: title.get(l.id) || "" }))) } catch (e) { fail(e instanceof Error ? e.message : String(e)); break }
    if (!round) out.notes.push(...plan.notes)
    if (!plan.picks.length) { if (round) out.notes.push(`${need} dropped out and no other product fits this store now.`); break }
    for (const p of plan.picks) a.tried.add(p.id)
    out.picks.push(...plan.picks)
    const reuse = plan.picks.filter((p) => a.shared?.has(p.id)).map((p) => ({ id: p.id, url: a.shared!.get(p.id)! }))
    const fresh = plan.picks.filter((p) => !a.shared?.has(p.id))
    out.links.push(...reuse)
    out.reused += reuse.length
    let got: SentLink[] = []
    if (fresh.length) {
      try { await a.ready?.(fresh.map((p) => p.id)) } catch (e) { fail(e instanceof Error ? e.message : String(e)); break }
      step(`${round ? "replacing" : "approving"} ${fresh.length}…`)
      const ap = await a.post("/api/opportunities/bulk", { ids: fresh.map((p) => p.id), to: "approved", target_store: store, move: true })
      if (!Array.isArray(ap.results)) { fail(`Not approved: ${ap.error || "no answer"}`); break }
      out.notSent.push(...ap.results.filter((r) => !r.ok).map((r) => r.error || "not approved"))
      const approved = ap.results.filter((r) => r.ok).map((r) => r.id)
      if (approved.length) {
        step(`sending ${approved.length} to the Product Importer…`)
        const sent = await a.post("/api/opportunities/to-importer", { ids: approved })
        if (!Array.isArray(sent.results)) { fail(`Not sent: ${sent.error || "no answer"}`); break }
        out.notSent.push(...sent.results.filter((r) => !r.ok).map((r) => r.error || "not sent"))
        got = sent.byStore?.[store] || []
      }
      out.links.push(...got)
      for (const l of got) a.shared?.set(l.id, l.url)
    }
    need = fresh.length - got.length
  }
  return out
}

// "3 gone at every competitor (set to Rejected) · 1 not sent: no product link"
export function notSentText(reasons: string[]): string {
  const gone = reasons.filter((r) => r.startsWith("Gone")).length
  const other = new Map<string, number>()
  for (const r of reasons) if (!r.startsWith("Gone")) other.set(r, (other.get(r) || 0) + 1)
  return [gone ? `${gone} gone at every competitor (set to Rejected)` : "", ...Array.from(other).slice(0, 2).map(([r, n]) => `${n} not sent: ${r}`)].filter(Boolean).join(" · ")
}
