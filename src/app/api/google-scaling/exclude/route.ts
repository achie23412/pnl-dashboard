// Exclude on Google Ads Scaling (owner, 25 Dec 2026): POST { store, items: Item IDs }. Owner only, after the question on
// the page. The change itself, Google's own check before it and the read-back after it: lib/google-exclude.ts.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { GMC_STORES } from "@/lib/gmc-health"
import { excludeItems } from "@/lib/google-exclude"

export const dynamic = "force-dynamic"
export const maxDuration = 120

const MAX = 200 // one request; every Item ID counts against Google's daily limit

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = await req.json().catch(() => ({}))
  const store = String(b.store || ""), items: string[] = Array.isArray(b.items) ? b.items.map(String) : []
  if (!GMC_STORES.includes(store)) return NextResponse.json({ error: `Pick a Google store: ${GMC_STORES.join(", ")}` }, { status: 400 })
  if (!items.length) return NextResponse.json({ error: "Nothing selected" }, { status: 400 })
  if (items.length > MAX) return NextResponse.json({ error: `At most ${MAX} at once` }, { status: 400 })
  if (items.some((x) => !/^shopify_[a-z]+_\d+_\d+$/i.test(x))) return NextResponse.json({ error: "That isn't an Item ID of a Shopify product" }, { status: 400 })
  try { return NextResponse.json(await excludeItems(store, items)) }
  catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 }) }
}
