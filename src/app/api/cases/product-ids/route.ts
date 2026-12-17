// Owner check: which open product messages in the supplier Slack would get their Shopify product ID, and which can't be
// matched. Read-only: nothing is saved and nothing goes to Slack (the 15-minute case run adds them).
import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { addProductIds } from "@/lib/case-product-id"

export const dynamic = "force-dynamic"
export const maxDuration = 120

export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    return NextResponse.json(await addProductIds(true))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
