import { NextResponse } from "next/server"
import { qcProducts, QC_SALES } from "@/lib/qc-trigger"
import { unstable_cache } from "next/cache"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// Products with 5+ sales (last 180 days), for the Quality Checks page. Cached 30 minutes.
const cached = unstable_cache(() => qcProducts(QC_SALES), ["qc-5-sales-v3"], { revalidate: 1800 })

export async function GET() {
  try {
    return NextResponse.json(await cached())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
