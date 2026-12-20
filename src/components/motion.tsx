"use client"
// Small moving parts, built here from scratch (ideas from MC2 UI and the Instagram pages, owner 19 Dec 2026: "don't
// copy direct, remake it for us"): no outside code and no extra packages. Styles are in globals.css under "Moving parts".
// With "reduce motion" on in the computer's settings nothing moves.
import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"

/** Round tick box whose tick draws itself. */
export function CheckCircle({ done, onClick, label, size = 20 }: { done: boolean; onClick: () => void; label: string; size?: number }) {
  return (
    <button type="button" role="checkbox" aria-checked={done} onClick={onClick} aria-label={done ? `Mark "${label}" as not done` : `Mark "${label}" as done`}
      title={done ? "Not done after all" : "Done"} className="check-circle" data-done={done || undefined} style={{ width: size, height: size }}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d="M6.5 12.5l3.6 3.6 7.4-8.2" pathLength={1} />
      </svg>
    </button>
  )
}

/** Square tick box to choose a row (blue). Round and green = done (CheckCircle), square and blue = chosen. */
export function PickBox({ on, onChange, label, title, disabled, mixed, className }: { on: boolean; onChange: (on: boolean) => void; label: string; title?: string; disabled?: boolean; mixed?: boolean; className?: string }) {
  // mixed = some of the rows are ticked (the "tick all" box above a list)
  return (
    <button type="button" role="checkbox" aria-checked={mixed && !on ? "mixed" : on} aria-label={label} title={title} disabled={disabled} onClick={() => onChange(!on)} className={`pick-box ${className || ""}`} data-on={on || (mixed || undefined)}>
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        <path d={mixed && !on ? "M7 12h10" : "M6 12.5l4 4 8-9"} pathLength={1} />
      </svg>
    </button>
  )
}

/** A tick box with its text next to it: a click on the text ticks it too (form options like "In stock"). */
export function PickLine({ on, onChange, children, disabled, title, className = "" }: { on: boolean; onChange: (on: boolean) => void; children: React.ReactNode; disabled?: boolean; title?: string; className?: string }) {
  return (
    <label className={`inline-flex items-center gap-2 ${disabled ? "opacity-50" : "cursor-pointer"} ${className}`} title={title}>
      <PickBox on={on} onChange={onChange} disabled={disabled} label={typeof children === "string" ? children : "Tick"} />
      <span>{children}</span>
    </label>
  )
}

/** Small arrow that turns when its row or fold is open. */
export function Chevron({ open, size = 14 }: { open: boolean; size?: number }) {
  return (
    <svg className="chevron" data-open={open || undefined} width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M9 6l6 6-6 6" /></svg>
  )
}

/** Progress ring that fills when it appears and whenever the number changes. */
export function ProgressRing({ value, size = 92, stroke = 9, color = "#0a5fd0", track = "rgba(11,18,32,0.12)", children }: { value: number; size?: number; stroke?: number; color?: string; track?: string; children?: React.ReactNode }) {
  const v = Math.max(0, Math.min(1, value || 0))
  const [shown, setShown] = useState(0)
  useEffect(() => { const t = requestAnimationFrame(() => setShown(v)); return () => cancelAnimationFrame(t) }, [v])
  const r = (size - stroke) / 2
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden style={{ transform: "rotate(-90deg)" }}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={track} strokeWidth={stroke} />
        {shown > 0 && <circle className="ring-value" cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth={stroke} strokeLinecap="round" pathLength={1} strokeDasharray={`${shown} 1`} />}
      </svg>
      <div className="absolute inset-0 flex items-center justify-center">{children}</div>
    </div>
  )
}

/** Tabs: the chosen one is a white pill with dark text. Arrow keys work.
 *  The white belongs to the button itself and switches at once, together with its text. Before, a separate pill slid behind
 *  the texts: on a busy page the two got out of step and a label was white on white (owner, 20 Dec 2026, twice: "fix this
 *  button thing everywhere"). Don't bring a sliding pill or a colour fade back here. */
export function SlidingTabs<T extends string>({ tabs, value, onChange, label }: { tabs: { value: T; label: string; count?: number; title?: string }[]; value: T; onChange: (v: T) => void; label: string }) {
  const box = useRef<HTMLDivElement>(null)
  const move = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0
    if (!d) return
    e.preventDefault()
    const i = (tabs.findIndex((t) => t.value === value) + d + tabs.length) % tabs.length
    onChange(tabs[i].value)
    box.current?.querySelectorAll<HTMLElement>('[role="tab"]')[i]?.focus()
  }
  return (
    <div ref={box} role="tablist" aria-label={label} onKeyDown={move} className="sliding-tabs">
      {tabs.map((t) => (
        <button key={t.value} type="button" role="tab" title={t.title} aria-selected={t.value === value} tabIndex={t.value === value ? 0 : -1} onClick={() => onChange(t.value)}>
          {t.label}
          {t.count !== undefined && <span className="tabular-nums" style={{ opacity: 0.6 }}>{t.count.toLocaleString("en-GB")}</span>}
        </button>
      ))}
    </div>
  )
}

/** Opens and closes its content smoothly. */
export function Fold({ open, children }: { open: boolean; children: React.ReactNode }) {
  return <div className="fold" data-open={open || undefined}><div inert={open ? undefined : ("" as unknown as boolean)}>{children}</div></div>
}

export type Toast = { id: number; text: string; undo?: () => void; bad?: boolean }
/** One message at the bottom with Undo; it leaves by itself (`onEnd`). Pointing at it keeps it. */
export function UndoToast({ toast, ms = 6000, onEnd }: { toast: Toast | null; ms?: number; onEnd: () => void }) {
  const [hold, setHold] = useState(false)
  const id = toast?.id
  useEffect(() => {
    if (id === undefined || hold) return
    const t = setTimeout(onEnd, ms)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, hold, ms])
  if (!toast) return null
  // Drawn on <body>: inside the page its fade-in would pin this to the bottom of the page, not of the screen
  return createPortal(
    <div className="undo-toast" key={toast.id} role="status" onMouseEnter={() => setHold(true)} onMouseLeave={() => setHold(false)}>
      <span className="truncate" style={{ color: toast.bad ? "#ff8a80" : "var(--text)" }}>{toast.text}</span>
      {toast.undo && <button type="button" onClick={() => { setHold(false); toast.undo?.() }}>Undo</button>}
    </div>,
    document.body,
  )
}

/** A soft light along the card's edge that follows the mouse. Put the result on a `.spot` card. */
export const spotlight = {
  onMouseMove: (e: React.MouseEvent<HTMLElement>) => {
    const el = e.currentTarget
    const r = el.getBoundingClientRect()
    el.style.setProperty("--mx", `${((e.clientX - r.left) / r.width) * 100}%`)
    el.style.setProperty("--my", `${((e.clientY - r.top) / r.height) * 100}%`)
  },
}
