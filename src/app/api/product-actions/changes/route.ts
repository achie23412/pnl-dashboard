// GET → every product change that was applied (owner, 11 Dec 2026: "a section where it shows all products and
// changes that have been made and applied"). Google stores: the feed-change log (drafts, publishes, prices, fixes).
// Other stores (Lumé): applied price changes. ?days=60 (max 365).
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { isGoogleStore } from "@/lib/gmc-health"

export const dynamic = "force-dynamic"

export interface AppliedChange {
  at: string; store: string; product: string | null; product_id: string | null; kind: string
  old_value: string | null; new_value: string | null; reason: string; by: string | null
}

export async function GET(req: NextRequest) {
  const days = Math.min(365, Math.max(1, Number(req.nextUrl.searchParams.get("days")) || 60))
  const since = new Date(Date.now() - days * 86400000).toISOString()
  const db = getServiceClient()
  const page = async <T,>(q: (from: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>) => {
    const out: T[] = []
    for (let from = 0; from < 20000; from += 1000) {
      const { data, error } = await q(from)
      if (error) throw new Error(error.message)
      out.push(...(data || []))
      if (!data || data.length < 1000) break
    }
    return out
  }
  try {
    const [feed, prices] = await Promise.all([
      page<{ applied_at: string | null; created_at: string; store: string; title: string | null; product_id: string; kind: string; old_value: string | null; new_value: string | null; reason: string; created_by: string | null }>((from) =>
        db.from("feed_changes").select("applied_at, created_at, store, title, product_id, kind, old_value, new_value, reason, created_by")
          .eq("status", "applied").gte("created_at", since).order("created_at", { ascending: false }).range(from, from + 999)),
      page<{ created_at: string; store: string; product_name: string; old_price: number | null; new_price: number | null; rule: string | null }>((from) =>
        db.from("price_changes").select("created_at, store, product_name, old_price, new_price, rule")
          .eq("status", "applied").gte("created_at", since).order("created_at", { ascending: false }).range(from, from + 999)),
    ])
    const rows: AppliedChange[] = [
      ...feed.map((f) => ({ at: f.applied_at || f.created_at, store: f.store, product: f.title, product_id: f.product_id, kind: f.kind, old_value: f.old_value, new_value: f.new_value, reason: f.reason, by: f.created_by })),
      // Google price changes are already in the feed log; only the other stores come from price_changes
      ...prices.filter((p) => !isGoogleStore(p.store)).map((p) => ({ at: p.created_at, store: p.store, product: p.product_name, product_id: null, kind: "price", old_value: p.old_price != null ? Number(p.old_price).toFixed(2) : null, new_value: p.new_price != null ? Number(p.new_price).toFixed(2) : null, reason: `Price: ${p.rule || "manual"}`, by: null })),
    ].sort((a, b) => b.at.localeCompare(a.at))
    return NextResponse.json({ days, rows })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
