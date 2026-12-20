"use client"
// The one blue card at the top of a page: a ring that fills as the day's work gets done, the number that matters most,
// and the page's other numbers in quiet tiles next to it. Same look as the To-do page (owner, 19 + 20 Dec 2026).
import type { ReactNode } from "react"
import { ProgressRing } from "@/components/motion"

export interface HeroTile {
  label: string
  value: string
  sub?: string
  tone?: "red" | "amber" | "green" // only when it needs a look
  title?: string
}
const TILE_TONE = { red: "#b42318", amber: "#8a4700", green: "#0f6b2d" }

export function HeroCard({ ring, kicker, value, label, note, tiles, title, done }: {
  ring: number // 0 to 1
  kicker: string
  value: string
  label: string
  note?: string
  tiles: HeroTile[]
  title?: string // hover on the ring: what it counts
  done?: boolean // everything finished: green ring with a tick
}): ReactNode {
  return (
    <div className="hero-card mb-4">
      <div className="relative z-[1] flex flex-wrap items-center gap-x-8 gap-y-4" style={{ padding: "calc(var(--space-card) - 2px) var(--space-card)" }}>
        <div className="flex items-center gap-5 min-w-0" title={title}>
          <ProgressRing value={done ? 1 : ring} color={done ? "#138a3a" : "#0a5fd0"}>
            {done ? (
              <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#138a3a" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5.5 12.5l4.2 4.2 8.8-9.6" /></svg>
            ) : (
              <span className="text-[17px] font-semibold tabular-nums tracking-[-0.02em]">{Math.round(Math.max(0, Math.min(1, ring)) * 100)}%</span>
            )}
          </ProgressRing>
          <div className="min-w-0">
            <div className="text-[13.5px]" style={{ opacity: 0.72 }}>{kicker}</div>
            <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
              <span className="num-big text-[clamp(34px,3vw,46px)]">{value}</span>
              <span className="text-[16px] tracking-[-0.01em]">{label}</span>
            </div>
            {note && <div className="mt-1 text-[12.5px]" style={{ opacity: 0.72 }}>{note}</div>}
          </div>
        </div>
        <div className="hero-tiles">
          {tiles.map((t) => (
            <div key={t.label} className="hero-tile" title={t.title}>
              <div className="text-[12.5px]" style={{ opacity: 0.75 }}>{t.label}</div>
              <div className="num-big text-[26px] mt-1.5" style={t.tone ? { color: TILE_TONE[t.tone] } : undefined}>{t.value}</div>
              {t.sub && <div className="text-[11.5px] mt-1.5 leading-snug" style={{ opacity: 0.72 }}>{t.sub}</div>}
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
