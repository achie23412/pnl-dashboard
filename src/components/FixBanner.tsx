"use client"
import { storeLabel } from "@/lib/constants"
import { useEffect, useState } from "react"

export type FixContext = {
  title: string
  why: string
  fix: string
  source: string
  store: string | null
}

export function useFixContext(): FixContext | null {
  const [ctx, setCtx] = useState<FixContext | null>(null)
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const title = sp.get("fix_title")
    if (!title) return
    setCtx({
      title,
      why: sp.get("fix_why") || "",
      fix: sp.get("fix_action") || "",
      source: sp.get("fix_source") || "",
      store: sp.get("fix_store") || null,
    })
  }, [])
  return ctx
}

export function FixBanner({ onApply }: { onApply?: (ctx: FixContext) => void }) {
  const ctx = useFixContext()
  const [dismissed, setDismissed] = useState(false)
  const [applied, setApplied] = useState(false)

  useEffect(() => {
    setDismissed(false)
    setApplied(false)
  }, [ctx?.title])

  if (!ctx || dismissed) return null

  const steps = ctx.fix
    .split(/\.\s+/)
    .map((s) => s.trim().replace(/\.$/, ""))
    .filter((s) => s.length > 0)

  return (
    <div
      className="glass rounded-xl p-5 mb-4 relative"
    >
      <button
        onClick={() => setDismissed(true)}
        className="absolute top-3 right-3 w-6 h-6 flex items-center justify-center rounded-md hover:bg-white/10 transition-colors"
        style={{ color: "var(--text-dim)" }}
        aria-label="Close this box"
      >
        ✕
      </button>

      <div className="flex items-start gap-3 mb-3">
        <div className="flex-1 min-w-0 pr-6">
          <div className="text-[14.5px] font-semibold" style={{ color: "var(--text)" }}>
            {ctx.title}
          </div>
          {ctx.store && (
            <div className="text-[11.5px] mt-0.5" style={{ color: "#85b3ee" }}>
              {storeLabel(ctx.store)}
            </div>
          )}
        </div>
      </div>

      {ctx.why && (
        <div
          className="rounded-lg px-3 py-2 mb-3 text-[12.5px] leading-relaxed"
          style={{ background: "var(--bg-surface)", color: "var(--text-muted)" }}
        >
          <span className="font-semibold" style={{ color: "var(--text)" }}>Why: </span>
          {ctx.why}
        </div>
      )}

      <div className="mb-3">
        <div className="text-[13px] font-medium mb-1.5" style={{ color: "var(--text-muted)" }}>
          How to fix
        </div>
        <div className="space-y-1.5">
          {steps.map((step, i) => (
            <div key={i} className="flex items-start gap-2">
              <div
                className="shrink-0 w-[18px] h-[18px] rounded-full flex items-center justify-center text-[11.5px] font-semibold mt-px"
                style={{ background: "var(--bg-elevated)", color: "var(--text-muted)" }}
              >
                {i + 1}
              </div>
              <div className="text-[12.5px] leading-relaxed" style={{ color: "var(--text)" }}>
                {step}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="flex items-center gap-2">
        {onApply && !applied && (
          <button
            onClick={() => {
              onApply(ctx)
              setApplied(true)
            }}
            className="px-4 py-1.5 rounded-lg text-[12.5px] font-semibold transition-colors hover:brightness-110"
            style={{ background: "var(--accent)", color: "#fff" }}
          >
            Fix it →
          </button>
        )}
        {applied && (
          <span className="px-4 py-1.5 rounded-lg text-[12.5px] font-semibold" style={{ background: "rgba(76,195,138,0.15)", color: "var(--green)" }}>
            ✓ Applied
          </span>
        )}
        <button
          onClick={() => setDismissed(true)}
          className="px-3 py-1.5 rounded-lg text-[12.5px]"
          style={{ color: "var(--text-dim)" }}
        >
          Close
        </button>
        <div className="ml-auto text-[11.5px]" style={{ color: "var(--text-dim)" }}>
          {ctx.source.split(":")[0]}
        </div>
      </div>
    </div>
  )
}
