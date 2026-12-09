"use client"
// Rank badge for "which product to change first": #1, #2… with the euros per month at stake, the facts
// behind it (hover), and whether it fits in today's 10% feed limit for its store.
import { useEffect, useState } from "react"
import type { ProductMetrics } from "@/lib/google-product-metrics"
import type { Priority } from "@/lib/change-priority"

type Room = { left: number; limit: number }
export type ChangeFacts = { facts: Record<string, ProductMetrics>; room: Record<string, Room> }

let shared: Promise<ChangeFacts> | null = null
export function useChangeFacts(): ChangeFacts | null {
  const [v, setV] = useState<ChangeFacts | null>(null)
  useEffect(() => {
    shared = shared || fetch("/api/change-priority", { cache: "no-store" }).then((r) => r.json()).then((j) => ({ facts: j.facts || {}, room: j.room || {} })).catch(() => ({ facts: {}, room: {} }))
    shared.then(setV)
    const t = setTimeout(() => { shared = null }, 5 * 60 * 1000)
    return () => clearTimeout(t)
  }, [])
  return v
}

// "today" for the first N per store that fit in the room left, "tomorrow" after that (Google stores only)
export function whenByRoom<T>(ranked: T[], storeOf: (r: T) => string, room: Record<string, Room> | undefined): Map<T, "today" | "tomorrow"> {
  const left: Record<string, number> = {}
  const out = new Map<T, "today" | "tomorrow">()
  for (const r of ranked) {
    const s = storeOf(r)
    const rm = room?.[s]
    if (!rm || !rm.limit) continue
    if (left[s] === undefined) left[s] = rm.left
    out.set(r, left[s] > 0 ? "today" : "tomorrow")
    left[s]--
  }
  return out
}

export function PriorityCell({ rank, p, when }: { rank: number; p: Priority; when?: "today" | "tomorrow" }) {
  const top = rank <= 3
  return (
    <div className="inline-flex items-center gap-1.5 whitespace-nowrap" title={`Why #${rank}:\n• ${p.reasons.join("\n• ")}`}>
      <span
        className="inline-flex items-center justify-center rounded-full text-[11px] font-semibold tabular-nums"
        style={{ minWidth: 26, height: 20, padding: "0 6px", background: top ? "rgba(10,132,255,0.2)" : "rgba(255,255,255,0.06)", color: top ? "#4da3ff" : "var(--text-muted)", border: `1px solid ${top ? "rgba(10,132,255,0.45)" : "rgba(255,255,255,0.1)"}` }}
      >
        #{rank}
      </span>
      <span className="text-[11px] tabular-nums" style={{ color: "var(--text-muted)" }}>€{p.eur.toLocaleString("en-IE")}/mo</span>
      {p.trend === "worse" && <span className="text-[11px]" style={{ color: "var(--red)" }} title="Getting worse (7 days vs 30 days)">▼</span>}
      {p.trend === "better" && <span className="text-[11px]" style={{ color: "var(--green)" }} title="Improving (7 days vs 30 days)">▲</span>}
      {when && (
        <span className="text-[10.5px] px-1.5 py-[1px] rounded-full" style={when === "today" ? { background: "rgba(48,209,88,0.14)", color: "var(--green)" } : { background: "rgba(255,159,10,0.12)", color: "var(--orange)" }}>
          {when === "today" ? "Today" : "Tomorrow"}
        </span>
      )}
    </div>
  )
}

export const PRIORITY_HELP = "Rank = euros per month at stake (ad money lost under break-even, or extra margin from the price change), bigger when the 7-day trend is worse or sales are rising. Hover a rank to see the facts. Today = fits in today's 10% feed limit for that store."
