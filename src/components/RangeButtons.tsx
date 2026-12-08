"use client"
// Quick date buttons (Today · 7d · 30d · 90d · 1Y). Other ranges stay in the date picker next to it.
const QUICK = [
  { value: "today", label: "Today" },
  { value: "last_7d", label: "7d" },
  { value: "last_30d", label: "30d" },
  { value: "last_90d", label: "90d" },
  { value: "last_1y", label: "1Y" },
]

export function RangeButtons({ preset, onChange }: { preset: string; onChange: (p: string) => void }) {
  return (
    <div className="inline-flex gap-0.5 p-[3px] rounded-full" style={{ background: "rgba(118,118,128,0.24)" }} role="group" aria-label="Date range">
      {QUICK.map((q) => {
        const on = preset === q.value
        return (
          <button
            key={q.value}
            type="button"
            onClick={() => onChange(q.value)}
            aria-pressed={on}
            className="px-3 py-[5px] rounded-full text-[12.5px] font-medium tabular-nums transition-colors duration-150"
            style={{ background: on ? "rgba(255,255,255,0.92)" : "transparent", color: on ? "#0b0b0d" : "var(--text-muted)" }}
          >
            {q.label}
          </button>
        )
      })}
    </div>
  )
}
