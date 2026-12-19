"use client"
// One layout for every block on the dashboard (owner, 17 Dec 2026: "looks clutterly … to many text … one format
// layout and apply to all"): a short title, at most one short line under it, then the numbers / list / buttons.
// Every explanation (how it's worked out, the rules, the steps) sits folded behind a small "How it works" link and
// only opens on a click. Long help on a button goes in its title (hover), not on the page.
import { useState } from "react"

export function More({ label = "How it works", children, className = "" }: { label?: string; children: React.ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`text-[11.5px] ${className}`}>
      <button type="button" onClick={() => setOpen(!open)} className="hover:underline" style={{ color: "#85b3ee" }} aria-expanded={open}>
        {open ? "Hide" : `ⓘ ${label}`}
      </button>
      {open && <div className="mt-1.5 space-y-1 leading-relaxed max-w-4xl" style={{ color: "var(--text-dim)" }}>{children}</div>}
    </div>
  )
}

export function Section({ title, sub, right, more, moreLabel, children, className = "mb-3" }: {
  title: React.ReactNode
  sub?: React.ReactNode // one short line; anything longer goes in `more`
  right?: React.ReactNode
  more?: React.ReactNode // folded explanation
  moreLabel?: string
  children?: React.ReactNode
  className?: string
}) {
  return (
    <div className={`rounded-xl p-3 overflow-x-auto ${className}`} style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }}>
      <div className="flex flex-wrap items-start justify-between gap-2 mb-2">
        <div className="min-w-0">
          <div className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>{title}</div>
          {sub && <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{sub}</div>}
        </div>
        {right && <div className="flex flex-wrap items-center gap-2">{right}</div>}
      </div>
      {children}
      {more && <More label={moreLabel} className="mt-2">{more}</More>}
    </div>
  )
}

// The one place for actions on ticked rows (owner, 17 Dec 2026: "im going insane from all same buttons but different
// places"): what to pick on the left, then on the right "N selected" and the actions, main action first, Reject /
// Delete last. A list has no other copy of these buttons (no "Approve all" in a banner, tab row or tile).
export function SelectionBar({ left, count, children, className = "mb-3" }: { left?: React.ReactNode; count: number; children?: React.ReactNode; className?: string }) {
  return (
    <div className={`rounded-lg px-3 py-2 flex flex-wrap items-center gap-2 text-[12.5px] ${className}`} style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)", color: "var(--text)" }}>
      {left}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        <span style={{ color: count ? "#cfe0f7" : "var(--text-dim)" }}>{count} selected</span>
        {children}
      </div>
    </div>
  )
}
