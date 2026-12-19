"use client"
// Competitor monthly visitors (TrendTrack) per season category, and the "Peak starting" alerts.
// Used on the Season Board (chart + alerts) and the Main Hub (alerts only).
import { useEffect, useMemo, useState } from "react"
import { safeHref } from "@/lib/safe-href"
import { Panel, Badge, Button, Notice, Loading, TH, TD, ROW_BORDER } from "@/components/ui"
import type { SeasonLine, PeakAlert } from "@/lib/competitor-visits"

export type SeasonVisitsData = {
  lines: SeasonLine[]
  alerts: PeakAlert[]
  months: string[]
  lastSnapshot: string | null
  rule: { risePct: number; peakWeeks: number; minVisits: number; minStores: number }
  error?: string
}

let pending: Promise<SeasonVisitsData> | null = null
export function useSeasonVisits(): { data: SeasonVisitsData | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<SeasonVisitsData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [n, setN] = useState(0)
  useEffect(() => {
    let live = true
    if (n > 0) pending = null
    ;(pending ??= fetch("/api/season-visits").then((r) => r.json()))
      .then((j) => {
        if (!live) return
        if (j.error) setError(j.error)
        setData(j)
      })
      .catch((e) => {
        pending = null
        if (live) setError(e instanceof Error ? e.message : String(e))
      })
    return () => {
      live = false
    }
  }, [n])
  return { data, error, reload: () => setN((x) => x + 1) }
}

const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)))
const mon = (m: string) => new Date(m + "T12:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "2-digit" })

// "Peak starting" alerts. compact = Main Hub (one line each, links to the Season Board).
export function PeakAlerts({ data, market, compact }: { data: SeasonVisitsData | null; market?: string; compact?: boolean }) {
  const [open, setOpen] = useState<string | null>(null)
  if (!data?.alerts?.length) return null
  const list = data.alerts.filter((a) => !market || a.market === market)
  if (!list.length) return null
  if (compact) {
    return (
      <>
        {list.slice(0, 3).map((a) => {
          const tip = `${a.why} · ${a.ourLive ? `push your ${a.ourLive} live products` : "nothing live yet"}${a.competitorBestsellers.length ? `, ${a.competitorBestsellers.length} competitor best-sellers to copy` : ""}`
          return (
            <div key={`${a.market}|${a.category}`} className="attention-row" title={tip}>
              <span className="w-2 h-2 rounded-full shrink-0" style={{ background: "var(--orange)" }} />
              <span className="attention-label text-[12.5px] shrink-0" style={{ color: "var(--text-dim)" }}>{a.kind === "rising" ? "Peak starting" : "Peak soon"}</span>
              <span className="text-[14.5px] font-medium tracking-[-0.01em]" style={{ color: "var(--text)" }}>{a.category} · {a.market}</span>
              <span className="text-[13px] min-w-0 truncate" style={{ color: "var(--text-muted)" }}>{a.why.replace(/\s*\([^)]*\)\s*$/, "")}</span>
            </div>
          )
        })}
        {list.length > 3 && <div className="attention-row text-[12.5px]" style={{ color: "var(--text-dim)" }}>+{list.length - 3} more on Seasons</div>}
      </>
    )
  }
  return (
    <div className="glass rounded-2xl mb-4" style={{ padding: "14px var(--space-card)" }}>
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
        <span className="text-[14px] font-medium" style={{ color: "var(--text)" }}>Peak starting <span className="tabular-nums" style={{ color: "var(--text-dim)" }}>{list.length}</span></span>
      </div>
      {list.slice(0, 20).map((a) => {
        const key = `${a.market}|${a.category}`
        return (
          <div key={key} className="py-1.5 text-[12.5px]" style={{ borderTop: "1px solid rgba(255,255,255,0.05)" }}>
            <div className="flex flex-wrap items-center gap-2 cursor-pointer" onClick={() => setOpen(open === key ? null : key)}>
              <Badge tone={a.kind === "rising" ? "green" : "amber"}>{a.kind === "rising" ? "Rising" : "Peak soon"}</Badge>
              <span className="font-medium" style={{ color: "var(--text)" }}>{a.category} · {a.market}</span>
              <span style={{ color: "var(--text-muted)" }}>{a.why}</span>
              <span style={{ color: "var(--text-dim)" }}>
                → push {a.ourLive ? `your ${a.ourLive} live ${a.category === "All fashion" ? "products" : a.category.toLowerCase()}` : `nothing live yet: add ${a.category.toLowerCase()}`}
                {a.competitorBestsellers.length ? `, ${a.competitorBestsellers.length} competitor best-sellers to copy` : ""}
              </span>
            </div>
            {open === key && (
              <div className="grid gap-3 md:grid-cols-2 mt-2 pl-1 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                <div>
                  <div className="font-semibold mb-0.5" style={{ color: "var(--text)" }}>Push budget on (live in your store)</div>
                  {a.ourExamples.length ? a.ourExamples.map((t) => <div key={t} className="truncate">{t}</div>) : <div>None live: list a test batch of 15 (see What to list next below).</div>}
                  {a.ourLive > a.ourExamples.length && <div style={{ color: "var(--text-dim)" }}>+{a.ourLive - a.ourExamples.length} more</div>}
                </div>
                <div>
                  <div className="font-semibold mb-0.5" style={{ color: "var(--text)" }}>Add: competitor best-sellers in {a.category}</div>
                  {a.competitorBestsellers.length ? (
                    a.competitorBestsellers.map((p) => (
                      <div key={p.url} className="truncate">
                        <a href={safeHref(p.url)} target="_blank" rel="noreferrer" className="underline">{p.title}</a> <span style={{ color: "var(--text-dim)" }}>· {p.store}</span>
                      </div>
                    ))
                  ) : (
                    <div>No best-sellers found yet. Product Ideas scans competitors every day.</div>
                  )}
                </div>
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

// Small trend line per row, on its own scale (so a small category isn't flat next to "All fashion")
function Spark({ points }: { points: { month: string; visits: number }[] }) {
  const W = 90, H = 22
  if (points.length < 2) return <span className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>—</span>
  const max = Math.max(...points.map((p) => p.visits)), min = Math.min(...points.map((p) => p.visits))
  const y = (v: number) => 2 + (max === min ? 0.5 : 1 - (v - min) / (max - min)) * (H - 4)
  const up = points[points.length - 1].visits >= points[0].visits
  return (
    <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden>
      <polyline points={points.map((p, i) => `${(i / (points.length - 1)) * (W - 4) + 2},${y(p.visits)}`).join(" ")} fill="none" stroke={up ? "var(--green)" : "var(--red)"} strokeWidth={1.6} />
    </svg>
  )
}

// Season Board panel: are competitors in this market getting more visitors, per clothing type?
// One row per type: last two months, change, and what to do. TrendTrack, read every month.
export function VisitorLinesPanel({ data, error, market, onReload }: { data: SeasonVisitsData | null; error: string | null; market: string; onReload: () => void }) {
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<string | null>(null)
  const mine = useMemo(() => (data?.lines || []).filter((l) => l.market === market), [data, market])
  const months = (data?.months || []).slice(-13)
  const rise = data?.rule.risePct ?? 20

  const snapshot = async () => {
    setBusy(true)
    setMsg(null)
    const r = await fetch("/api/season-visits", { method: "POST" }).catch(() => null)
    const j = r ? await r.json().catch(() => null) : null
    setBusy(false)
    if (!r?.ok) return setMsg(j?.error || "Could not read TrendTrack")
    setMsg(`${j.refreshed} stores refreshed (${j.month})${j.histories ? `, history copied for ${j.histories}` : ""}${j.remaining ? `, ${j.remaining} left for the next run` : ""}${j.historySkipped ? ` · history skipped: ${j.historySkipped}` : ""}${j.errors?.length ? ` · ${j.errors[0]}` : ""}`)
    onReload()
  }

  const meaning = (mom: number | null) =>
    mom == null ? { tone: "grey" as const, label: "Too early", text: "Needs 2 months of numbers" }
      : mom >= rise ? { tone: "green" as const, label: "Going up", text: "Season starting: list and push these" }
      : mom <= -rise ? { tone: "red" as const, label: "Going down", text: "Season ending: spend less" }
      : { tone: "grey" as const, label: "Steady", text: "No change: keep as is" }

  return (
    <Panel
      className="mb-4"
      title={`Are competitors getting more visitors? · ${market}`}
      sub={`Total monthly website visitors of our tracked competitors in ${market}, per clothing type (TrendTrack). When a type goes up ${rise}%+ in a month, its season is starting at the stores that sell it: list and push those products. ${data?.lastSnapshot ? `Last read ${new Date(data.lastSnapshot).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}.` : "Not read from TrendTrack yet."}`}
      right={<Button size="sm" onClick={snapshot} disabled={busy}>{busy ? "Reading TrendTrack…" : "Read TrendTrack now"}</Button>}
      pad={false}
    >
      {msg && <div className="text-[11.5px] px-4 pt-2" style={{ color: "var(--text-muted)" }}>{msg}</div>}
      {error && <div className="px-4 pt-2"><Notice tone="error">Could not load competitor visitors: {error}</Notice></div>}
      {!data && !error && <div className="p-4"><Loading>Loading competitor visitors…</Loading></div>}
      {data && !mine.length && (
        <div className="p-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No competitor in {market} has visitor numbers yet. Add competitors for this market on Competitors. TrendTrack is read every morning.</div>
      )}
      {mine.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Clothing type</th>
                <th className={`${TH} text-right`} title="Tracked competitors in this type with visitor numbers">Stores</th>
                {(() => { const pts = mine[0].points.filter((p) => months.includes(p.month)); const last = pts[pts.length - 1], prev = pts[pts.length - 2]; return (<>
                  <th className={`${TH} text-right`}>{prev ? mon(prev.month) : "Month before"}</th>
                  <th className={`${TH} text-right`}>{last ? mon(last.month) : "Last month"}</th>
                </>) })()}
                <th className={`${TH} text-right`} title="Last month vs the month before, same stores">Change</th>
                <th className={`${TH} text-left`}>Trend</th>
                <th className={`${TH} text-left`}>What it means</th>
              </tr>
            </thead>
            <tbody>
              {mine.map((l) => {
                const pts = l.points.filter((p) => months.includes(p.month))
                const last = pts[pts.length - 1], prev = pts[pts.length - 2]
                const m = meaning(l.mom)
                return (
                  <tr key={l.category} style={ROW_BORDER}>
                    <td className={TD} style={{ color: "var(--text)", fontWeight: l.category === "All fashion" ? 600 : 400 }}>{l.category === "All fashion" ? "All fashion (every tracked store)" : l.category}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{l.stores}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{prev ? k(prev.visits) : "—"}</td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{last ? k(last.visits) : "—"}</td>
                    <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: l.mom == null ? "var(--text-dim)" : l.mom > 0 ? "var(--green)" : "var(--red)" }}>{l.mom == null ? "—" : `${l.mom > 0 ? "+" : ""}${l.mom}%`}</td>
                    <td className={TD} title={pts.map((p) => `${mon(p.month)}: ${p.visits.toLocaleString("en-GB")}`).join(" · ")}><Spark points={pts} /></td>
                    <td className={TD}><span className="inline-flex items-center gap-2"><Badge tone={m.tone}>{m.label}</Badge><span style={{ color: "var(--text-dim)" }}>{m.text}</span></span></td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          <div className="px-4 py-2 text-[10.5px]" style={{ color: "var(--text-dim)" }}>
            A store&apos;s clothing type comes from its niche on Competitors (general stores only count in All fashion). Hover a trend line for every month. Peak starting alerts = visitors up {rise}%+ month-over-month (at least {k(data?.rule.minVisits || 0)} visits, {data?.rule.minStores} stores) or within {data?.rule.peakWeeks} weeks of last year&apos;s peak month.
          </div>
        </div>
      )}
    </Panel>
  )
}

// Main Hub: the alerts for all markets, one line each.
export function HomePeakAlerts() {
  const { data } = useSeasonVisits()
  return <PeakAlerts data={data} compact />
}
