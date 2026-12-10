// GET → 7/14/30-day facts per Google product (keyed by "store|id" and "store|title"), plus today's room
// under the 15% feed rule. Every page that ranks product changes reads this (see lib/change-priority).
import { NextResponse } from "next/server"
import { googleProductMetrics } from "@/lib/google-product-metrics"
import { feedRoomToday } from "@/lib/gmc-health"
import { factKey } from "@/lib/change-priority"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET() {
  try {
    const [{ rows, errors }, room] = await Promise.all([googleProductMetrics(), feedRoomToday().catch(() => ({}))])
    const facts: Record<string, unknown> = {}
    for (const r of rows) {
      facts[factKey(r.store, r.id)] = r.metrics
      if (r.title) facts[factKey(r.store, r.title)] = r.metrics
    }
    return NextResponse.json({ facts, room, errors })
  } catch (e) {
    return NextResponse.json({ facts: {}, room: {}, error: e instanceof Error ? e.message : String(e) })
  }
}
