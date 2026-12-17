// USAdrop prices per product (USD), kept in the dashboard. GET: all. POST (owner): { rows: [{ store, product_id,
// title?, price_usd }] }; price_usd empty or 0 removes that product's price. See lib/usadrop-prices.ts.
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { kickPnl } from "@/lib/pnl-refresh"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { loadUsadropPrices, clearUsadropPrices } from "@/lib/usadrop-prices"

export const dynamic = "force-dynamic"

export async function GET() {
  const { rows, error } = await loadUsadropPrices()
  return NextResponse.json({ prices: rows, error })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const rows = (Array.isArray(body.rows) ? body.rows : []) as { store?: string; product_id?: string; title?: string; price_usd?: number | string | null }[]
  const clean = rows.map((r) => ({ store: String(r.store || "").trim(), product_id: String(r.product_id || "").replace(/\D/g, ""), title: r.title ? String(r.title) : null, price: Number(String(r.price_usd ?? "").replace(",", ".")) || 0 }))
    .filter((r) => r.store && r.product_id)
  if (!clean.length) return NextResponse.json({ error: "Nothing to save (store and product_id needed)" }, { status: 400 })
  const sb = getServiceClient()
  const upsert = clean.filter((r) => r.price > 0).map((r) => ({ store: r.store, product_id: r.product_id, title: r.title, price_usd: Math.round(r.price * 100) / 100, updated_at: new Date().toISOString(), updated_by: "owner" }))
  const remove = clean.filter((r) => !(r.price > 0))
  if (upsert.length) {
    const { error } = await sb.from("usadrop_prices").upsert(upsert, { onConflict: "store,product_id" })
    if (error) return NextResponse.json({ error: /relation|does not exist|schema cache/i.test(error.message) ? "Run supabase/usadrop-prices.sql in Supabase first" : error.message }, { status: 500 })
  }
  for (const r of remove) await sb.from("usadrop_prices").delete().eq("store", r.store).eq("product_id", r.product_id)
  clearUsadropPrices()
  // Every page that works from COGS picks the new price up right away
  revalidateTag("product-catalog")
  revalidateTag("price-suggestions")
  await kickPnl(req)
  return NextResponse.json({ ok: true, saved: upsert.length, removed: remove.length })
}
