"use client"
// Full process button on Product Launch (owner, 17 Dec 2026: "make a button on this page that does the full process, we
// have enough comps for now: Seasons → Product Ideas → Product Importer → Ready for Quotation → Product Launch, for all
// stores, and I can choose how many batches"). 1 batch = 10 NEW products per store on top of what's coming, plus what
// fills the last half-full day, so a store always ends on a round 10/20/30 (owner, 17 Dec 2026: "we should have round
// batches 10/20/30 etc always"). "Round up" only fills the last half-full day (21 coming → 9 new → 30).
// "Coming" = the store card's own count below (open listings not out of stock + sent to the importer).
//   In this page (~1 minute per store; keep the page open until "Planned"): each store's batches are picked with the
//   planner's own rules (sales mix, season, every product link checked live at the competitor), approved and sent to
//   the Product Importer, with their go-live days saved.
//   Then on the server (the page can be closed): every listing written, GMC-checked and approved, which makes the
//   Shopify DRAFT (price, sizes, size chart, collections); USAdrop's quote sheet gets every product waiting for a quote.
// Nothing goes live here: the store cards below put them live, 10 a day per store.
import Link from "next/link"
import { FoldLine } from "@/components/Section"
import { storeLabel } from "@/lib/constants"
import { useCallback, useEffect, useRef, useState } from "react"
import { pickChecked, sentBefore, spreadOver, publishDates, PLANNER_STORES, PUBLISH_PER_DAY, PIPELINE, type PlannerOpp } from "@/components/UploadPlanner"
import { useLiveReload } from "@/lib/live"
import { hasIdeas, emptyListText } from "@/lib/idea-list"
import { fillStore, notSentText } from "@/lib/fill-store"
import { Button, Notice } from "@/components/ui"

type ItemState = "waiting" | "writing" | "draft" | "approved" | "needs_check" | "error"
type Item = { opp_id: number; store: string; url: string; title: string; date?: string; job_id?: number; state: ItemState; note?: string }
type Run = {
  id: string; started_at: string; stores: string[]; batches: number; phase: "planning" | "working" | "done" | "stopped"
  items: Item[]; plan: Record<string, { picked: number; note?: string; error?: string; waiting?: number; wanted?: number }>; finished_at?: string; sheet?: { added: number; error?: string }
}
const STORES = Object.keys(PLANNER_STORES)
const BATCHES = [1, 2, 3, 4, 5, 7, 10, 14]
const post = (body: unknown) => fetch("/api/pipeline", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j })
const postJ = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json()).catch((e) => ({ error: String(e) }))

export function FullProcess({ onChanged, coming }: { onChanged?: () => void; coming?: Record<string, number> }) {
  const [open, setOpen] = useState(false)
  const [stores, setStores] = useState<string[]>(STORES)
  const [batches, setBatches] = useState(1)
  const [run, setRun] = useState<Run | null>(null)
  const [planning, setPlanning] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [checking, setChecking] = useState(false) // reading Product Ideas, nothing started yet
  const [empty, setEmpty] = useState<string | null>(null) // why there was nothing to pick from
  const [hidden, setHidden] = useState<string | null>(null) // the run whose result was hidden (Hide result)
  useEffect(() => { try { setHidden(localStorage.getItem("fullprocess-hidden")) } catch { /* private mode */ } }, [])
  const wasActive = useRef(false)
  const box0 = useRef<HTMLDivElement>(null)
  // "Add a batch" on a store card: this panel, opened with only that store and 1 batch (the owner still clicks Run)
  useEffect(() => {
    const on = (e: Event) => {
      const st = (e as CustomEvent<string>).detail
      if (STORES.includes(st)) { setStores([st]); setBatches(1); setOpen(true) }
      box0.current?.scrollIntoView({ behavior: "smooth", block: "start" })
    }
    window.addEventListener("pnl-fullprocess-store", on)
    return () => window.removeEventListener("pnl-fullprocess-store", on)
  }, [])

  const [readErr, setReadErr] = useState<string | null>(null)
  const load = useCallback(async () => {
    try {
      const j = await fetch("/api/pipeline?fresh=1", { cache: "no-store" }).then((r) => r.json())
      setReadErr(j.error || null)
      if (j.error) return // not read = not known, never "finished" (audit, 22 Dec 2026)
      if (j.run !== undefined) setRun(j.run)
      const active = !!j.active
      if (wasActive.current && !active) { onChanged?.(); window.dispatchEvent(new Event("pnl-launch-changed")) }
      wasActive.current = active
    } catch { /* next tick */ }
  }, [onChanged])
  useEffect(() => { load() }, [load])
  useLiveReload(() => load())
  const active = !!run && (run.phase === "planning" || run.phase === "working")
  useEffect(() => {
    if (!active && !planning) return
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [active, planning, load])
  // Planning happens in this page: keep it open (no forced reloads, a warning when leaving)
  useEffect(() => {
    if (!planning) return
    const w = window as unknown as { __applyRunning?: boolean }
    w.__applyRunning = true
    const stop = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = "" }
    window.addEventListener("beforeunload", stop)
    return () => { w.__applyRunning = false; window.removeEventListener("beforeunload", stop) }
  }, [planning])

  // New products for a store: what fills the last half-full day to a round 10, plus 10 per batch (round = only the fill)
  const fill = (have: number) => (PUBLISH_PER_DAY - (have % PUBLISH_PER_DAY)) % PUBLISH_PER_DAY
  const newFor = (st: string, round: boolean) => (coming?.[st] == null ? null : fill(coming[st]) + (round ? 0 : batches * PUBLISH_PER_DAY))
  const toRound = STORES.filter((st) => stores.includes(st) && (newFor(st, true) || 0) > 0)

  const start = async (round = false) => {
    if (!stores.length || planning || checking || !coming) return
    setErr(null)
    setEmpty(null)
    setChecking(true)
    try {
      // The list first: nothing on it = nothing is started, and one line says why
      const text = await fetch("/api/opportunities", { cache: "no-store" }).then((r) => r.text())
      let ideas: { opportunities?: PlannerOpp[]; error?: string } = {}
      try { ideas = JSON.parse(text) } catch { throw new Error("Product Ideas didn't load (the database may be busy). Nothing was changed; try again in a minute.") }
      if (!Array.isArray(ideas.opportunities)) throw new Error(`Product Ideas didn't load: ${ideas.error || "no list"}. Nothing was changed.`)
      if (!hasIdeas(ideas.opportunities)) {
        setEmpty(emptyListText(await fetch("/api/opportunities/scan-all", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)))
        setChecking(false)
        return
      }
      await post({ action: "start", stores, batches: round ? 0 : batches })
      setOpen(true)
      setPlanning("Reading our stores' products…")
      // An idea picked for one store may go in the next stores too, where their own plan gives it a place and they don't
      // have it yet (owner + Kevin, 18 Dec 2026: "if a product is good for multiple stores list them on multiple";
      // one USAdrop quote then covers every store). shared: idea → its checked product link
      const shared = new Map<number, string>()
      const tried = new Set<number>() // picked for a store but not sent (gone at the competitor): not tried again
      const today = new Date().toISOString().slice(0, 10)
      // Our stores' live products, read once for every store of the run (was read again per store: every store's whole
      // public catalogue each time; audit, 20 Dec 2026)
      const [listings, importer] = await Promise.all([
        fetch("/api/listings").then((r) => r.json()).catch(() => null),
        fetch("/api/opportunities/to-importer", { cache: "no-store" }).then((r) => r.json()).catch(() => null),
      ])
      const before = (importer?.waiting || {}) as Record<string, { id: number; url: string }[]> // sent, no listing yet
      for (const st of stores) {
        // Batches are NEW products on top of what's already coming (owner, 17 Dec 2026: 1 batch made nothing because
        // every store already had a day of drafts waiting); the coming ones keep the first go-live days
        const waiting = coming[st] ?? ideas.opportunities.filter((o) => o.target_store === st && PIPELINE.includes(o.status)).length
        const wanted = fill(waiting) + (round ? 0 : batches * PUBLISH_PER_DAY)
        const early = await sentBefore(st, before[st] || [], ideas.opportunities) // sent before, never written: this run writes them
        const old = early.write.map((l) => ({ opp_id: l.id, url: l.url, title: l.title }))
        const oldNote = [old.length ? `${old.length} sent earlier ${old.length === 1 ? "is" : "are"} written too.` : "", early.left ? `${early.left} sent earlier stay${early.left === 1 ? "s" : ""} in the Product Importer (${early.unread ? "the season data didn't load, so their season couldn't be checked" : "out of season or no validated bestseller"}).` : ""].filter(Boolean).join(" ")
        const total = wanted + old.length
        try {
          if (!wanted) { await post({ action: "add", store: st, items: old, picked: 0, waiting, wanted: old.length, note: `Already round: ${waiting} coming (${waiting / PUBLISH_PER_DAY} full day${waiting === PUBLISH_PER_DAY ? "" : "s"} of ${PUBLISH_PER_DAY}). ${oldNote}`.trim() }); continue }
          const dates = publishDates(today, Math.ceil((waiting + wanted) / PUBLISH_PER_DAY), [0, 1, 2, 3, 4, 5, 6])
          setPlanning(`${storeLabel(st)}: picking ${wanted} new products…`)
          // Picks already sent for another store this run: same product link, no new approval (the idea stays on its
          // first store); the rest are approved for this store and sent. One that drops out is replaced (fill-store.ts)
          const got = await fillStore({
            store: st, wanted, shared, tried, post: postJ, step: (t) => setPlanning(`${storeLabel(st)}: ${t}`),
            pick: (amount, sent) => {
              const out = new Set(sent.map((x) => x.url))
              const open = new Map(Array.from(shared).filter(([, url]) => !out.has(url)))
              return pickChecked({ opps: ideas.opportunities!.filter((o) => !tried.has(o.id) || open.has(o.id)), store: st, days: dates.length, windowEnd: dates[dates.length - 1], amount, shared: open, checked: new Set(open.keys()), listings, sent: [...early.write, ...sent], skip: new Set(Array.from(tried).filter((id) => !open.has(id))), onStep: (t) => setPlanning(`${storeLabel(st)}: ${t}`) })
            },
          })
          const links = got.links
          // Go-live days, as the planner spreads them (deadlines first, a mix of types each day, 10 a day)
          const sentIds = new Set(links.map((l) => l.id))
          const sched = spreadOver(got.picks.filter((p) => sentIds.has(p.id)), dates, waiting)
          const dayOf = new Map(sched.days.flatMap((d) => d.items.map((o) => [o.id, d.date] as [number, string])))
          const title = new Map(got.picks.map((p) => [p.id, p.title]))
          const items = links.map((l) => ({ opp_id: l.id, url: l.url, title: title.get(l.id) || "", date: dayOf.get(l.id) }))
          const dated = items.filter((i) => i.date).map((i) => ({ opp_id: i.opp_id, title: i.title, date: i.date }))
          const saved = dated.length ? await postJ("/api/upload-schedule", { store: st, items: dated }) : {}
          if (saved.error) setErr((x) => [x, `${storeLabel(st)}: go-live days not saved (${saved.error}). Its listings are still made.`].filter(Boolean).join(" ")) // audit, 22 Dec 2026
          // Short = why, in the server's own words (never "no competitor sells it any more" for a product that went elsewhere)
          const why = links.length < wanted ? [...got.notes.filter((n) => !n.startsWith("Every product below")).slice(0, 3), notSentText(got.notSent)] : []
          await post({ action: "add", store: st, items: [...old, ...items], picked: got.picks.length, waiting, wanted: total, note: [oldNote, got.reused ? `${got.reused} also picked for another store (one quote for both).` : "", ...why].filter(Boolean).join(" ") })
        } catch (e) {
          // The new ones failed: what was sent before is still written
          await post({ action: "add", store: st, items: old, picked: 0, wanted: total, ...(old.length ? { note: `New products not picked: ${e instanceof Error ? e.message : String(e)}` } : {}), ...(old.length ? {} : { error: e instanceof Error ? e.message : String(e) }) }).catch(() => null)
        }
      }
      setPlanning("Starting the server run…")
      await post({ action: "go" })
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
    setPlanning(null)
    setChecking(false)
    load()
  }

  const retry = async () => {
    setErr(null)
    setChecking(true)
    await post({ action: "retry" }).catch((e) => setErr(e instanceof Error ? e.message : String(e)))
    setChecking(false)
    load()
  }
  const stop = async () => { await post({ action: "stop" }).catch((e) => setErr(String(e))); load() }

  const count = (st: string, s: ItemState[]) => (run?.items || []).filter((i) => i.store === st && s.includes(i.state)).length
  const problems = (run?.items || []).filter((i) => i.state === "error" || i.state === "needs_check" || i.state === "approved")
  // The same reason 4 times or more = one line with how many per store
  const sameNote = new Map<string, Item[]>()
  for (const i of problems) { const k = `${i.state}|${i.note || i.state}`; sameNote.set(k, [...(sameNote.get(k) || []), i]) }
  const groups = Array.from(sameNote.values()).filter((g) => g.length >= 4).sort((a, b) => b.length - a.length)
  const single = problems.filter((i) => !groups.some((g) => g.includes(i)))
  const failed = problems.filter((i) => i.state === "error").length
  const box = { background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }
  const showRun = run && (active || planning || (run.id !== hidden && run.finished_at && Date.now() - Date.parse(run.finished_at) < (failed ? 7 * 24 : 24) * 3_600_000)) // failed ones can be tried again for a week

  return (
    <div ref={box0} className="glass rounded-2xl mb-4 scroll-mt-4" style={{ padding: "14px var(--space-card)" }}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-2">
          <div className="text-[14px] font-medium" style={{ color: "var(--text)" }}>Full process: steps 3 to 7</div>
          <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>Picks, writes, checks and drafts new products for every store you tick. Nothing goes live until you Put live below.</div>
        </div>
        <span className="flex-1" />
        {!active && !planning && <button onClick={() => setOpen(!open)} className="text-[12.5px]" style={{ color: "#64b5ff" }}>{open ? "Hide" : "Open"}</button>}
        {active && !planning && <Button size="sm" onClick={stop} title="Stops after the listings being written now; drafts already made stay">Stop</Button>}
      </div>

      {open && !active && !planning && (
        <div className="mt-3 flex flex-wrap items-center gap-2 text-[12.5px]">
          <span style={{ color: "var(--text-dim)" }}>Stores:</span>
          {STORES.map((s) => (
            <button type="button" className="chip" aria-pressed={stores.includes(s)} key={s} onClick={() => setStores((xs) => (xs.includes(s) ? xs.filter((x) => x !== s) : [...xs, s]))}>{storeLabel(s)}</button>
          ))}
          <span className="ml-2" style={{ color: "var(--text-dim)" }}>Batches:</span>
          {BATCHES.map((n) => <button type="button" className="chip" aria-pressed={batches === n} key={n} onClick={() => setBatches(n)}>{n}</button>)}
          <Button size="sm" variant="primary" className="ml-auto" onClick={() => start(false)} disabled={!stores.length || !coming || checking} title={coming ? undefined : "Loading the store counts…"}>
            {checking ? "Checking Product Ideas…" : "Run the full process"}
          </Button>
          {/* What each store gets: always ends on a round 10/20/30 (coming → coming + new) */}
          <div className="basis-full text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            {!coming ? "Loading the store counts…" : <>Makes {stores.map((st) => { const n = newFor(st, false) || 0; return `${storeLabel(st)} ${n} new (${coming[st]} → ${coming[st] + n})` }).join(" · ")}. Always ends on a round 10.</>}
          </div>
          {coming && (
            <div className="basis-full flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
              <span>Round up only:</span>
              <span>{toRound.length ? toRound.map((st) => `${storeLabel(st)} +${newFor(st, true)} (${coming[st]} → ${coming[st] + (newFor(st, true) || 0)})`).join(" · ") : "every ticked store is already on a round 10"}</span>
              <Button size="sm" onClick={() => start(true)} disabled={!toRound.length || checking} title="Only fills each store's last half-full day, so it's on a round 10/20/30">Round up</Button>
            </div>
          )}
        </div>
      )}
      {empty && <div className="mt-3"><Notice tone="warning">{empty} <Link href="/opportunities" style={{ color: "#64b5ff" }}>Open Product Ideas →</Link></Notice></div>}
      {err && <div className="mt-3"><Notice tone="error">{err}</Notice></div>}
      {readErr && !err && <div className="mt-3"><Notice tone="warning">{readErr.slice(0, 160)}. It tries again by itself.</Notice></div>}

      {showRun && run && (() => {
        const made = run.items.filter((i) => i.state === "draft").length
        const total = run.items.length
        const left = run.items.filter((i) => i.state === "waiting" || i.state === "writing").length
        const look = problems.length
        const at = (iso?: string) => new Date(iso || run.started_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
        const perStore = run.stores.map((st) => `${storeLabel(st)} ${count(st, ["draft"])}`).join(" · ")
        // One status line that says plainly where it is: planning, running, done (with what it made), nothing made, stopped
        const s = planning ? { tone: "#64b5ff", tag: "Planning", text: `${planning} Keep this page open until it says Running (about a minute per store).` }
          : run.phase === "planning" ? { tone: "#64b5ff", tag: "Planning", text: "Planning in another tab or window." }
          : run.phase === "working" ? { tone: "#64b5ff", tag: "Running", text: `${made} of ${total} drafts made, ${left} still being written and checked (${perStore}). It runs on the server: you can close this page.` }
          : run.phase === "stopped" ? { tone: "#98989d", tag: "Stopped", text: `Stopped at ${at(run.finished_at)}: ${made} drafts made. The rest stays on the Product Importer.` }
          : made > 0 ? { tone: "#30d158", tag: "Done", text: `Finished at ${at(run.finished_at)}: ${made} new Shopify draft${made === 1 ? "" : "s"} made (${perStore})${look ? `, ${look} need a look (below)` : ""}.${run.sheet?.added ? ` ${run.sheet.added} put in USAdrop's quote sheet.` : ""} Next: Put live in the store cards below, 10 a day.` }
          : { tone: "#ff9f0a", tag: "Done, nothing made", text: `Finished at ${at(run.finished_at)}, but no new drafts were made${groups[0]?.[0].state === "error" ? `: ${groups[0].length} of ${total} failed because ${(groups[0][0].note || "of an error").replace(/\.$/, "")}.` : ": see each store below."}${total ? "" : " Run it again to make new products."}` }
        return (
          <div className="mt-3 text-[12.5px]" style={{ color: "var(--text)" }}>
            <div className="callout flex flex-wrap items-start gap-3 mb-2">
              <span className="px-2 py-[2px] rounded-full text-[11.5px] font-medium whitespace-nowrap" style={{ background: `${s.tone}26`, color: s.tone }}>{s.tag}</span>
              <span className="flex-1 min-w-[240px]">{s.text}{run.sheet?.error ? <span style={{ color: "#ff9f0a" }}> USAdrop&apos;s sheet: {run.sheet.error}</span> : null}</span>
              {!active && !planning && failed > 0 && <Button size="sm" variant="primary" onClick={retry} disabled={checking} title="Writes the failed listings again and makes their Shopify drafts. Nothing goes live.">{checking ? "Checking…" : `Try the ${failed} failed again`}</Button>}
              {!active && !planning && <button onClick={() => { try { localStorage.setItem("fullprocess-hidden", run.id) } catch { /* private mode */ } setHidden(run.id) }} className="text-[11.5px]" style={{ color: "#64b5ff" }}>Hide result</button>}
            </div>
            <div className="grid gap-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 200px), 1fr))" }}>
              {run.stores.map((st) => {
                const p = run.plan[st]
                const n = run.items.filter((i) => i.store === st).length
                const d = count(st, ["draft"])
                const short = !!p?.wanted && n < p.wanted
                const doneStore = !!p && n > 0 && d + count(st, ["needs_check", "approved", "error"]) === n
                return (
                  <div key={st} className="rounded-lg p-3" style={box}>
                    <div className="font-semibold">{storeLabel(st)}</div>
                    {!p ? <div style={{ color: "var(--text-dim)" }}>{planning ? "waiting to be planned" : "not planned"}</div>
                      : p.error ? <div style={{ color: "#ff453a" }}>Not done: {p.error}</div>
                      : !n ? <div style={{ color: p.wanted === 0 ? "var(--text-dim)" : "#ff9f0a" }}>{p.note || "Nothing new made."}</div>
                      : <>
                        <div className="text-[18px] font-bold" style={{ color: doneStore ? (short || d < n ? "#ff9f0a" : "#30d158") : "var(--text)" }}>{d} <span className="text-[11.5px] font-normal" style={{ color: "var(--text-dim)" }}>of {n} new drafts made{doneStore ? (short ? `, ${p.wanted} wanted` : d < n ? "" : ": done") : ""}</span></div>
                        <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                          {([[p.waiting || 0, "were already waiting"], [count(st, ["writing"]), "being written"], [count(st, ["waiting"]), "in the queue"], [count(st, ["needs_check"]), "to check", "#ff9f0a"], [count(st, ["approved"]), "approved, no draft yet", "#facc15"], [count(st, ["error"]), "failed", "#ff453a"]] as [number, string, string?][])
                            .filter(([k]) => k).map(([k, text, color], x) => <span key={text}>{x ? " · " : ""}<span style={color ? { color } : undefined}>{k} {text}</span></span>)}
                        </div>
                        {short ? <div className="text-[11.5px] mt-0.5" style={{ color: "#ff9f0a" }}>{n} of {p.wanted} wanted: {p.note || "not enough strong candidates"}</div> : null}
                      </>}
                  </div>
                )
              })}
            </div>
          {problems.length > 0 && (
            <FoldLine plain className="mt-2" color="#ff9f0a" title={`${problems.length} need${problems.length === 1 ? "s" : ""} a look`}>
              <div className="mt-1 space-y-0.5 text-[12px]">
                {groups.map((g) => (
                  <div key={`${g[0].state}|${g[0].note}`}><span style={{ color: "var(--text-dim)" }}>{run.stores.map((st) => [st, g.filter((i) => i.store === st).length] as const).filter(([, k]) => k).map(([st, k]) => `${storeLabel(st)} ${k}`).join(" · ")}: </span><span style={{ color: g[0].state === "error" ? "#ff453a" : "#facc15" }}>{g[0].note || g[0].state}</span></div>
                ))}
                {single.map((i) => (
                  <div key={`${i.store}|${i.opp_id}`}><span style={{ color: "var(--text-dim)" }}>{storeLabel(i.store)} · </span>{i.title.slice(0, 70)}: <span style={{ color: i.state === "error" ? "#ff453a" : "#facc15" }}>{i.note || i.state}</span>
                    {i.state === "needs_check" && <a href="/product-importer" className="ml-1" style={{ color: "#64b5ff" }}>open →</a>}</div>
                ))}
              </div>
            </FoldLine>
          )}
          </div>
        )
      })()}
    </div>
  )
}
