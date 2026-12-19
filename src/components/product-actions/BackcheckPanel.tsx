"use client"
// Back-check of today's applied fixes, read live from Shopify (owner, 15 Dec 2026). Read only.
// Runs by itself after every change (owner, 18 Dec 2026: "make this automatic when we change something back check it
// for all things we changed"): the feed bar sees a change within 3 seconds and tells this panel ("feed-stamp"); it
// waits until changes stop for 8 seconds (a batch makes many), then checks everything again.
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui"
import { More } from "@/components/Section"
import { STORE_COLORS, storeLabel } from "@/lib/constants"

type Row = { store: string; product_id: string; title: string; kind: string; want: string; ok: boolean; problem: string | null; live: string }
type Res = { day: string; checked_at: string; stores: Record<string, { checked: number; ok: number; problems: number }>; rows: Row[]; errors: string[] }
const KIND: Record<string, string> = { price: "Price", title: "Size format", chart: "Size chart labels", draft: "Draft", publish: "Publish", listing: "Title / description", apply: "Approved fix" }

export function BackcheckPanel() {
  const [res, setRes] = useState<Res | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [showOk, setShowOk] = useState(false)
  const running = useRef(false)
  const again = useRef(false)
  const run = () => {
    if (running.current) { again.current = true; return }
    running.current = true; again.current = false
    setBusy(true); setErr(null)
    fetch("/api/product-actions/backcheck", { cache: "no-store" })
      .then(async (r) => { const j = await r.json(); if (!r.ok) throw new Error(j.error || r.statusText); setRes(j) })
      .catch((e) => setErr(String(e.message || e)))
      .finally(() => { setBusy(false); running.current = false; if (again.current) run() })
  }
  useEffect(run, [])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | undefined
    const soon = () => { clearTimeout(t); t = setTimeout(run, 8000) }
    window.addEventListener("feed-stamp", soon)
    window.addEventListener("feed-applied", soon)
    return () => { clearTimeout(t); window.removeEventListener("feed-stamp", soon); window.removeEventListener("feed-applied", soon) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const problems = res?.rows.filter((r) => !r.ok) || []
  const total = res?.rows.length || 0
  const allGood = res && !problems.length && !res.errors.length
  return (
    <div className="glass rounded-2xl px-6 py-5 mb-4">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-[15px] font-medium">Back-check: did today&apos;s fixes really go through?</div>
          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
            Every product changed today, read live from Shopify.
          </div>
          {/* What is checked: folded (owner, 17 Dec 2026: "to many text") */}
          <More label="What is checked" className="mt-0.5">
            It checks again by itself after every change and only reads. Price on every variant, one compare-at above the price (max 70% off), size names and order, size chart labels (S (UK 8/10) / S (US 4-6)), draft / live status (live = on the Online Store), a clean title and description. Approved fixes that failed or never ran count as problems too, and so does anything that couldn&apos;t be read.
          </More>
        </div>
        <Button size="sm" disabled={busy} onClick={run}>{busy ? "Checking…" : "Check again"}</Button>
      </div>
      {err && <div className="text-[12px] mt-2" style={{ color: "var(--red)" }}>Back-check failed: {err}</div>}
      {res && (
        <>
          <div className="flex flex-wrap gap-2 mt-3">
            {Object.entries(res.stores).map(([s, v]) => (
              <span key={s} className="callout inline-flex items-center gap-2 text-[12px]" style={{ color: "var(--text-muted)" }} title={v.problems ? `${v.problems} problem${v.problems === 1 ? "" : "s"}` : "Everything went through"}>
                <span aria-hidden className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[s] || "var(--text)" }} />{storeLabel(s)} <span className="tabular-nums" style={{ color: v.problems ? "var(--red)" : "var(--green)" }}>{v.ok} of {v.checked} OK</span>
              </span>
            ))}
            {!total && <span className="text-[12px]" style={{ color: "var(--text-dim)" }}>Nothing applied today yet.</span>}
          </div>
          {allGood && total > 0 && <div className="text-[12.5px] mt-2" style={{ color: "var(--green)" }}>✓ All {total} checks passed: every approved fix went through and is live in Shopify exactly as applied.</div>}
          {res.errors.map((e) => <div key={e} className="text-[12px] mt-2" style={{ color: "var(--red)" }}>Couldn&apos;t read {e}</div>)}
          {problems.length > 0 && (
            <div className="mt-3 text-[12px]">
              <div className="font-medium mb-1" style={{ color: "var(--text)" }}>{problems.length} not right: fix these</div>
              {problems.map((r) => (
                <div key={`${r.store}|${r.product_id}|${r.kind}|${r.title}|${r.problem}`} className="flex flex-wrap items-center gap-x-2.5 py-2 border-t" style={{ borderColor: "rgba(255,255,255,0.06)", color: "var(--text-muted)" }}>
                  <span aria-hidden className="w-1.5 h-1.5 rounded-full shrink-0" style={{ background: STORE_COLORS[r.store] || "var(--text)" }} />
                  <span className="w-[120px] shrink-0 truncate">{storeLabel(r.store)}</span>
                  <span style={{ color: "var(--text)" }}>{r.title}</span>
                  <span>{KIND[r.kind] || r.kind}: <span style={{ color: "var(--red)" }}>{r.problem}</span></span>
                </div>
              ))}
            </div>
          )}
          {total > 0 && (
            <button className="text-[11.5px] underline mt-2" style={{ color: "var(--text-dim)" }} onClick={() => setShowOk(!showOk)}>{showOk ? "Hide" : "Show"} the {total - problems.length} that are OK</button>
          )}
          {showOk && (
            <div className="mt-1 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
              {res.rows.filter((r) => r.ok).map((r) => (
                <div key={`${r.store}|${r.product_id}|${r.kind}`}>✓ {storeLabel(r.store)} · {KIND[r.kind] || r.kind} · {r.title} · live: {r.live}</div>
              ))}
            </div>
          )}
          <div className="text-[11px] mt-2" style={{ color: "var(--text-dim)" }}>Checked {new Date(res.checked_at).toLocaleTimeString("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", minute: "2-digit" })}</div>
        </>
      )}
    </div>
  )
}
