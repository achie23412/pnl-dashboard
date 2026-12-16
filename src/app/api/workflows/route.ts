import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { commslayerTokens } from "@/lib/commslayer"
import { complaintEvents, riskyProducts } from "@/lib/product-complaints"

export const dynamic = "force-dynamic"

// Run history and live counts for the Workflows page.
export async function GET() {
  const db = getServiceClient()
  const since = new Date(Date.now() - 30 * 86400000).toISOString()
  const dayAgo = new Date(Date.now() - 86400000).toISOString()
  const [log, refunds, tickets, flags, scans] = await Promise.all([
    db.from("refresh_log").select("*").gte("started_at", since).order("id", { ascending: false }).limit(60),
    db.from("cs_refunds").select("store,refund_date,order_number,reason,reason_note,conversation_url,items").gte("refund_date", since.slice(0, 10)),
    db.from("cs_tickets").select("*").eq("complaint", true),
    db.from("cs_product_flags").select("kind,status,store,product_title,updated_at"),
    // Counted in the database: reading every row was slow during the full scan and stopped at 1,000 rows (so the
    // page never showed more than 1,000 stores scanned; dashboard check, 16 Dec 2026)
    Promise.all([
      db.from("competitor_scan_state").select("domain", { count: "exact", head: true }).gte("last_scanned", dayAgo),
      db.from("competitor_scan_state").select("domain", { count: "exact", head: true }).gte("last_scanned", dayAgo).eq("last_ok", false),
      db.from("competitor_scan_state").select("last_scanned").gte("last_scanned", dayAgo).order("last_scanned", { ascending: false }).limit(1),
    ]).then(([t, f, l]) => ({ total: t.count ?? null, failed: f.count ?? null, last: (l.data?.[0]?.last_scanned as string | undefined) || null })),
  ])
  const risky = riskyProducts(complaintEvents(refunds.data || [], tickets.data || []))
  const told = new Set((flags.data || []).filter((f) => f.kind === "risky" && ["supplier_told", "cleared"].includes(f.status)).map((f) => `${f.store}|${String(f.product_title).trim().toLowerCase()}`))
  return NextResponse.json({
    refreshRuns: log.data || [],
    refreshError: log.error?.message || null,
    risky: { now: risky.length, notTold: risky.filter((r) => !told.has(r.key)).length },
    qualityOpen: (flags.data || []).filter((f) => f.kind === "quality" && ["open", "test_unit", "supplier"].includes(f.status)).length,
    priceAsked: (flags.data || []).filter((f) => f.kind === "price" && f.status === "asked").length,
    commslayer: commslayerTokens().length,
    // Opportunities cron: competitor stores scanned in the last 24h
    scans24h: scans,
  })
}
