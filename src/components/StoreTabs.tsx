"use client"
import { STORES, STORE_COLORS, storeLabel } from "@/lib/constants"
import type { StoreName } from "@/lib/constants"

export function StoreTabs({
  active,
  onChange,
}: {
  active: StoreName
  onChange: (s: StoreName) => void
}) {
  return (
    <div className="rounded-[10px] p-[3px] inline-flex gap-0.5 overflow-x-auto max-w-full" style={{ background: "var(--bg-elevated)" }}>
      {STORES.map((s) => {
        const isActive = s === active
        const color = s === "Overall" ? "#2f6fd6" : STORE_COLORS[s] || "#666"
        return (
          <button
            key={s}
            onClick={() => onChange(s)}
            className="relative px-3.5 h-8 rounded-[7px] text-[13px] font-medium whitespace-nowrap transition-colors duration-200"
            style={{
              background: isActive ? "var(--text)" : "transparent",
              color: isActive ? "var(--bg)" : "var(--text-muted)",
            }}
          >
            <div className="flex items-center gap-1.5">
              {s !== "Overall" && (
                <div
                  className="w-1.5 h-1.5 rounded-full transition-opacity"
                  style={{
                    background: color,
                    opacity: isActive ? 1 : 0.6,
                  }}
                />
              )}
              {storeLabel(s)}
            </div>
          </button>
        )
      })}
    </div>
  )
}
