"use client"
import { PageGuide } from "@/components/PageGuide"

interface StatCard {
  label: string
  value: string
  sub?: string
  color?: string
}

interface PageShellProps {
  title: string
  breadcrumb: string
  description?: string
  stats?: StatCard[]
  tabs?: { label: string; count?: number; active?: boolean }[]
  filters?: boolean // unused: pages put their own filters in a FilterBar
  actions?: React.ReactNode // buttons/pickers on the right of the title
  children?: React.ReactNode
}

export function PageShell({ title, breadcrumb, description, stats, tabs, actions, children }: PageShellProps) {
  return (
    <div className="px-3 py-3 md:p-6 min-h-screen" style={{ background: "var(--bg)" }}>
      {/* Breadcrumb — left-pad on mobile to clear hamburger */}
      <div className="text-[10px] mb-1 pl-10 md:pl-0" style={{ color: "var(--text-dim)" }}>
        {breadcrumb}
      </div>

      {/* Title row */}
      <div className="flex flex-wrap items-center justify-between gap-2 md:gap-3 mb-2">
        <h1 className="text-[18px] md:text-[20px] font-bold pl-10 md:pl-0" style={{ color: "var(--text)" }}>
          {title}
        </h1>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>

      <PageGuide />

      {description && (
        <p className="text-[11px] mb-4 max-w-3xl" style={{ color: "var(--text-dim)" }}>
          <span className="font-semibold">More detail: </span>
          {description}
        </p>
      )}

      {/* Stats row — 2 cols on phone, 3 on tablet, full row on desktop */}
      {stats && stats.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-2 md:gap-3 mb-5">
          {stats.map((s) => (
            <div
              key={s.label}
              className="stat-card rounded-xl px-3 py-2.5 md:px-4 md:py-3"
              style={{
                background: "var(--bg-card)",
                border: "1px solid var(--border)",
              }}
            >
              <div className="text-[10px] mb-1" style={{ color: "var(--text-dim)" }}>
                {s.label}
              </div>
              <div className="text-[18px] font-bold" style={{ color: s.color || "var(--text)" }}>
                {s.value}
              </div>
              {s.sub && (
                <div className="text-[9px] mt-0.5" style={{ color: "var(--text-dim)" }}>
                  {s.sub}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Tabs — horizontally scrollable on mobile */}
      {tabs && tabs.length > 0 && (
        <div className="flex gap-1 mb-4 p-0.5 rounded-lg overflow-x-auto" style={{ background: "rgba(255,255,255,0.03)", scrollbarWidth: "none" } as React.CSSProperties}>
          {tabs.map((t) => (
            <button
              key={t.label}
              className="px-3 py-1.5 rounded-md text-[11px] font-medium transition-all shrink-0"
              style={{
                background: t.active ? "rgba(255,255,255,0.08)" : "transparent",
                color: t.active ? "var(--text)" : "var(--text-muted)",
              }}
            >
              {t.label}
              {t.count !== undefined && (
                <span
                  className="ml-1.5 px-1.5 py-0.5 rounded-full text-[9px]"
                  style={{
                    background: t.active ? "rgba(99,102,241,0.2)" : "rgba(255,255,255,0.05)",
                    color: t.active ? "#6366f1" : "var(--text-dim)",
                  }}
                >
                  {t.count}
                </span>
              )}
            </button>
          ))}
        </div>
      )}

      {/* Content: pages put their own Panels here; placeholder pages get one box. */}
      {children ? (
        <div>{children}</div>
      ) : (
        <div className="glass rounded-xl">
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
        <div className="text-[13px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>
          No data connected yet
        </div>
        <div className="text-[11px]" style={{ color: "var(--text-dim)" }}>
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
      <table className="w-full text-[11px]">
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
