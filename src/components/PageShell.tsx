"use client"
import { SafeBoundary } from "@/components/SafeBoundary"
import { PageGuide } from "@/components/PageGuide"
import { StatTile, DeltaPill } from "@/components/ui"
import { HeroCard, heroTone } from "@/components/HeroCard"
import { More } from "@/components/Section"
import { Fragment, createContext, useContext, type CSSProperties } from "react"

// Inside a page with tabs (Product Actions) a tab's own PageShell shows no breadcrumb, title or guide:
// the host page shows those once.
export const EmbeddedShell = createContext(false)

interface StatCard {
  label: string
  value: string
  sub?: string
  color?: string
  onClick?: () => void // makes the tile a button (e.g. filters the list below)
  hint?: string // on hover: what a click does, or where the number comes from
  active?: boolean // shown with a blue ring while its filter is on
  delta?: { pct: number; good: boolean } | null // green/red % pill vs the previous period
}

// The page's numbers. Normally a row of number boxes. Only pages where one number leads the day's work show them in the one
// blue card (`hero`, or `progress` for a ring): the first number is the big one, the rest sit in tiles next to it
// (owner, 20 Dec 2026: "i dont [like] the blue boxes on all some its not neccersary").
function StatRow({ stats, progress, hero }: { stats?: StatCard[]; progress?: Progress; hero?: boolean }) {
  if (!stats?.length) return null
  if (hero || progress) {
    const [main, ...rest] = stats
    const pill = (s: StatCard) => s.delta && isFinite(s.delta.pct) ? <DeltaPill pct={s.delta.pct} good={s.delta.good} onHero /> : undefined
    return (
      <HeroCard kicker={main.label} value={main.value} note={main.sub} tone={heroTone(main.color)}
        ring={progress?.value} done={progress?.done} title={progress?.title}
        tiles={rest.map((s) => ({ label: s.label, value: s.value, sub: s.sub, tone: heroTone(s.color), delta: pill(s), onClick: s.onClick, active: s.active }))} />
    )
  }
  const tile = (s: StatCard) => <StatTile title={s.label} value={s.value} valueColor={s.color} sub={s.sub} delta={s.delta && isFinite(s.delta.pct) ? <DeltaPill pct={s.delta.pct} good={s.delta.good} /> : undefined} />
  return (
    <div className="grid gap-std mb-4 stat-grid-wide" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 150px), 1fr))", "--per-row": stats.length <= 5 ? stats.length : Math.min(5, Math.ceil(stats.length / 2)) } as CSSProperties}>
      {stats.map((s) => s.onClick ? (
        <button key={s.label} type="button" onClick={s.onClick} className="text-left transition-transform hover:scale-[1.01]"
          style={{ borderRadius: "var(--radius-card)", outline: s.active ? "2px solid #0a84ff" : "none", outlineOffset: 3 }} title={s.hint || "Click to show these in the list below"}>{tile(s)}</button>
      ) : s.hint ? <div key={s.label} title={s.hint} className="grid">{tile(s)}</div> : <Fragment key={s.label}>{tile(s)}</Fragment>)}
    </div>
  )
}

// A ring around the big number: how much of the day's job is done (0 to 1)
interface Progress { value: number; title?: string; done?: boolean }

interface PageShellProps {
  title: string
  breadcrumb: string
  description?: string
  stats?: StatCard[]
  progress?: Progress
  hero?: boolean // show the numbers in the blue card (only pages where one number leads the day's work)
  filters?: boolean // unused: pages put their own filters in a FilterBar
  actions?: React.ReactNode // buttons/pickers on the right of the title
  children?: React.ReactNode
}

export function PageShell({ title, breadcrumb, description, stats, progress, hero, actions, children }: PageShellProps) {
  const embedded = useContext(EmbeddedShell)
  if (embedded) {
    return (
      <div>
        {actions && <div className="flex flex-wrap items-center justify-end gap-2 mb-3">{actions}</div>}
        {description && <More label="More detail" className="mb-3">{description}</More>}
        <StatRow stats={stats} progress={progress} hero={hero} />
        <div className="page-body"><SafeBoundary label={title}>{children}</SafeBoundary></div>
      </div>
    )
  }
  return (
    <div className="page-enter page-pad min-h-screen">
      {/* Breadcrumb — left-pad on mobile to clear hamburger */}
      <div className="text-[12px] font-medium mb-1.5" style={{ color: "var(--text-dim)" }}>
        {breadcrumb}
      </div>

      {/* Title row */}
      <div className="flex flex-wrap items-end justify-between gap-3 mb-6">
        <h1 className="text-[clamp(26px,2.6vw,40px)] leading-[1.1] font-semibold tracking-[-0.025em]" style={{ color: "var(--text)" }}>
          {title}
        </h1>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>

      {/* Owner, 17 Dec 2026 ("to many text"): the page's explanation opens with "How to use this page", not on the page */}
      <PageGuide description={description} />

      {/* The page's numbers: number boxes, or the blue card on pages with `hero` */}
      <StatRow stats={stats} progress={progress} hero={hero} />

      {/* Content: pages put their own Panels here; placeholder pages get one box. */}
      {children ? (
        <div className="page-body"><SafeBoundary label={title}>{children}</SafeBoundary></div>
      ) : (
        <div className="glass rounded-2xl">
          <PlaceholderTable />
        </div>
      )}
    </div>
  )
}

function PlaceholderTable() {
  return (
    <div className="p-6">
      <div className="text-center py-16">
        <div className="text-[32px] mb-3 opacity-20">
          <svg width={48} height={48} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1} strokeLinecap="round" strokeLinejoin="round" className="mx-auto" style={{ color: "var(--text-dim)" }}>
            <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
            <line x1="3" y1="9" x2="21" y2="9" />
            <line x1="9" y1="21" x2="9" y2="9" />
          </svg>
        </div>
        <div className="text-[14.5px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>
          No data connected yet
        </div>
        <div className="text-[12.5px]" style={{ color: "var(--text-dim)" }}>
          This page will show data once the data sources are connected.
        </div>
      </div>
    </div>
  )
}

interface GlassTableProps {
  headers: string[]
  rows?: string[][]
  emptyMessage?: string
}

export function GlassTable({ headers, rows, emptyMessage }: GlassTableProps) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px]">
        <thead>
          <tr style={{ borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
            {headers.map((h) => (
              <th
                key={h}
                className="text-left px-4 py-2.5 font-semibold"
                style={{ color: "var(--text-dim)" }}
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows && rows.length > 0 ? (
            rows.map((row, i) => (
              <tr key={i} className="row-hover" style={{ borderBottom: "1px solid rgba(255,255,255,0.03)" }}>
                {row.map((cell, j) => (
                  <td key={j} className="px-4 py-2.5" style={{ color: "var(--text-muted)" }}>
                    {cell}
                  </td>
                ))}
              </tr>
            ))
          ) : (
            <tr>
              <td colSpan={headers.length} className="px-4 py-12 text-center" style={{ color: "var(--text-dim)" }}>
                {emptyMessage || "No data yet"}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
