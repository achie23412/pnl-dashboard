// Orders above the USAdrop switch that ShipGoods fulfilled after all (owner, 14 Dec 2026). GET: the marks.
// POST { store, order, on } (owner): mark / unmark. See lib/usadrop-not-ours.ts.
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { kickPnl } from "@/lib/pnl-refresh"
import { getRole } from "@/lib/auth-role"
import { loadNotOurs, setNotOurs } from "@/lib/usadrop-not-ours"
import { SHOPIFY_STORES } from "@/lib/constants"

export const dynamic = "force-dynamic"

export async function GET() {
  try { return NextResponse.json({ rows: (await loadNotOurs(true)).rows }) }
  catch (e) { return NextResponse.json({ rows: [], error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = (await req.json().catch(() => null)) as { store?: string; order?: string; on?: boolean } | null
  if (!b?.store || !SHOPIFY_STORES[b.store] || !String(b.order || "").replace(/\D/g, "")) return NextResponse.json({ error: "store and order needed" }, { status: 400 })
  try {
    const rows = await setNotOurs(b.store, String(b.order), b.on !== false, "owner")
    revalidateTag("product-catalog"); revalidateTag("price-suggestions"); await kickPnl(req)
    return NextResponse.json({ ok: true, rows })
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
}
