// The Refresh button on Product Actions (owner, 23 Dec 2026: "read slack channels to see if we need to change products
// make a button for it", "a refresher since I just put the COG invoice so that you may need to reprice products").
//  GET             → when Slack was last read, and the supplier messages to check by hand
//  POST {step}     → "prices": the billed prices of the saved invoices become USAdrop prices, and the product list and
//                    price advice are built again from today's numbers · "slack": one round of reading the supplier chats
//  POST {hide}     → a "check in Slack" line is done
// Nothing is posted in Slack and nothing changes in Shopify: every fix still needs Approve and apply.
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { getRole } from "@/lib/auth-role"
import { kickPnl } from "@/lib/pnl-refresh"
import { readInvoiceOrders } from "@/lib/usadrop-invoices"
import { syncInvoicePrices, syncAgreedPrices } from "@/lib/usadrop-invoice-prices"
import { readSlackProducts, slackChecks, hideCheck } from "@/lib/slack-products"

export const dynamic = "force-dynamic"
export const maxDuration = 120

const fail = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })

export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try { return NextResponse.json(await slackChecks()) } catch (e) { return fail(e) }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = (await req.json().catch(() => ({}))) as { step?: string; hide?: string }
  try {
    if (b.hide) return NextResponse.json({ check: await hideCheck(String(b.hide)) })
    if (b.step === "slack") return NextResponse.json(await readSlackProducts())
    if (b.step === "prices") {
      const { orders } = await readInvoiceOrders()
      const last = orders.reduce<{ file: string; at: string } | null>((a, o) => (!a || o.uploaded_at > a.at ? { file: o.file, at: o.uploaded_at } : a), null)
      const r = await syncInvoicePrices()
      const agreed = await syncAgreedPrices()
      for (const tag of ["product-catalog", "price-suggestions", "listings"]) revalidateTag(tag)
      if (r.saved || agreed.saved) await kickPnl(req)
      return NextResponse.json({ saved: r.saved + agreed.saved, unmatched: r.unmatched, last })
    }
    return NextResponse.json({ error: "Unknown step" }, { status: 400 })
  } catch (e) { return fail(e) }
}
