"use client"
// Full process button on Product Launch (owner, 17 Dec 2026: "make a button on this page that does the full process, we
// have enough comps for now: Seasons → Product Ideas → Product Importer → Ready for Quotation → Product Launch, for all
// stores, and I can choose how many batches"). 1 batch = 10 NEW products per store on top of what's coming, plus what
// fills the last half-full day, so a store always ends on a round 10/20/30 (owner, 17 Dec 2026: "we should have round
// batches 10/20/30 etc always"). "Round up" only fills the last half-full day (21 coming → 9 new → 30).
// "Coming" = the store card's own count below (open listings not out of stock + sent to the importer).
// Everything runs on the server, this page only shows how far it is (owner, 1 Jan 2027; lib/pipeline-run.ts):
//   Planning (~1 minute per store): each store's batches are picked with the planner's own rules (sales mix, season,
//   every product link checked live at the competitor), approved and sent to the Product Importer, with their go-live days.
//   Running: every listing written, GMC-checked and approved, which makes the Shopify DRAFT (price, sizes, size chart,
//   collections); USAdrop's quote sheet gets every product waiting for a quote.
// Nothing goes live here: the store cards below put them live, 10 a day per store.
import Link from "next/link"
import { FoldLine } from "@/components/Section"
import { storeLabel } from "@/lib/constants"
import { useCallback, useEffect, useRef, useState } from "react"
import { fillDay, PLANNER_STORES, PUBLISH_PER_DAY } from "@/lib/upload-plan"
import { useLiveReload } from "@/lib/live"
import { emptyListText } from "@/lib/idea-list"
import { Button, Notice } from "@/components/ui"

type ItemState = "waiting" | "writing" | "draft" | "approved" | "needs_check" | "error"
type Item = { opp_id: number; store: string; url: string; title: string; date?: string; job_id?: number; state: ItemState; note?: string }
type Run = {
  id: string; started_at: string; stores: string[]; batches: number; phase: "planning" | "working" | "done" | "stopped"
  items: Item[]; plan: Record<string, { picked: number; note?: string; error?: string; waiting?: number; wanted?: number }>; finished_at?: string; sheet?: { added: number; error?: string }
  step?: string; warn?: string[]
}
const STORES = Object.keys(PLANNER_STORES)
const BATCHES = [1, 2, 3, 4, 5, 7, 10, 14]
const post = (body: unknown) => fetch("/api/pipeline", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  .then(async (r) => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`); return j })

export function FullProcess({ onChanged, coming }: { onChanged?: () => void; coming?: Record<string, number> }) {
  const [open, setOpen] = useState(false)
  const [stores, setStores] = useState<string[]>(STORES)
  const [batches, setBatches] = useState(1)
  const [run, setRun] = useState<Run | null>(null)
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
    if (!active) return
    const t = setInterval(load, 4000)
    return () => clearInterval(t)
  }, [active, load])

  // New products for a store: what fills the last half-full day to a round 10, plus 10 per batch (round = only the fill)
  const newFor = (st: string, round: boolean) => (coming?.[st] == null ? null : fillDay(coming[st]) + (round ? 0 : batches * PUBLISH_PER_DAY))
  const toRound = STORES.filter((st) => stores.includes(st) && (newFor(st, true) || 0) > 0)

  const start = async (round = false) => {
    if (!stores.length || active || checking || !coming) return
    setErr(null)
    setEmpty(null)
    setChecking(true)
    try {
      // Product Ideas first: nothing to pick there = nothing is started, and one line says why. Asked with one short
      // question, not the whole list (owner, 2 Jan 2027); fresh: never an answer the browser kept
      const text = await fetch("/api/opportunities?usable=1&fresh=1", { cache: "no-store" }).then((r) => r.text())
      let ideas: { usable?: boolean; error?: string } = {}
      try { ideas = JSON.parse(text) } catch { throw new Error("Product Ideas didn't load (the database may be busy). Nothing was changed; try again in a minute.") }
      if (typeof ideas.usable !== "boolean") throw new Error(`Product Ideas didn't load: ${ideas.error || "no list"}. Nothing was changed.`)
      if (!ideas.usable) {
        setEmpty(emptyListText(await fetch("/api/opportunities/scan-all", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)))
        setChecking(false)
        return
      }
      const started = await post({ action: "start", stores, batches: round ? 0 : batches, coming: Object.fromEntries(stores.map((st) => [st, coming[st]])) })
      setRun(started.run)
      setOpen(true)
    } catch (e) {
      // The answer can get lost while the server did start: the run itself says so a moment later
      setErr(e instanceof TypeError ? "No answer from the dashboard. If it did start, it shows here in a moment." : e instanceof Error ? e.message : String(e))
    }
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
  const showRun = run && (active || (run.id !== hidden && run.finished_at && Date.now() - Date.parse(run.finished_at) < (failed ? 7 * 24 : 24) * 3_600_000)) // failed ones can be tried again for a week

  return (
    <div ref={box0} className="glass rounded-2xl mb-4 scroll-mt-4" style={{ padding: "14px var(--space-card)" }}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="mr-2">
          <div className="text-[14px] font-medium" style={{ color: "var(--text)" }}>Full process: steps 3 to 7</div>
          <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>Picks, writes, checks and drafts new products for every store you tick. Nothing goes live until you Put live below.</div>
        </div>
        <span className="flex-1" />
        {!active && <button onClick={() => setOpen(!open)} className="text-[12.5px]" style={{ color: "#64b5ff" }}>{open ? "Hide" : "Open"}</button>}
        {active && <Button size="sm" onClick={stop} title="Stops after the listings being written now; drafts already made stay">Stop</Button>}
      </div>

      {open && !active && (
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
        const s = run.phase === "planning" ? { tone: "#64b5ff", tag: "Planning", text: `${run.step || "Starting…"} About a minute per store. It runs on the server: you can close this page.` }
          : run.phase === "working" ? { tone: "#64b5ff", tag: "Running", text: `${made} of ${total} drafts made, ${left} still being written and checked (${perStore}). It runs on the server: you can close this page.` }
          : run.phase === "stopped" ? { tone: "#98989d", tag: "Stopped", text: `Stopped at ${at(run.finished_at)}: ${made} drafts made. The rest stays on the Product Importer.` }
          : made > 0 ? { tone: "#30d158", tag: "Done", text: `Finished at ${at(run.finished_at)}: ${made} new Shopify draft${made === 1 ? "" : "s"} made (${perStore})${look ? `, ${look} need a look (below)` : ""}.${run.sheet?.added ? ` ${run.sheet.added} put in USAdrop's quote sheet.` : ""} Next: Put live in the store cards below, 10 a day.` }
          : { tone: "#ff9f0a", tag: "Done, nothing made", text: `Finished at ${at(run.finished_at)}, but no new drafts were made${groups[0]?.[0].state === "error" ? `: ${groups[0].length} of ${total} failed because ${(groups[0][0].note || "of an error").replace(/\.$/, "")}.` : ": see each store below."}${total ? "" : " Run it again to make new products."}` }
        return (
          <div className="mt-3 text-[12.5px]" style={{ color: "var(--text)" }}>
            <div className="callout flex flex-wrap items-start gap-3 mb-2">
              <span className="px-2 py-[2px] rounded-full text-[11.5px] font-medium whitespace-nowrap" style={{ background: `${s.tone}26`, color: s.tone }}>{s.tag}</span>
              <span className="flex-1 min-w-[240px]">{s.text}{run.sheet?.error ? <span style={{ color: "#ff9f0a" }}> USAdrop&apos;s sheet: {run.sheet.error}</span> : null}{run.warn?.length ? <span style={{ color: "#ff9f0a" }}> {run.warn.join(" ")}</span> : null}</span>
              {!active && failed > 0 && <Button size="sm" variant="primary" onClick={retry} disabled={checking} title="Writes the failed listings again and makes their Shopify drafts. Nothing goes live.">{checking ? "Checking…" : `Try the ${failed} failed again`}</Button>}
              {!active && <button onClick={() => { try { localStorage.setItem("fullprocess-hidden", run.id) } catch { /* private mode */ } setHidden(run.id) }} className="text-[11.5px]" style={{ color: "#64b5ff" }}>Hide result</button>}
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
                    {!p ? <div style={{ color: "var(--text-dim)" }}>{run.phase === "planning" ? "waiting to be planned" : "not planned"}</div>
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
