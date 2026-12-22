import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { setStatus } from "@/lib/opportunity-db"
import { canTransition, type OppStatus } from "@/lib/opportunity-engine"
import { WORKFLOW_STORES } from "@/lib/listing-workflow"

// POST {ids: number[], to: "approved" | "rejected" | "saved" | "under_review", target_store?: string, move?: boolean}
// target_store fills in the store of an idea that has none. move: true (Full process, Refill) = the idea was picked for
// this store, so it goes to this store, also when it was first meant for another one (22 Dec 2026: 17 of 37 picks went
// to the wrong store's list).
const BULK_ALLOWED: OppStatus[] = ["approved", "rejected", "saved", "under_review"]

export async function POST(req: NextRequest) {
  const body = (await req.json().catch(() => null)) as { ids?: number[]; to?: OppStatus; target_store?: string; move?: boolean } | null
  if (!body?.ids?.length || !body.to || !BULK_ALLOWED.includes(body.to)) {
    return NextResponse.json({ error: "ids and a valid target status are required" }, { status: 400 })
  }
  if (body.move && !WORKFLOW_STORES.includes(body.target_store || "")) return NextResponse.json({ error: `Unknown store "${body.target_store || ""}"` }, { status: 400 })
  const db = getServiceClient()
  const { data: rows, error } = await db.from("opportunities").select("id,status,target_store").in("id", body.ids)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const results: { id: number; ok: boolean; error?: string }[] = []
  for (const r of rows || []) {
    const from = r.status as OppStatus
    if (!canTransition(from, body.to)) {
      results.push({ id: r.id, ok: false, error: `can't go from ${from} to ${body.to}` })
      continue
    }
    const store = (body.move ? body.target_store : r.target_store || body.target_store) || null
    if (body.to === "approved" && !store) {
      results.push({ id: r.id, ok: false, error: "no store chosen" })
      continue
    }
    try {
      await setStatus(db, r.id, body.to, `Bulk: ${from} → ${body.to}.${r.target_store && store !== r.target_store ? ` Picked for ${store} (was meant for ${r.target_store}).` : ""}`, store && store !== r.target_store ? { target_store: store } : {}, [from])
      results.push({ id: r.id, ok: true })
    } catch (e: unknown) {
      results.push({ id: r.id, ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return NextResponse.json({ results })
}
