// GET ?from=&to= → USAdrop order costs, products sold without a USAdrop quote, and the quote sheet link.
import { NextRequest, NextResponse } from "next/server"
import { usadropOrderCosts, usadropSheetUrl } from "@/lib/usadrop-cogs"
import { loadUsadropSwitch } from "@/lib/usadrop-switch"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  const u = new URL(req.url)
  const today = new Date().toISOString().slice(0, 10)
  const to = u.searchParams.get("to") || today
  const from = u.searchParams.get("from") || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  try {
    const [data, sw] = await Promise.all([usadropOrderCosts(from, to), loadUsadropSwitch()])
    return NextResponse.json({ switch: sw, stores: Object.keys(sw), sheet: usadropSheetUrl(), ...data })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
