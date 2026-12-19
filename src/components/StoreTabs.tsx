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
    <div className="glass rounded-full p-1.5 inline-flex gap-1 overflow-x-auto max-w-full">
      {STORES.map((s) => {
        const isActive = s === active
        const color = s === "Overall" ? "#0a84ff" : STORE_COLORS[s] || "#666"
        return (
          <button
            key={s}
            onClick={() => onChange(s)}
            className="relative px-4 py-2 rounded-full text-[13px] font-medium whitespace-nowrap transition-all duration-200"
            style={{
              background: isActive ? "#f5f5f7" : "transparent",
              color: isActive ? "#0b0b0d" : "var(--text-muted)",
              boxShadow: isActive ? "0 2px 10px rgba(0,0,0,0.35)" : "none",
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
