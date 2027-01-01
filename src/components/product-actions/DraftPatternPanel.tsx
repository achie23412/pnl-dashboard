"use client"
// How the owner drafts, as learned from his own drafts (lib/draft-pattern.ts): the limits in use, how well they fit, and the
// question when other limits fit his newest drafts better. Folded, like the other things you look up now and then.
import { useEffect, useRef, useState } from "react"
import { FoldPanel } from "@/components/Section"
import { Button, Notice } from "@/components/ui"
import { AFTER_DAYS, BACK_ROAS, limitText, type PatternLimits, type SavedPattern } from "@/lib/draft-pattern"

const URL_ = "/api/product-actions/draft-pattern"
const STALE_MS = 30 * 3600_000 // checked every morning; older = that run didn't happen, so the page checks it itself
const dayOf = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })

export function DraftPatternPanel({ pattern, now, onChange }: { pattern: SavedPattern | null; now: number; onChange: (p: SavedPattern) => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const asked = useRef(false)
  const send = async (init?: RequestInit, url = URL_) => {
    setBusy(true); setError(null)
    try {
      const r = await fetch(url, { cache: "no-store", ...init })
      const j = await r.json()
      if (!r.ok || !j.limits) throw new Error(j.error || `HTTP ${r.status}`)
      onChange(j as SavedPattern)
    } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    setBusy(false)
  }
  const stale = !!pattern && (!pattern.checked_at || Date.now() - Date.parse(pattern.checked_at) > STALE_MS)
  useEffect(() => { if (stale && !asked.current) { asked.current = true; send(undefined, `${URL_}?learn=1`) } }, [stale]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!pattern) return null
  const c = pattern.check, next = c?.next || null
  const answer = (use: boolean, limits: PatternLimits) => send({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ use, limits }) })
  const rows: [string, string][] = !c ? [] : [
    [`Your own drafts, ${dayOf(c.from)} to ${dayOf(c.to)}`, `${c.found} of ${c.drafted} fit`],
    ["Each day tested without learning from that day", `${c.unseen} of ${c.drafted} found`],
    ["Fit too, but you kept them live", String(c.kept)],
    ...(c.after ? [[`Fit and stayed live ${AFTER_DAYS} more days`, `${c.after.products}: ${c.after.none} sold nothing, ${c.after.back} back at ROAS ${BACK_ROAS}+`] as [string, string]] : []),
  ]
  return (
    <>
      {next && (
        <Notice tone="warning">
          <div>Your newest drafts fit other limits better: {next.found} of {c!.drafted} instead of {c!.found}, with {next.kept} you kept instead of {c!.kept}.</div>
          <div className="mt-1">Now: {limitText(pattern.limits)}.</div>
          <div>New: {limitText(next.limits)}.</div>
          <div className="flex flex-wrap gap-2 mt-2">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => answer(true, next.limits)}>Use the new limits</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => answer(false, next.limits)}>Keep the limits I have</Button>
          </div>
        </Notice>
      )}
      <FoldPanel title="How you draft" sub={`${c ? `${c.found} of your ${c.drafted} own drafts fit` : busy ? "Reading your own drafts…" : "Not checked yet"} · ${now} fit${now === 1 ? "s" : ""} now`}>
        <div className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          <div style={{ color: "var(--text)" }}>{limitText(pattern.limits)}.</div>
          <div className="mt-2">
            {rows.map(([a, b]) => (
              <div key={a} className="flex items-baseline justify-between gap-3 py-1.5 border-t" style={{ borderColor: "rgba(255,255,255,0.06)" }}>
                <span className="min-w-0">{a}</span><span className="shrink-0 text-right tabular-nums max-sm:max-w-[55%]" style={{ color: "var(--text)" }}>{b}</span>
              </div>
            ))}
          </div>
          <div className="mt-2 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            {pattern.checked_at ? `Checked ${new Date(pattern.checked_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}. ` : ""}
            Checked again every morning with your newest drafts. Other limits are only used after your click.
          </div>
        </div>
      </FoldPanel>
      {error && <Notice tone="warning">How you draft: {error}</Notice>}
    </>
  )
}
