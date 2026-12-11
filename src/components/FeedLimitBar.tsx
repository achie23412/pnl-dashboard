"use client"
// Google feed change limit for today, per Google store: target 15% of the store's feed products, never over 20%; they may
// change per day (price, title, photo, draft, publish; counted on GMC Health, including changes made
// in Shopify outside the dashboard). Shown on every page that changes the feed.
import { useCallback, useEffect, useRef, useState } from "react"
import { useLiveReload } from "@/lib/live"
import { STORE_COLORS } from "@/lib/constants"
import { EmbeddedShell } from "@/components/PageShell"
import { useContext } from "react"

type Usage = { store: string; limit: number; hard: number; changed: number; drafts: number; max_drafts: number; outside: number }
type Room = { limit: number; hard?: number; used: number; drafts: number; draftsLeft: number; outside: number }
const ORDER = ["Susan & Allen", "Carter & Collins", "Walsh & Farley", "Helen Downey"]

export function FeedLimitBar(props: { className?: string; force?: boolean }) {
  // Inside Product Actions the page shows the bar once above the tabs
  if (useContext(EmbeddedShell) && !props.force) return null
  return <FeedLimitBarInner className={props.className} />
}

function FeedLimitBarInner({ className = "mb-4" }: { className?: string }) {
  const [rows, setRows] = useState<Usage[] | null>(null)
  const [at, setAt] = useState<string | null>(null)
  // Same numbers on every page: /api/feed-watch re-reads Shopify first when the last check is over
  // 10 minutes old, so changes made in Shopify (by hand, Kopy, an app) are counted too
  const load = useCallback((fast = false) => fetch(`/api/feed-watch?sync=${fast ? "fast" : "1"}`, { cache: "no-store" }).then((r) => r.json()).then((j) => {
    const room = (j.room || {}) as Record<string, Room>
    const list = Object.keys(room).map((store) => ({ store, limit: room[store].limit, hard: room[store].hard || room[store].limit, changed: room[store].used, drafts: room[store].drafts, max_drafts: room[store].drafts + room[store].draftsLeft, outside: room[store].outside }))
    list.sort((a, b) => (ORDER.indexOf(a.store) + 99) % 99 - (ORDER.indexOf(b.store) + 99) % 99)
    if (list.length) setRows(list)
    setAt(j.checked_at || null)
  }).catch(() => {}), [])
  useEffect(() => {
    load()
    // Shopify itself (changes made outside the dashboard): re-read every 2 minutes while the page is open
    const t = setInterval(() => { if (document.visibilityState === "visible") load(true) }, 2 * 60 * 1000)
    return () => clearInterval(t)
  }, [load])
  // Direct: every 3 seconds ask whether anything changed (any tab, device, the morning run, a Shopify re-check);
  // only then reload the numbers. Also straight away when you come back to the tab.
  const stamp = useRef<string | null>(null)
  useEffect(() => {
    const check = () => {
      if (document.visibilityState !== "visible") return
      fetch("/api/feed-watch?v=1", { cache: "no-store" }).then((r) => r.json()).then((j) => {
        if (stamp.current !== null && j.v !== stamp.current) load()
        stamp.current = j.v
      }).catch(() => {})
    }
    const t = setInterval(check, 3000)
    const vis = () => { if (document.visibilityState === "visible") { check(); load() } }
    document.addEventListener("visibilitychange", vis)
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis) }
  }, [load])
  useLiveReload(() => load())
  // Batches being applied right now (any tab or device, api/product-actions/run): shown in the bar as a blue
  // "still being done" part after the green (owner, 11 Dec 2026). Polls every 5 s while one runs, else every 30 s.
  const [runs, setRuns] = useState<Record<string, { total: number; ok: number; failed: number }>>({})
  const busy = Object.keys(runs).length > 0
  const loadRuns = useCallback(() => fetch("/api/product-actions/run", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => {
    if (!j) return
    const next: Record<string, { total: number; ok: number; failed: number }> = {}
    for (const r of (j.runs || []) as { store: string; total: number; ok: number; failed: number; stale?: boolean; finished?: boolean }[]) if (!r.stale && !r.finished) next[r.store] = { total: r.total, ok: r.ok, failed: r.failed }
    setRuns((prev) => { if (Object.keys(prev).length && !Object.keys(next).length) load(); return next })
  }).catch(() => {}), [load])
  useEffect(() => {
    loadRuns()
    const t = setInterval(loadRuns, busy ? 5000 : 30000)
    return () => clearInterval(t)
  }, [loadRuns, busy])
  // The tab that runs the batch tells the bar at once (no 5 s wait)
  useEffect(() => {
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ store: string; total: number; ok: number; failed: number; finished?: boolean }>).detail
      setRuns((p) => { const n = { ...p }; if (d.finished) delete n[d.store]; else n[d.store] = { total: d.total, ok: d.ok, failed: d.failed }; return n })
      if (d.finished) setTimeout(load, 1500)
    }
    window.addEventListener("apply-run", h)
    return () => window.removeEventListener("apply-run", h)
  }, [load])
  // Approve and apply: Shopify confirmed n changes, so the bar moves now (the server count follows a moment later)
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const h = (e: Event) => {
      const d = (e as CustomEvent<{ store: string; n: number }>).detail
      setRows((rs) => rs && rs.map((r) => (r.store === d.store ? { ...r, changed: r.changed + d.n } : r)))
      clearTimeout(t); t = setTimeout(load, 4000)
    }
    window.addEventListener("feed-applied", h)
    return () => { window.removeEventListener("feed-applied", h); clearTimeout(t) }
  }, [load])
  if (!rows || rows.length === 0) return null
  return (
    <div className={`glass rounded-2xl px-4 py-3 ${className}`}>
      <div className="flex items-center justify-between mb-2">
        <div className="text-[12.5px] font-semibold" style={{ color: "var(--text)" }}>
          Google feed changes today <span className="font-normal" style={{ color: "var(--text-dim)" }}>· target 15% of each store&apos;s feed per day, never over 20%</span>
          <span className="ml-3 inline-flex items-center gap-3 text-[11px] font-normal" style={{ color: "var(--text-dim)" }}>
            <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-[6px] rounded-full" style={{ background: "var(--green)" }} />changed, confirmed by Shopify</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block w-3 h-[6px] rounded-full" style={{ background: "rgba(255,255,255,0.45)" }} />applied, not confirmed yet</span>
            <span className="inline-flex items-center gap-1"><span className="inline-block w-[2px] h-[10px] rounded" style={{ background: "rgba(255,255,255,0.55)" }} />15% target</span>
          </span>
        </div>
        <span className="flex items-center gap-3">
          {at && <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>Shopify checked {new Date(at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</span>}
          <a href="/gmc-health" className="text-[11.5px] underline" style={{ color: "#64b5ff" }}>GMC Health →</a>
        </span>
      </div>
      <div className="grid gap-x-6 gap-y-2" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(210px, 1fr))" }}>
        {rows.map((s) => {
          const left = s.limit ? Math.max(0, s.limit - s.changed) : 0
          const hardLeft = s.hard ? Math.max(0, s.hard - s.changed) : 0
          // Bar is drawn against the 20% maximum, with a mark at the 15% target
          const pct = s.hard ? Math.min(100, (s.changed / s.hard) * 100) : 0
          const targetAt = s.hard ? Math.min(100, (s.limit / s.hard) * 100) : 75
          const full = s.hard > 0 && s.changed >= s.hard
          const past = s.limit > 0 && s.changed >= s.limit
          const run = runs[s.store]
          const pending = run ? Math.max(0, run.total - run.ok - run.failed) : 0
          const pendPct = s.hard ? Math.min(100 - pct, (pending / s.hard) * 100) : 0
          const color = full ? "var(--red)" : past ? "#fb923c" : s.limit && s.changed >= s.limit * 0.75 ? "#fbbf24" : "var(--green)"
          return (
            <div key={s.store} title={s.outside ? `${s.outside} of these were changed in Shopify outside the dashboard` : undefined}>
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="inline-flex items-center gap-1.5" style={{ color: "var(--text-muted)" }}>
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[s.store] || "#666" }} />{s.store}
                </span>
                <span className="tabular-nums px-2 py-[1px] rounded-full text-[11px] font-medium" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}>
                  {run ? `applying ${run.ok + run.failed} of ${run.total}` : !s.limit ? "—" : full ? "20% max reached" : past ? `target met · ${hardLeft} to max` : `${left} left`}
                </span>
              </div>
              <div className="relative h-[6px] rounded-full mt-1.5" style={{ background: "rgba(255,255,255,0.06)" }}>
                <div className="absolute left-0 top-0 h-[6px] rounded-full" style={{ width: `${pct}%`, minWidth: s.changed ? 6 : 0, background: "var(--green)", transition: "width .4s" }} title={`${s.changed} changed in Shopify (confirmed)`} />
                {pending > 0 && <div className="absolute top-0 h-[6px] rounded-full animate-pulse" style={{ left: `${pct}%`, width: `${pendPct}%`, background: "rgba(255,255,255,0.45)", transition: "left .4s, width .4s" }} title={`${pending} applied, not confirmed by Shopify yet`} />}
                {s.limit > 0 && <span className="absolute top-[-2px] h-[10px] w-[2px] rounded" style={{ left: `${targetAt}%`, background: "rgba(255,255,255,0.55)" }} title="15% target" />}
              </div>
              <div className="text-[10.5px] mt-1" style={{ color: "var(--text-dim)" }}>
                {!s.limit ? "Limit shows after the first GMC sync" : full ? `${s.changed} changed: 20% max (${s.hard}) reached, everything waits until tomorrow` : past ? `${s.changed} changed: 15% target (${s.limit}) met, only urgent ones up to ${s.hard}` : `${s.changed} of ${s.limit} changed (max ${s.hard})`}
                {s.limit ? ` · drafts ${s.drafts} of ${s.max_drafts}` : ""}
              </div>
              {run && (
                <div className="text-[10.5px] mt-0.5" style={{ color: "var(--text-muted)" }}>
                  Applying now: <b style={{ color: "var(--green)" }}>{run.ok} confirmed</b>{run.failed ? <>, <b style={{ color: "var(--red)" }}>{run.failed} failed</b></> : null}, <b style={{ color: "var(--text)" }}>{pending} not confirmed yet</b>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
