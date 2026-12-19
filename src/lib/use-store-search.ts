"use client"
// The order and product half of the menu search (owner, 19 Dec 2026). Waits until typing stops, then asks /api/search.
import { useEffect, useState } from "react"

export type OrderHit = { store: string; order: string; customer: string | null; created_at: string; status: string }
export type ProductHit = { store: string; title: string; live: boolean; url: string }
export type Found = { q: string; orders: OrderHit[]; products: ProductHit[]; failed: string[] }

export function useStoreSearch(query: string, enabled: boolean): { found: Found | null; busy: boolean; error: string | null } {
  const q = query.trim()
  const on = enabled && q.length >= 3
  const [found, setFound] = useState<Found | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setError(null)
    if (!on) { setFound(null); return }
    const stop = new AbortController()
    const t = setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { signal: stop.signal, cache: "no-store" })
        .then(async (r) => { const j = await r.json().catch(() => null); if (!r.ok || !j) throw new Error(j?.error || `HTTP ${r.status}`); return j as Found })
        .then((j) => { if (!stop.signal.aborted) setFound(j) })
        .catch((e) => { if (!stop.signal.aborted) setError(e instanceof Error ? e.message : String(e)) })
    }, 400)
    return () => { clearTimeout(t); stop.abort() }
  }, [q, on])
  const current = on && found?.q === q ? found : null
  return { found: current, busy: on && !current && !error, error: on ? error : null }
}
