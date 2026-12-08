import { NextResponse } from "next/server"
import { orderCogsForRange, orderCogsByDay } from "@/lib/order-cogs"

export const dynamic = "force-dynamic"

export const maxDuration = 60

// Last good rows per query: a ShipGoods error (e.g. 429 rate limit) shows these instead of nothing
const lastGood = new Map<string, unknown[]>()

// GET ?date=YYYY-MM-DD, or ?from=&to= (max 31 days) → actual ShipGoods cost per store for the
// orders placed in those days (USD)
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams
  const from = sp.get("from") || sp.get("date") || ""
  const to = sp.get("to") || from
  const ok = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  if (!ok(from) || !ok(to) || to < from) return NextResponse.json({ error: "date=YYYY-MM-DD or from=&to= needed" }, { status: 400 })
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 31) return NextResponse.json({ error: "max 31 days", rows: [] }, { status: 400 })
  const key = `${from}|${to}|${sp.get("by") === "day" ? "day" : "range"}`
  try {
    // &by=day → one row per store per day (with date)
    const rows = sp.get("by") === "day" ? await orderCogsByDay(from, to) : await orderCogsForRange(from, to)
    lastGood.set(key, rows)
    if (lastGood.size > 200) lastGood.delete(lastGood.keys().next().value as string)
    return NextResponse.json({ rows })
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    const old = lastGood.get(key)
    if (old) return NextResponse.json({ rows: old, stale: true, error }, { status: 200 })
    return NextResponse.json({ rows: [], error }, { status: 200 })
  }
}
