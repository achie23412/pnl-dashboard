import { NextRequest, NextResponse } from "next/server"
import { runPriceSlack } from "@/lib/price-slack"
import { runOverchargeSlack } from "@/lib/overcharge-slack"
import { runCogsSlack } from "@/lib/cogs-slack"
import { runAddressSlack, runShopifyAddressSlack } from "@/lib/address-slack"
import { runAgreedSlack } from "@/lib/usadrop-agreed"
import { runTrackingSlack } from "@/lib/tracking-slack"
import { runCsLogSlack, runSupplierIssuesSlack } from "@/lib/backend-slack"
import { runDisputeSlack } from "@/lib/dispute-slack"

export const dynamic = "force-dynamic"
export const maxDuration = 300 // price + address + COGS + agreed + open orders + CS log + USAdrop issues (Slack, every 2 h)

// Every 2 hours in the day: read the supplier's replies in #price-deductions (one reminder after 48 h),
// then post products that reached 20 (or 60) units in 30 days. See src/lib/price-slack.ts.
export async function GET(req: NextRequest) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    const price = await runPriceSlack()
    // Every run (every 2 h): ShipGoods orders billed above the quote → #supplier-payments, each order once. Replaces the
    // copy-and-WhatsApp box on COGS Invoices (owner, 13 Dec 2026). Billed below the quote is never posted (we paid less).
    const overcharge = await runOverchargeSlack(req.nextUrl.origin, { authorization: `Bearer ${process.env.CRON_SECRET}` }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    const auth = { authorization: `Bearer ${process.env.CRON_SECRET}` }
    const err = (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })
    // Every run (every 2 h): new address errors → #address-errors / #usadrop-address-errors (by order number), with a
    // ready email for Angel. ShipGoods' feed, then Shopify's own address check for USAdrop orders (USAdrop has no feed)
    const address = await runAddressSlack(req.nextUrl.origin, auth).catch(err)
    const addressShopify = await runShopifyAddressSlack().catch(err)
    // Once a day: products with COGS above 32% → the supplier's price channel, max 5 a day (src/lib/cogs-slack.ts)
    const cogs = req.nextUrl.searchParams.get("run") === "h10" ? await runCogsSlack(req.nextUrl.origin, auth).catch(err) : null
    // USAdrop quoted/billed above the agreed price or the order quote → #usadrop-supplier-payments, every run
    // (owner, 12 Dec 2026: "every time we overpay"); each finding is posted only once
    const agreed = await runAgreedSlack().catch(err)
    // Open-order issues (no tracking 48 h+, tracking stuck 3+ days) → #open-orders / #usadrop-open-orders (by order number),
    // one thread per order in the pinned format, later steps as replies in it (owner, 13 Dec 2026; src/lib/tracking-slack.ts)
    const tracking = await runTrackingSlack().catch(err)
    // Refunds / store credits with a supplier problem → #quality-check / #sizing / #order-updates / #open-orders (usadrop- twin
    // by order number), and the USAdrop Issues page → #usadrop-open-orders / #usadrop-supplier-discussions (src/lib/backend-slack.ts)
    const cslog = await runCsLogSlack().catch(err)
    const issues = await runSupplierIssuesSlack(req.nextUrl.origin).catch(err)
    // Chargebacks / inquiries → #cs-angel: one thread per dispute, deadline reminders (3 days, 24 h), outcome (owner, 13 Dec 2026)
    const disputes = await runDisputeSlack(req.nextUrl.origin, auth).catch(err)
    return NextResponse.json({ ...price, overcharge, address, addressShopify, cogs, agreed, tracking, cslog, issues, disputes })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
