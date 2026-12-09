"use client"
// Products that get refunded too often (refund rate rule in src/lib/refund-loss.ts), for the
// "Risky" badge on every page that lists products. One request per page load, shared.
import { useEffect, useState } from "react"
import type { ProductRisk } from "@/lib/refund-loss"

export type RiskLookup = (store: string, productIds?: (string | number | null | undefined)[] | null, title?: string | null) => ProductRisk | null

let pending: Promise<ProductRisk[]> | null = null
const load = () =>
  (pending ??= fetch("/api/refund-risk")
    .then((r) => r.json())
    .then((j) => (j.products || []) as ProductRisk[])
    .catch(() => {
      pending = null
      return [] as ProductRisk[]
    }))

// find → only risky products (red badge); findAny → every product with refunds (the "↩ n" link)
export function useRefundRisk(): { risky: ProductRisk[]; find: RiskLookup; findAny: RiskLookup } {
  const [all, setAll] = useState<ProductRisk[]>([])
  const risky = all.filter((p) => p.risky)
  useEffect(() => {
    let live = true
    load().then((r) => live && setAll(r))
    return () => {
      live = false
    }
  }, [])
  const lookup = (list: ProductRisk[]): RiskLookup => (store, productIds, title) => {
    const ids = (productIds || []).filter(Boolean).map(String)
    const t = (title || "").trim().toLowerCase()
    return (
      list.find((p) => p.store === store && ((p.product_id && ids.includes(p.product_id)) || (!!t && p.title.trim().toLowerCase() === t))) || null
    )
  }
  return { risky, find: lookup(risky), findAny: lookup(all.filter((p) => p.refunded_all > 0)) }
}
