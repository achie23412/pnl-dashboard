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
    <div className="rounded-2xl p-4 mb-4" style={{ background: "var(--bg-elevated)", border: "1px solid var(--border)" }}>
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <div className="text-[13px] font-semibold">Back-check: did today&apos;s fixes really go through?</div>
          <div className="text-[11.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>
            Every product changed today, read live from Shopify. Checks again by itself after every change. Read only.
          </div>
          {/* What is checked: folded (owner, 17 Dec 2026: "to many text") */}
          <More label="What is checked" className="mt-0.5">
            Price on every variant, one compare-at above the price (max 70% off), size names and order, size chart labels (S (UK 8/10) / S (US 4-6)), draft / live status (live = on the Online Store), a clean title and description. Approved fixes that failed or never ran count as problems too, and so does anything that couldn&apos;t be read.
          </More>
        </div>
        <Button size="sm" disabled={busy} onClick={run}>{busy ? "Checking…" : "Check again"}</Button>
      </div>
      {err && <div className="text-[12px] mt-2" style={{ color: "var(--red)" }}>Back-check failed: {err}</div>}
      {res && (
        <>
          <div className="flex flex-wrap gap-2 mt-3">
            {Object.entries(res.stores).map(([s, v]) => (
              <span key={s} className="text-[12px] rounded-lg px-2.5 py-1" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.08)" }}>
                <span style={{ color: STORE_COLORS[s] || "var(--text)" }}>●</span> {s}: <b style={{ color: v.problems ? "var(--red)" : "var(--green)" }}>{v.ok} of {v.checked} OK</b>{v.problems ? ` · ${v.problems} problem${v.problems === 1 ? "" : "s"}` : ""}
              </span>
            ))}
            {!total && <span className="text-[12px]" style={{ color: "var(--text-dim)" }}>Nothing applied today yet.</span>}
          </div>
          {allGood && total > 0 && <div className="text-[12.5px] mt-2" style={{ color: "var(--green)" }}>✓ All {total} checks passed: every approved fix went through and is live in Shopify exactly as applied.</div>}
          {res.errors.map((e) => <div key={e} className="text-[12px] mt-2" style={{ color: "var(--red)" }}>Couldn&apos;t read {e}</div>)}
          {problems.length > 0 && (
            <div className="mt-3 text-[12px]">
              <div className="font-semibold mb-1" style={{ color: "var(--red)" }}>{problems.length} not right: fix these</div>
              {problems.map((r) => (
                <div key={`${r.store}|${r.product_id}|${r.kind}|${r.title}|${r.problem}`} className="py-1 border-t" style={{ borderColor: "rgba(255,255,255,0.06)" }}>
                  <span style={{ color: STORE_COLORS[r.store] || "var(--text)" }}>●</span> {storeLabel(r.store)} · {KIND[r.kind] || r.kind} · {r.title}: <span style={{ color: "var(--red)" }}>{r.problem}</span>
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
                <div key={`${r.store}|${r.product_id}|${r.kind}`}>✓ {r.store} · {KIND[r.kind] || r.kind} · {r.title} · live: {r.live}</div>
              ))}
            </div>
          )}
          <div className="text-[11px] mt-2" style={{ color: "var(--text-dim)" }}>Checked {new Date(res.checked_at).toLocaleTimeString("en-GB", { timeZone: "Europe/Amsterdam" })}</div>
        </>
      )}
    </div>
  )
}
