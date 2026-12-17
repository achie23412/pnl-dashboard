import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { launchStatus } from "@/lib/launch-reminder"

export const dynamic = "force-dynamic"

// GET: per store, new listings live today, Shopify drafts waiting, feed room, and whether the put-live reminder is due
// (the sidebar's red count on Product Launch)
export async function GET() {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  try {
    return NextResponse.json({ stores: await launchStatus() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
