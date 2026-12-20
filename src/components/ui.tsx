"use client"
// Shared building blocks so every page looks and reads the same.
// Rules of use: see STYLE.md in the repo root.
import Link from "next/link"
import { useState } from "react"
import { IconChip, autoIconName } from "@/components/icons"
import { tidyMoney, tidyNumber } from "@/lib/tidy-number"
import { spotlight } from "@/components/motion"

type Tone = "red" | "green" | "amber" | "blue" | "grey" | "accent"

const TONE: Record<Tone, { fg: string; bg: string; border: string }> = {
  red: { fg: "var(--red)", bg: "rgba(255,69,58,0.12)", border: "rgba(255,69,58,0.3)" },
  green: { fg: "var(--green)", bg: "rgba(48,209,88,0.12)", border: "rgba(48,209,88,0.3)" },
  amber: { fg: "var(--orange)", bg: "rgba(255,159,10,0.12)", border: "rgba(255,159,10,0.3)" },
  blue: { fg: "var(--blue)", bg: "rgba(10,132,255,0.12)", border: "rgba(10,132,255,0.3)" },
  grey: { fg: "var(--text-muted)", bg: "rgba(118,118,128,0.18)", border: "rgba(255,255,255,0.1)" },
  accent: { fg: "#64b5ff", bg: "rgba(10,132,255,0.16)", border: "rgba(10,132,255,0.35)" },
}

// A card. Optional title row with something on the right (buttons, counts).
export function Panel({
  title,
  sub,
  right,
  href,
  children,
  pad = true,
  className = "",
  icon,
}: {
  icon?: string | false // icon name (see icons.tsx); false = none; default: picked from the title
  title?: React.ReactNode
  sub?: React.ReactNode
  right?: React.ReactNode
  href?: string // shows a round arrow in the corner that opens this page
  children?: React.ReactNode
  pad?: boolean // false for full-bleed tables
  className?: string
}) {
  return (
    <div className={`glass rounded-2xl ${pad ? "card-pad" : ""} ${className}`}>
      {(title || right || href) && (
        <div
          className="flex flex-wrap items-center justify-between gap-3 min-h-8 mb-4"
          style={pad ? undefined : { padding: "var(--space-card) var(--space-card) 0" }}
        >
          <div className="min-w-0">
            {title && (() => {
              const name = icon === false ? null : icon || (typeof title === "string" ? autoIconName(title) || "chart" : null)
              return (
                <div className="flex items-center gap-2 min-w-0">
                  {name && <IconChip name={name} color="#c7c7cc" size={24} />}
                  <div className="text-[17px] font-medium tracking-[-0.015em] truncate" style={{ color: "var(--text)" }}>{title}</div>
                </div>
              )
            })()}
            {sub && <PanelSub sub={sub} />}
          </div>
          {(right || href) && (
            <div className="flex flex-wrap items-center gap-2 shrink-0 max-w-full">
              {right}
              {href && <CardArrow href={href} />}
            </div>
          )}
        </div>
      )}
      {pad ? children : <div className="overflow-x-auto">{children}</div>}
    </div>
  )
}

// A panel's line under the title: one line. Longer text is cut, with "more" to read it all (hover shows it too).
function PanelSub({ sub }: { sub: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  if (typeof sub !== "string" || sub.length <= 90) return <div className="text-[12px] mt-0.5" style={{ color: "var(--text-muted)" }}>{sub}</div>
  return (
    <div className="text-[12px] mt-0.5 flex items-baseline gap-1.5 max-w-3xl" style={{ color: "var(--text-muted)" }}>
      <span className={open ? "" : "truncate"} title={open ? undefined : sub}>{sub}</span>
      <button type="button" onClick={() => setOpen(!open)} className="shrink-0 hover:underline" style={{ color: "#64b5ff" }}>{open ? "less" : "more"}</button>
    </div>
  )
}

// A soft tinted label: no outline and no dot, so a column of them stays quiet (owner, 19 Dec 2026: "more calm")
export function Badge({ tone = "grey", children, title }: { tone?: Tone; children: React.ReactNode; title?: string }) {
  const t = TONE[tone]
  return (
    <span title={title} className="inline-flex items-center gap-1.5 px-2 py-[3px] rounded-full text-[11px] font-medium tracking-[-0.005em] whitespace-nowrap" style={{ background: t.bg, color: t.fg }}>
      {children}
    </span>
  )
}

type ButtonVariant = "primary" | "secondary" | "danger" | "ghost"
const BTN: Record<ButtonVariant, React.CSSProperties> = {
  primary: { background: "var(--accent)", color: "#fff", border: "1px solid transparent" },
  secondary: { background: "rgba(118,118,128,0.24)", color: "var(--text)", border: "1px solid transparent" },
  danger: { background: "rgba(255,69,58,0.16)", color: "#ff453a", border: "1px solid transparent" },
  ghost: { background: "transparent", color: "var(--accent)", border: "1px solid transparent" },
}

export function Button({
  variant = "secondary",
  size = "md",
  href,
  children,
  ...rest
}: {
  variant?: ButtonVariant
  size?: "sm" | "md"
  href?: string
  children: React.ReactNode
} & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  const cls = `inline-flex items-center justify-center gap-1.5 rounded-full font-medium tracking-[-0.01em] whitespace-nowrap transition-all duration-200 hover:brightness-110 active:scale-[0.97] disabled:opacity-40 disabled:cursor-not-allowed disabled:active:scale-100 ${
    size === "sm" ? "px-3 py-1 text-[12px]" : "px-4 py-[7px] text-[13px]"
  }`
  if (href) {
    // Outside the dashboard (a Slack thread): a new tab, so the dashboard stays open
    if (/^https?:/.test(href)) return <a href={href} target="_blank" rel="noopener noreferrer" className={cls} style={BTN[variant]}>{children}</a>
    return (
      <Link href={href} className={cls} style={BTN[variant]}>
        {children}
      </Link>
    )
  }
  return (
    <button type="button" {...rest} className={`${cls} ${rest.className || ""}`} style={{ ...BTN[variant], ...rest.style }}>
      {children}
    </button>
  )
}

// One-line message above content. error = something failed, warning = data may be incomplete,
// info = how something works, success = an action worked. Only the small icon has the colour (owner, 19 Dec 2026:
// no filled orange / red boxes).
export function Notice({ tone = "info", children }: { tone?: "error" | "warning" | "info" | "success"; children: React.ReactNode }) {
  const t = TONE[tone === "error" ? "red" : tone === "warning" ? "amber" : tone === "success" ? "green" : "blue"]
  return (
    <div className="notice" role={tone === "error" ? "alert" : undefined}>
      <span className="shrink-0 mt-[1px]" style={{ color: t.fg }}><LineIconSmall tone={tone} /></span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

function LineIconSmall({ tone }: { tone: string }) {
  const d = tone === "error" || tone === "warning"
    ? "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z M12 9v4 M12 17h.01"
    : tone === "success" ? "M22 11.08V12a10 10 0 1 1-5.93-9.14 M22 4L12 14.01l-3-3" : "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M12 16v-4 M12 8h.01"
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={d} /></svg>
}

export function Loading({ children = "Loading…" }: { children?: React.ReactNode }) {
  return (
    <div className="glass rounded-2xl py-14 text-center text-[13px] loading-pulse" style={{ color: "var(--text-muted)" }}>
      {children}
    </div>
  )
}

// Nothing to show. Say why and what to do next.
export function EmptyState({ title, children, action }: { title: string; children?: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div className="glass rounded-2xl py-14 px-6 text-center">
      <div className="text-[15px] font-semibold mb-1" style={{ color: "var(--text)" }}>{title}</div>
      {children && <div className="text-[13px] max-w-md mx-auto" style={{ color: "var(--text-muted)" }}>{children}</div>}
      {action && <div className="mt-3">{action}</div>}
    </div>
  )
}

// Small uppercase label used above tables and grouped content.
export function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-[11px] font-semibold uppercase tracking-[0.06em] mb-2.5" style={{ color: "var(--text-dim)" }}>
      {children}
    </div>
  )
}

// Table header cell + body cell classes, so every table lines up the same.
export const TH = "th-soft px-2.5 md:px-4 py-2.5 text-[11.5px] font-medium whitespace-nowrap"
export const TD = "px-2.5 md:px-4 py-2.5 text-[13px] tabular-nums"
export const ROW_BORDER = { borderTop: "1px solid rgba(255,255,255,0.06)" }
export const ROW_HOVER = "row-hover"

// Round arrow in a card's corner: opens the page behind the card.
export function CardArrow({ href, title = "Open" }: { href?: string; title?: string }) {
  const icon = (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <line x1="7" y1="17" x2="17" y2="7" /><polyline points="8 7 17 7 17 16" />
    </svg>
  )
  return href ? (
    <Link href={href} className="card-arrow" title={title} aria-label={title}>{icon}</Link>
  ) : (
    <span className="card-arrow" aria-hidden>{icon}</span>
  )
}

// A big number where the cents are smaller and dimmer, e.g. "€25,230.00".
// Pass any already formatted string; only the last ".digits" part is made small.
export function BigNumber({ value, className = "", style }: { value: string; className?: string; style?: React.CSSProperties }) {
  // Only money gets small cents; ROAS ("3.53x") and percentages stay one size
  const m = /[€$£]/.test(value) ? value.match(/^(.*\d)(\.\d+)(\D*)$/) : null
  return (
    <span className={`num-big ${className}`} style={style}>
      {m ? (<>{m[1]}<span className="num-dec">{m[2]}</span>{m[3]}</>) : value}
    </span>
  )
}

// Small rounded chip for a change vs last period ("▲ 10%"); on the hero card it is white.
export function DeltaPill({ pct, good, onHero }: { pct: number; good: boolean; onHero?: boolean }) {
  const up = pct > 0
  const fg = onHero ? "var(--hero-text)" : good ? "var(--green)" : "var(--red)"
  const bg = onHero ? "rgba(255,255,255,0.8)" : good ? "rgba(48,209,88,0.14)" : "rgba(255,69,58,0.14)"
  return (
    <span className="inline-flex items-center gap-1 text-[11.5px] font-medium px-2 py-[3px] rounded-full tabular-nums" style={{ color: fg, background: bg }}>
      <svg width="8" height="8" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
        {up ? <polygon points="12 5 21 18 3 18" /> : <polygon points="3 6 21 6 12 19" />}
      </svg>
      {Math.abs(pct).toFixed(1)}%
    </span>
  )
}

// One number card. Every number card on every page uses this, so padding, height and
// alignment are always the same: title row on top (fixed height), number + note at the bottom.
export function StatTile({
  title,
  icon,
  value,
  valueColor,
  sub,
  subHtml,
  delta,
  href,
  exact,
}: {
  title: string
  icon?: React.ReactNode
  value: string
  exact?: string // the amount with cents, shown on hover
  valueColor?: string
  sub?: React.ReactNode
  subHtml?: string // trusted HTML from our own code (coloured bits in the note)
  delta?: React.ReactNode
  href?: string
}) {
  // A reason or a name is not a number: smaller, so a long one doesn't fill the card
  const words = value.length > 16 && /[a-z]{3}/i.test(value)
  const body = (
    <>
      <div className="flex items-center justify-between gap-3 h-7">
        <div className="flex items-center gap-2 min-w-0">
          {icon ?? <IconChip name={autoIconName(title) || "chart"} color={valueColor && !valueColor.startsWith("var(--text") ? valueColor : "#4da3ff"} />}
          <span className="text-[15px] tracking-[-0.01em] truncate" style={{ color: "var(--text)" }}>{title}</span>
        </div>
        {delta && <span className="shrink-0 hidden sm:block">{delta}</span>}
        {href && <CardArrow />}
      </div>
      <div className="pt-4" title={exact || (words ? value : undefined)}>
        {words ? <div className="text-[17px] leading-[22px] font-medium tracking-[-0.015em] line-clamp-2" style={{ color: valueColor || "var(--text)" }}>{value}</div>
          : <BigNumber value={tidyNumber(value)} className="block text-[clamp(26px,2.1vw,32px)]" style={{ color: valueColor || "var(--text)" }} />}
        {(sub || subHtml) && <div className="flex items-start gap-2 mt-2.5">
          {subHtml ? (
            <span className="text-[12px] leading-[17px] line-clamp-2" style={{ color: "var(--text-dim)" }} dangerouslySetInnerHTML={{ __html: subHtml }} />
          ) : sub ? (
            <span className="text-[12px] leading-[17px] line-clamp-2" style={{ color: "var(--text-dim)" }}>{typeof sub === "string" ? tidyMoney(sub) : sub}</span>
          ) : null}
        </div>}
        {/* Phone: the change goes under the number, so the title is never cut off */}
        {delta && <div className="sm:hidden mt-2">{delta}</div>}
      </div>
    </>
  )
  const cls = "glass stat-card spot card-pad flex flex-col h-full group"
  return href ? (
    <Link href={href} className={cls} {...spotlight} style={{ textDecoration: "none", color: "inherit" }}>{body}</Link>
  ) : (
    <div className={cls} {...spotlight}>{body}</div>
  )
}
