"use client"
// The one blue card at the top of a page: the number that matters most, the page's other numbers in quiet tiles next to
// it, and on working pages a ring that fills as the day's work gets done. Same look as the To-do page (owner, 19 + 20 Dec
// 2026). Every page with numbers gets it through PageShell's `stats` (owner, 20 Dec 2026: "now do go fix every page like this").
import type { CSSProperties, ReactNode } from "react"
import { ProgressRing } from "@/components/motion"
import { BigNumber } from "@/components/ui"

export type HeroTone = "red" | "amber" | "green" | "blue"
export interface HeroTile {
  label: string
  value: string
  sub?: string
  tone?: HeroTone // only when it needs a look
  title?: string
  delta?: ReactNode // a small % pill next to the label
  onClick?: () => void // the tile is a button
  active?: boolean // its filter is on
}
// Dark text on the light blue card: the colours that read well there
const TONE = { red: "#b42318", amber: "#8a4700", green: "#0f6b2d", blue: "#0a5fd0" }

// The colours pages use on the dark page, read as one of the tones above (unknown or grey = no tone)
export function heroTone(color?: string): HeroTone | undefined {
  const c = (color || "").toLowerCase()
  if (!c || c.includes("--text")) return undefined
  if (/red|#ff453a|#ff6961|#f87171|#ef4444/.test(c)) return "red"
  if (/orange|amber|yellow|#ff9f0a|#f0a35e|#fbbf24|#ffb340|#ffd60a/.test(c)) return "amber"
  if (/green|#30d158|#34c759|#4ade80/.test(c)) return "green"
  if (/accent|blue|#64b5ff|#0a84ff|#4da3ff|#60a5fa/.test(c)) return "blue"
  return undefined
}

// A reason or a name is not a number: smaller, so it doesn't fill the card
const isWords = (v: string) => v.length > 12 && /[a-z]{3}/i.test(v)

export function HeroCard({ ring, kicker, value, label, note, tiles, title, done, tone }: {
  ring?: number // 0 to 1; left out = no ring
  kicker: string
  value: string
  label?: string
  note?: string
  tiles: HeroTile[]
  title?: string // hover on the ring: what it counts
  done?: boolean // everything finished: green ring with a tick
  tone?: HeroTone
}): ReactNode {
  const hasRing = ring !== undefined || done
  return (
    <div className="hero-card mb-4">
      <div className="relative z-[1] flex flex-wrap items-center gap-x-8 gap-y-4" style={{ padding: "calc(var(--space-card) - 2px) var(--space-card)" }}>
        <div className="flex items-center gap-5 min-w-0 max-w-full" title={title}>
          {hasRing && (
            <ProgressRing value={done ? 1 : ring || 0} color={done ? "#138a3a" : "#0a5fd0"}>
              {done ? (
                <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#138a3a" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5.5 12.5l4.2 4.2 8.8-9.6" /></svg>
              ) : (
                <span className="text-[17px] font-semibold tabular-nums tracking-[-0.02em]">{Math.round(Math.max(0, Math.min(1, ring || 0)) * 100)}%</span>
              )}
            </ProgressRing>
          )}
          <div className="min-w-0">
            <div className="text-[13.5px]" style={{ opacity: 0.72 }}>{kicker}</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
              {isWords(value)
                ? <span className="text-[24px] leading-[1.15] font-medium tracking-[-0.02em]" style={tone ? { color: TONE[tone] } : undefined}>{value}</span>
                : <BigNumber value={value} className="text-[clamp(34px,3vw,46px)]" style={tone ? { color: TONE[tone] } : undefined} />}
              {label && <span className="text-[16px] tracking-[-0.01em]">{label}</span>}
            </div>
            {note && <div className="mt-1 text-[12.5px] max-w-[340px]" style={{ opacity: 0.72 }}>{note}</div>}
          </div>
        </div>
        {tiles.length > 0 && (
          <div className="hero-tiles" style={{ "--tiles": tiles.length <= 5 ? tiles.length : Math.ceil(tiles.length / 2) } as CSSProperties}>
            {tiles.map((t) => {
              const body = (
                <>
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[12.5px] truncate" style={{ opacity: 0.75 }}>{t.label}</span>
                    {t.delta && <span className="shrink-0">{t.delta}</span>}
                  </div>
                  {isWords(t.value)
                    ? <div className="text-[15px] leading-[19px] font-medium mt-1.5 line-clamp-2" style={t.tone ? { color: TONE[t.tone] } : undefined} title={t.value}>{t.value}</div>
                    : <BigNumber value={t.value} className="block text-[26px] mt-1.5" style={t.tone ? { color: TONE[t.tone] } : undefined} />}
                  {t.sub && <div className="text-[11.5px] mt-1.5 leading-snug line-clamp-2" style={{ opacity: 0.72 }} title={t.sub}>{t.sub}</div>}
                </>
              )
              return t.onClick
                ? <button key={t.label} type="button" onClick={t.onClick} className="hero-tile text-left" data-active={t.active || undefined} title={t.title || "Click to show these in the list below"}>{body}</button>
                : <div key={t.label} className="hero-tile" title={t.title}>{body}</div>
            })}
          </div>
        )}
      </div>
    </div>
  )
}
