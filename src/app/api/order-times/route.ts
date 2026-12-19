// When the orders of the last 60 hours came in, per store (saved by the Shopify sync, every 3 minutes). Read-only, no
// customer data: only the minute and the amount in the store's own currency. Home shows today against yesterday with it.
import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { STOPPED_STORES } from "@/lib/constants"
import type { OrderTimes } from "@/lib/shopify-direct"

export const dynamic = "force-dynamic"

export async function GET() {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not available" }, { status: 403 })
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", "order-times").maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const all = (data?.result || {}) as Record<string, OrderTimes>
  return NextResponse.json({ stores: Object.fromEntries(Object.entries(all).filter(([store]) => !STOPPED_STORES[store])) })
}
