"use client"
// Competitor coverage for keyword lists outside Find Competitors (Keyword Research, Seasons):
// how many tracked competitors sell the keyword, whether that's enough, whether our store sells it,
// and a "Find stores" button that opens Find Competitors on that keyword.
import { useEffect, useState } from "react"
import Link from "next/link"
import { Badge } from "@/components/ui"
import { wanted, needsMore, finderHref, ideasHref, normKeyword, type CoverageMap } from "@/lib/keyword-coverage"

export function useCoverage(market: string | null) {
  const [cov, setCov] = useState<{ market: string; map: CoverageMap; ourStores: string[] } | null>(null)
  useEffect(() => {
    if (!market) { setCov(null); return }
    let live = true
    fetch(`/api/competitor-finder?market=${market}&view=coverage`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (live && j?.coverage) setCov({ market, map: j.coverage, ourStores: j.ourStores || [] }) })
      .catch(() => {})
    return () => { live = false }
  }, [market])
  return cov && cov.market === market ? cov : null
}

export type CoverageInfo = { sellers: number; ours: number | null; brand: boolean; want: number; more: boolean }
export function coverageOf(map: CoverageMap | undefined, keyword: string, volume: number | null): CoverageInfo | null {
  const c = map?.[normKeyword(keyword)]
  if (!c) return null
  const [sellers, ours, brand] = c
  return { sellers, ours, brand: !!brand, want: wanted(volume), more: needsMore({ sellers, volume, brand: !!brand }) }
}

// "Tracked sellers" cell: 1/5 · Yes (needs more) + Find stores
// info: undefined = still loading, null = no data for this keyword
export function SellersCell({ info, keyword, market }: { info: CoverageInfo | null | undefined; keyword: string; market: string }) {
  if (info === undefined) return <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>…</span>
  if (!info) return <Link href={finderHref(normKeyword(keyword), market)} className="text-[10.5px] underline" style={{ color: "var(--accent)" }}>Find stores</Link>
  if (info.brand) return <span className="text-[11px]" style={{ color: "var(--text-dim)" }} title="A word in it isn't used by any tracked store: most likely a brand we can't sell">brand</span>
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap" title={`${info.sellers} tracked competitor${info.sellers === 1 ? "" : "s"} in ${market} sell this; we want ${info.want} for this many searches. ${info.more ? "Find more stores." : "Enough."}`}>
      <span className="text-[10.5px] tabular-nums" style={{ color: "var(--text-dim)" }}>{info.sellers}/{info.want}</span>
      <Badge tone={info.sellers === 0 ? "green" : info.more ? "amber" : "grey"}>{info.sellers === 0 ? "none" : info.more ? "need more" : "enough"}</Badge>
      <Link href={finderHref(normKeyword(keyword), market)} className="text-[10.5px] underline" style={{ color: "var(--accent)" }}>Find stores</Link>
    </span>
  )
}

// "Our store" cell: Yes · 3, or No + Product ideas when competitors sell it
export function OursCell({ info, keyword }: { info: CoverageInfo | null | undefined; keyword: string }) {
  if (!info || info.ours == null || info.brand) return <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>—</span>
  if (info.ours > 0) return <Badge tone="grey">Yes · {info.ours}</Badge>
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
      {info.sellers > 0 && <Link href={ideasHref(normKeyword(keyword))} className="text-[10.5px] underline" style={{ color: "var(--text-dim)" }}>Product ideas</Link>}
      <Badge tone={info.sellers > 0 ? "amber" : "grey"}>No</Badge>
    </span>
  )
}
