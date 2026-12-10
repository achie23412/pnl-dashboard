import { NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { STORE_TIMEZONE } from "@/lib/constants"
import { findOrder } from "@/lib/refund-link"
import { clearUsadropSwitchCache } from "@/lib/usadrop-switch"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { gql } from "@/lib/shopify-direct"

// The store's newest Shopify order (number + time), or null when it has none / can't be read
async function latestOrder(store: string): Promise<{ n: number; at: string } | null | "error"> {
  const cfg = SHOPIFY_STORES[store]
  if (!cfg) return "error"
  const token = await getShopifyToken(cfg.domain, cfg.envKey).catch(() => null)
  if (!token) return "error"
  try {
    const d = await gql<{ orders: { nodes: { name: string; createdAt: string }[] } }>(cfg.domain, token,
      `query { orders(first: 1, sortKey: CREATED_AT, reverse: true) { nodes { name createdAt } } }`, {})
    const o = d.orders.nodes[0]
    return o ? { n: Number(o.name.replace(/\D/g, "")) || 0, at: o.createdAt } : null
  } catch { return "error" }
}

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
    const dayIn = (iso: string | Date) => new Intl.DateTimeFormat("en-CA", { timeZone: STORE_TIMEZONE[b.store!] || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso))
    if (String(raw || "").trim().toLowerCase() === "all") {
      // Every order of this store is USAdrop (a store that never used ShipGoods)
      upd = { usadrop_from_order: "#1", usadrop_from_date: "2000-01-01" }
    } else if (digits) {
      // Look the order up in Shopify: it must exist; its day (store timezone) is when USAdrop starts
      const o = await findOrder(b.store, digits).catch(() => null)
      if (o) {
        upd = { usadrop_from_order: `#${digits}`, usadrop_from_date: dayIn(o.created_at) }
      } else {
        // Not placed yet? Allowed when it's the next number (or later): it starts on the newest order's day,
        // so the order counts as USAdrop the moment it comes in.
        const last = await latestOrder(b.store)
        if (last === "error") return NextResponse.json({ error: `Couldn't read ${b.store}'s orders in Shopify. Try again.` }, { status: 502 })
        if (last && Number(digits) <= last.n) return NextResponse.json({ error: `Order #${digits} isn't in ${b.store} in Shopify (newest is #${last.n}). Check the number.` }, { status: 400 })
        upd = { usadrop_from_order: `#${digits}`, usadrop_from_date: last ? dayIn(last.at) : dayIn(new Date()) }
      }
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
