// Colours / variants the supplier says are out of stock and Shopify still sells (supplier-stock.ts), for Product Actions
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { supplierStock } from "@/lib/supplier-stock"

export const dynamic = "force-dynamic"
export const maxDuration = 120

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    return NextResponse.json(await supplierStock(req.nextUrl.searchParams.get("fresh") === "1"))
  } catch (e) {
    return NextResponse.json({ items: [], errors: [e instanceof Error ? e.message : String(e)] })
  }
}
