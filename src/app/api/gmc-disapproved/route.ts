// Products disapproved in Google Merchant Center (Shopping ads / free listings), one row per
// product, with the link to fix them on GMC Health. Used by Product Alerts and other pages.
import { NextResponse } from "next/server"
import { disapprovedProducts } from "@/lib/gmc-health"

export const dynamic = "force-dynamic"

export async function GET() {
  try {
    return NextResponse.json({ products: await disapprovedProducts() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
