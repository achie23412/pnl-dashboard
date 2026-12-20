"use client"
// One layout for every block on the dashboard (owner, 17 Dec 2026: "looks clutterly … to many text … one format
// layout and apply to all"): a short title, at most one short line under it, then the numbers / list / buttons.
// Every explanation (how it's worked out, the rules, the steps) sits folded behind a small "How it works" link and
// only opens on a click. Long help on a button goes in its title (hover), not on the page.
import { useState } from "react"
import { Chevron, Fold } from "@/components/motion"

export function More({ label = "How it works", children, className = "" }: { label?: string; children: React.ReactNode; className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={`text-[11.5px] ${className}`}>
      <button type="button" onClick={() => setOpen(!open)} className="hover:underline" style={{ color: "#64b5ff" }} aria-expanded={open}>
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
        <span style={{ color: count ? "#cfe6ff" : "var(--text-dim)" }}>{count} selected</span>
        {children}
      </div>
    </div>
  )
}

// A card that starts closed: title + one line, a click shows the rest. For things you look up now and then, so the
// page starts with the list you work in (owner, 19 Dec 2026: "more calm, clear"). `open` + `onToggle` = the page decides.
export function FoldPanel({ title, sub, children, className = "mb-4", open: openProp, onToggle, id }: { title: string; sub?: string; children: React.ReactNode; className?: string; open?: boolean; onToggle?: (open: boolean) => void; id?: string }) {
  const [own, setOwn] = useState(false)
  const open = openProp ?? own
  return (
    <div id={id} className={`glass rounded-2xl ${className}`} style={{ padding: "14px var(--space-card)" }}>
      <button type="button" onClick={() => { setOwn(!open); onToggle?.(!open) }} aria-expanded={open} className="w-full flex items-center justify-between gap-3 text-left">
        <span className="min-w-0">
          <span className="block text-[14px] font-medium" style={{ color: "var(--text)" }}>{title}</span>
          {sub && <span className="block text-[12px] truncate" style={{ color: "var(--text-dim)" }} title={sub}>{sub}</span>}
        </span>
        <span className="inline-flex items-center gap-1.5 text-[12.5px] shrink-0" style={{ color: "#64b5ff" }}>{open ? "Hide" : "Open"}<Chevron open={open} size={13} /></span>
      </button>
      {open && <div className="mt-3">{children}</div>}
    </div>
  )
}

// One line inside a card that opens what is under it (was the browser's own <details> with a tiny triangle).
// `plain` = a small quiet line inside a row (no line above it); `open` + `onToggle` = the page decides.
export function FoldLine({ title, count, children, defaultOpen = false, open: openProp, onToggle, plain, color, className = "" }: {
  title: React.ReactNode; count?: number; children: React.ReactNode; defaultOpen?: boolean; open?: boolean; onToggle?: (open: boolean) => void; plain?: boolean; color?: string; className?: string
}) {
  const [own, setOwn] = useState(defaultOpen)
  const open = openProp ?? own
  const [seen, setSeen] = useState(open) // the rows are only made once it has been opened
  return (
    <div className={`fold-line ${className}`} data-plain={plain || undefined}>
      <button type="button" onClick={() => { setSeen(true); setOwn(!open); onToggle?.(!open) }} aria-expanded={open} style={color ? { color } : undefined}>
        <Chevron open={open} size={plain ? 12 : 14} /><span>{title}</span>
        {count !== undefined && <span className="tabular-nums" style={{ color: "var(--text-dim)" }}>{count}</span>}
      </button>
      <Fold open={open}>{(seen || open) && <div className={plain ? "pb-1 pt-0.5" : "pb-3"}>{children}</div>}</Fold>
    </div>
  )
}
