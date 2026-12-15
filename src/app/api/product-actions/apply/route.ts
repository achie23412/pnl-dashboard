// "Approve and apply" (direct, for a few items): makes the approved fixes in Shopify. The logic lives in lib/apply-items.ts;
// big batches go through the background job (api/product-actions/job) so they keep running without the page.
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { getRole } from "@/lib/auth-role"
import { applyOne, type ApplyItem, type ApplyResult } from "@/lib/apply-items"

export const maxDuration = 300

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const items: ApplyItem[] = Array.isArray(body.items) ? body.items.slice(0, 200) : []
  if (!items.length) return NextResponse.json({ error: "Nothing selected" }, { status: 400 })
  const ctx = { origin: req.nextUrl.origin, auth: { cookie: req.headers.get("cookie") || "" } }
  const results: ApplyResult[] = []
  // One at a time: Shopify's rate limit, and the feed counter must see each change before the next
  for (const it of items) {
    try { results.push(await applyOne(ctx, it)) }
    catch (e) { results.push({ id: it.id, ok: false, status: "failed", msg: e instanceof Error ? e.message : String(e) }) }
  }
  // Fresh store data on the next load, so applied fixes don't show up again as "To apply"
  if (results.some((r) => r.ok)) revalidateTag("listings")
  return NextResponse.json({ results, applied: results.filter((r) => r.status === "applied").length, queued: results.filter((r) => r.status === "queued").length, failed: results.filter((r) => !r.ok).length })
}
