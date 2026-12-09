import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { STORE_TIMEZONE } from "@/lib/constants"
import { findOrder } from "@/lib/refund-link"
import { clearUsadropSwitchCache } from "@/lib/usadrop-switch"

export const dynamic = "force-dynamic"

export async function GET() {
  const { data, error } = await getServiceClient().from("store_settings").select("*").order("store")
  if (error) return NextResponse.json({ rows: [], error: error.message }, { status: 200 })
  return NextResponse.json({ rows: data || [] })
}

// PUT { store, media_buyer_fee_pct, media_buyer_fee_from (YYYY-MM-DD | null) } — Owner only
export async function PUT(req: Request) {
  const role = await getRole()
  if (role !== "owner") return NextResponse.json({ error: "Only the Owner can change store settings." }, { status: 403 })
  const b = (await req.json().catch(() => null)) as { store?: string; media_buyer_fee_pct?: number; media_buyer_fee_from?: string | null } | null
  if (!b?.store) return NextResponse.json({ error: "store needed" }, { status: 400 })
  // USAdrop switch: { store, usadrop_from_order: "#1234" | null }. Only these columns change.
  if ("usadrop_from_order" in (b as object)) {
    const raw = (b as { usadrop_from_order?: string | null }).usadrop_from_order
    const digits = String(raw || "").replace(/\D/g, "")
    let upd: Record<string, unknown> = { usadrop_from_order: null, usadrop_from_date: null }
    if (digits) {
      // Look the order up in Shopify: it must exist; its day (store timezone) is when USAdrop starts
      const o = await findOrder(b.store, digits).catch(() => null)
      if (!o) return NextResponse.json({ error: `Order #${digits} isn't in ${b.store} in Shopify. Check the number.` }, { status: 400 })
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: STORE_TIMEZONE[b.store] || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(o.created_at))
      upd = { usadrop_from_order: `#${digits}`, usadrop_from_date: day }
    }
    const { data, error } = await getServiceClient().from("store_settings")
      .upsert({ store: b.store, ...upd, updated_at: new Date().toISOString(), updated_by: role }, { onConflict: "store" }).select().single()
    if (error) return NextResponse.json({ error: /usadrop_from/.test(error.message) ? "Run supabase/usadrop-switch.sql in Supabase first." : error.message }, { status: 500 })
    clearUsadropSwitchCache()
    return NextResponse.json({ row: data })
  }
  const pct = Number(b.media_buyer_fee_pct)
  if (!Number.isFinite(pct) || pct < 0 || pct > 100) return NextResponse.json({ error: "Fee must be 0–100%." }, { status: 400 })
  const from = b.media_buyer_fee_from || null
  if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) return NextResponse.json({ error: "Start date must be YYYY-MM-DD." }, { status: 400 })
  const { data, error } = await getServiceClient()
    .from("store_settings")
    .upsert({ store: b.store, media_buyer_fee_pct: pct, media_buyer_fee_from: from, updated_at: new Date().toISOString(), updated_by: role }, { onConflict: "store" })
    .select()
    .single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ row: data })
}
