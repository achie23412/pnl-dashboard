"use client"
// Google feed change limit for today, per Google store: target 15% of the store's feed products, never over 20%; they may
// change per day (price, title, photo, draft, publish; counted on GMC Health, including changes made
// in Shopify outside the dashboard). Shown on every page that changes the feed.
import { useCallback, useEffect, useState } from "react"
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
  const load = useCallback(() => fetch("/api/feed-watch?sync=1", { cache: "no-store" }).then((r) => r.json()).then((j) => {
    const room = (j.room || {}) as Record<string, Room>
    const list = Object.keys(room).map((store) => ({ store, limit: room[store].limit, hard: room[store].hard || room[store].limit, changed: room[store].used, drafts: room[store].drafts, max_drafts: room[store].drafts + room[store].draftsLeft, outside: room[store].outside }))
    list.sort((a, b) => (ORDER.indexOf(a.store) + 99) % 99 - (ORDER.indexOf(b.store) + 99) % 99)
    if (list.length) setRows(list)
    setAt(j.checked_at || null)
  }).catch(() => {}), [])
  useEffect(() => {
    load()
    const t = setInterval(load, 5 * 60 * 1000)
    return () => clearInterval(t)
  }, [load])
  useLiveReload(load)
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
          const color = full ? "var(--red)" : past ? "#fb923c" : s.limit && s.changed >= s.limit * 0.75 ? "#fbbf24" : "var(--green)"
          return (
            <div key={s.store} title={s.outside ? `${s.outside} of these were changed in Shopify outside the dashboard` : undefined}>
              <div className="flex items-center justify-between text-[11.5px]">
                <span className="inline-flex items-center gap-1.5" style={{ color: "var(--text-muted)" }}>
                  <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[s.store] || "#666" }} />{s.store}
                </span>
                <span className="tabular-nums px-2 py-[1px] rounded-full text-[11px] font-medium" style={{ color, background: `color-mix(in srgb, ${color} 14%, transparent)` }}>
                  {!s.limit ? "—" : full ? "20% max reached" : past ? `target met · ${hardLeft} to max` : `${left} left`}
                </span>
              </div>
              <div className="relative h-[6px] rounded-full mt-1.5" style={{ background: "rgba(255,255,255,0.06)" }}>
                <div className="h-[6px] rounded-full" style={{ width: `${pct}%`, minWidth: s.changed ? 6 : 0, background: color }} />
                {s.limit > 0 && <span className="absolute top-[-2px] h-[10px] w-[2px] rounded" style={{ left: `${targetAt}%`, background: "rgba(255,255,255,0.55)" }} title="15% target" />}
              </div>
              <div className="text-[10.5px] mt-1" style={{ color: "var(--text-dim)" }}>
                {!s.limit ? "Limit shows after the first GMC sync" : full ? `${s.changed} changed: 20% max (${s.hard}) reached, everything waits until tomorrow` : past ? `${s.changed} changed: 15% target (${s.limit}) met, only urgent ones up to ${s.hard}` : `${s.changed} of ${s.limit} changed (max ${s.hard})`}
                {s.limit ? ` · drafts ${s.drafts} of ${s.max_drafts}` : ""}
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
