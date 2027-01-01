// Full process, step 1 on the server: which products a store gets (owner, 1 Jan 2027: "go fix after", with a run that
// stopped at "Not approved: TypeError: Load failed"). It ran in the owner's page until then: the connection dropped for a
// moment, the server had approved all 10 picks, the page never heard it, and they were never sent to be written. Now
// every step is asked by the server itself and what was picked is saved before it is approved, so a round that is cut
// off goes on where it was.
// The picking rules are the planner's own (upload-plan.ts) and a store is filled by fill-store.ts, as before.
import { storeLabel } from "@/lib/constants"
import { fillStore, notSentText, type SentLink } from "@/lib/fill-store"
import { fillDay, pickChecked, publishDates, sentBefore, spreadOver, PUBLISH_PER_DAY, type Api, type PlannerOpp } from "@/lib/upload-plan"

// New products for a store: what fills its last half-full day, plus 10 per batch (batches 0 = Round up only)
export const wantedFor = (coming: number, batches: number) => fillDay(coming) + batches * PUBLISH_PER_DAY

export type PlannedItem = { opp_id: number; url: string; title: string; date?: string }
export type StorePlan = { picked: number; waiting?: number; wanted?: number; note?: string; error?: string }

const plural = (n: number, one: string, more: string) => (n === 1 ? one : more)
const said = (e: unknown) => (e instanceof Error ? e.message : String(e))

// The dashboard's own routes, asked by the server as the owner. Vercel stops a chain of calls to itself after a few (HTTP
// 508): chain.blocked then says so, and nothing else is asked, so a plan is never made from half the answers.
export function ownApi(origin: string, cookie: string, chain: { blocked: boolean }): Api {
  return async (path, init) => {
    if (chain.blocked) throw new Error("HTTP 508")
    const r = await fetch(origin + path, { ...init, headers: { ...(init?.headers as Record<string, string> | undefined), cookie }, cache: "no-store", signal: AbortSignal.timeout(125_000) })
    if (r.status === 508) { chain.blocked = true; throw new Error("HTTP 508") }
    return r
  }
}

export async function planStore(a: {
  store: string
  coming: number // on its way already: the store card's own count when Run was clicked
  batches: number
  api: Api
  chain: { blocked: boolean }
  mine: number[] // picked for this store earlier in this run (a round that was cut off)
  tried: number[] // picked in this run for any store
  shared: Map<number, string> // sent for another store in this run: idea → product link
  last: boolean // the last try: what was sent before is still written, with the reason
  step: (text: string) => void
  picked: (ids: number[]) => Promise<void> // saved before they are approved; throws when the run was stopped
}): Promise<{ items: PlannedItem[]; plan: StorePlan; warn?: string }> {
  const { store, coming, api } = a
  const read = async <T>(path: string, what: string, ok: (j: Record<string, unknown>) => unknown): Promise<T> => {
    const j = await api(path).then((r) => r.json()).catch((e) => ({ error: said(e) })) as Record<string, unknown>
    if (!ok(j)) throw new Error(`${what} didn't load${j.error ? ` (${String(j.error).slice(0, 120)})` : ""}`)
    return j as T
  }
  const post = (path: string, body: unknown) => api(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json()).catch((e) => ({ error: said(e) }))
  const wanted = wantedFor(coming, a.batches)
  a.step(wanted ? `picking ${wanted} new products…` : "already on a round 10…")

  const [{ opportunities: ideas }, { waiting }, listings] = await Promise.all([
    read<{ opportunities: PlannerOpp[] }>("/api/opportunities", "Product Ideas", (j) => Array.isArray(j.opportunities)),
    read<{ waiting: Record<string, SentLink[]> }>("/api/opportunities/to-importer", "The Product Importer's list", (j) => !!j.waiting && !j.error),
    read<{ listings: unknown[] }>("/api/listings", "Our stores' live products", (j) => Array.isArray(j.listings)),
  ])
  const byId = new Map(ideas.map((o) => [o.id, o]))
  const mine = new Set(a.mine)
  const sent = waiting[store] || [] // sent to the Product Importer, no listing written yet
  const links: SentLink[] = sent.filter((w) => mine.has(w.id)).slice(0, wanted) // sent by this run before it was cut off
  const early = await sentBefore(store, sent.filter((w) => !mine.has(w.id)), ideas, api) // sent before this run: written too
  const old: PlannedItem[] = early.write.map((l) => ({ opp_id: l.id, url: l.url, title: l.title }))
  const oldNote = [old.length ? `${old.length} sent earlier ${plural(old.length, "is", "are")} written too.` : "", early.left ? `${early.left} sent earlier ${plural(early.left, "stays", "stay")} in the Product Importer (out of season or no validated bestseller).` : ""].filter(Boolean).join(" ")
  if (!wanted) return { items: old, plan: { picked: 0, waiting: coming, wanted: old.length, note: `Already round: ${coming} coming (${coming / PUBLISH_PER_DAY} full ${plural(coming / PUBLISH_PER_DAY, "day", "days")} of ${PUBLISH_PER_DAY}). ${oldNote}`.trim() } }

  const total = wanted + old.length
  try {
    const notSent: string[] = []
    // Approved for this store but never sent (a run whose page lost the connection): these go first, best first
    const approved = ideas.filter((o) => o.status === "approved" && o.target_store === store && o.source_url)
      .sort((x, y) => (y.evidence_score || 0) - (x.evidence_score || 0) || (y.commercial_score || 0) - (x.commercial_score || 0))
    const left = (await sentBefore(store, approved.map((o) => ({ id: o.id, url: o.source_url! })), ideas, api)).write.slice(0, wanted - links.length)
    if (left.length) {
      await a.picked(left.map((l) => l.id))
      a.step(`sending ${left.length} approved earlier to the Product Importer…`)
      const r = await post("/api/opportunities/to-importer", { ids: left.map((l) => l.id) })
      if (!Array.isArray(r.results)) throw new Error(`Not sent: ${r.error || "no answer"}`)
      notSent.push(...(r.results as { ok: boolean; error?: string }[]).filter((x) => !x.ok).map((x) => x.error || "not sent"))
      links.push(...((r.byStore?.[store] || []) as SentLink[]))
    }
    const before = links.length

    const dates = publishDates(new Date().toISOString().slice(0, 10), Math.ceil((coming + wanted) / PUBLISH_PER_DAY), [0, 1, 2, 3, 4, 5, 6])
    const titled = (ls: { id: number; url: string }[]) => ls.map((l) => ({ url: l.url, title: byId.get(l.id)?.title || "" }))
    const tried = new Set([...a.tried, ...links.map((l) => l.id), ...left.map((l) => l.id)])
    const got = await fillStore({
      store, wanted: wanted - before, shared: a.shared, tried, post, step: a.step, ready: a.picked,
      pick: async (amount, now) => {
        const out = new Set([...links, ...now].map((x) => x.url))
        const open = new Map(Array.from(a.shared).filter(([, url]) => !out.has(url)))
        const p = await pickChecked({ opps: ideas.filter((o) => !tried.has(o.id) || open.has(o.id)), store, days: dates.length, windowEnd: dates[dates.length - 1], amount, shared: open, checked: new Set(open.keys()), listings, sent: [...early.write, ...titled(links), ...now], skip: new Set(Array.from(tried).filter((id) => !open.has(id))), onStep: a.step, api })
        if (a.chain.blocked) throw new Error("HTTP 508") // something wasn't read: not a real plan
        return p
      },
    })
    links.push(...got.links)
    notSent.push(...got.notSent)
    for (const p of got.picks) byId.set(p.id, p)

    // Go-live days, as the planner spreads them (deadlines first, a mix of types each day, 10 a day)
    const sched = spreadOver(links.flatMap((l) => byId.get(l.id) || []), dates, coming)
    const dayOf = new Map(sched.days.flatMap((d) => d.items.map((o) => [o.id, d.date] as [number, string])))
    const items = links.map((l) => ({ opp_id: l.id, url: l.url, title: byId.get(l.id)?.title || "", date: dayOf.get(l.id) }))
    const dated = items.filter((i) => i.date)
    const saved = dated.length ? await post("/api/upload-schedule", { store, items: dated.map((i) => ({ opp_id: i.opp_id, title: i.title, date: i.date })) }) : {}
    // Short = why, in the server's own words (never "no competitor sells it any more" for a product that went elsewhere)
    const why = links.length < wanted ? [...got.notes.filter((n) => !n.startsWith("Every product below")).slice(0, 3), notSentText(notSent)] : []
    return {
      items: [...old, ...items],
      plan: { picked: links.length, waiting: coming, wanted: total, note: [oldNote, before ? `${before} approved earlier and not sent yet ${plural(before, "is", "are")} in it.` : "", got.reused ? `${got.reused} also picked for another store (one quote for both).` : "", ...why].filter(Boolean).join(" ").slice(0, 600) },
      ...(saved.error ? { warn: `${storeLabel(store)}: go-live days not saved (${String(saved.error).slice(0, 120)}). Its listings are still made.` } : {}),
    }
  } catch (e) {
    if (!a.last) throw e
    const error = said(e).slice(0, 400)
    return { items: old, plan: { picked: 0, waiting: coming, wanted: total, ...(old.length ? { note: `New products not picked: ${error}` } : { error }) } }
  }
}
