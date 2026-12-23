// Drafts whose price doesn't fit USAdrop's quote (draft-prices.ts), for Product Actions
import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { draftPriceFixes } from "@/lib/draft-prices"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    return NextResponse.json(await draftPriceFixes())
  } catch (e) {
    return NextResponse.json({ items: [], errors: [e instanceof Error ? e.message : String(e)] })
  }
}
