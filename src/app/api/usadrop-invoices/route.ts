// USAdrop invoices. GET: the billed orders saved so far (latest first). POST (owner, multipart "file"): read
// USAdrop's invoice export (.xlsx or .csv) and save each order's billed amount (USD) as its COGS.
// ?preview=1 only reads the file and returns what would be saved. See lib/usadrop-invoices.ts.
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { getRole } from "@/lib/auth-role"
import { parseInvoice, saveInvoiceOrders, readInvoiceOrders, splitNewOrders, saveInvoiceCredits } from "@/lib/usadrop-invoices"
import { usadropOrderCosts } from "@/lib/usadrop-cogs"
import { casesNow } from "@/lib/case-run"
import { syncInvoicePrices, syncAgreedPrices, billedWithQuotes } from "@/lib/usadrop-invoice-prices"

export const dynamic = "force-dynamic"
export const maxDuration = 60

// GET: billed orders saved so far (latest first) + USAdrop orders of the last 45 days that aren't billed yet
// (owner, 12 Dec 2026: "leave the rest open: we haven't paid everything yet"). Their COGS = USAdrop prices only (no price = $0).
export async function GET(req: NextRequest) {
  // ?billed=1: billed orders with each line next to its USAdrop quote (COGS Invoices page)
  if (req.nextUrl.searchParams.get("billed")) {
    try { return NextResponse.json({ orders: await billedWithQuotes() }) }
    catch (e) { return NextResponse.json({ orders: [], error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
  }
  try {
    const [{ orders, store }, open] = await Promise.all([
      readInvoiceOrders(),
      (async () => {
        const to = new Date().toISOString().slice(0, 10)
        const from = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10)
        const { orders: ud } = await usadropOrderCosts(from, to)
        return ud.filter((o) => !o.invoiced).map((o) => ({ store: o.store, order: o.order, date: o.date, estimate_usd: o.cogs_usd, unquoted: o.unquoted, quote_order: !!o.quote_order, shipped: !!o.shipped, fulfillment: o.fulfillment || null }))
          .sort((a, b) => (a.date < b.date ? 1 : -1))
      })().catch((e) => ({ error: e instanceof Error ? e.message : String(e) })),
    ])
    const sorted = [...orders].sort((a, b) => (a.uploaded_at < b.uploaded_at ? 1 : a.uploaded_at > b.uploaded_at ? -1 : String(b.order_date).localeCompare(String(a.order_date))))
    const last = sorted[0]
    return NextResponse.json({
      last_upload: last ? { at: last.uploaded_at, file: last.file } : null,
      orders: sorted.slice(0, 300), billed_count: orders.length, billed_usd: Math.round(orders.reduce((s, o) => s + o.billed_usd, 0) * 100) / 100, storage: store,
      open: Array.isArray(open) ? open : [], open_error: Array.isArray(open) ? null : open.error,
    })
  } catch (e) {
    return NextResponse.json({ orders: [], open: [], error: e instanceof Error ? e.message : String(e) })
  }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  // ?sync_prices=1: only turn the saved invoices' billed item prices into USAdrop prices (no file)
  if (req.nextUrl.searchParams.get("sync_prices")) {
    try {
      const r = await syncInvoicePrices()
      const agreed = await syncAgreedPrices()
      revalidateTag("product-catalog"); revalidateTag("price-suggestions")
      return NextResponse.json({ ok: true, ...r, agreed })
    } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 }) }
  }
  const form = await req.formData().catch(() => null)
  const file = form?.get("file")
  if (!file || typeof file === "string") return NextResponse.json({ error: "Pick the invoice file (.xlsx or .csv)" }, { status: 400 })
  try {
    const parsed = await parseInvoice(Buffer.from(await file.arrayBuffer()), file.name || "invoice.xlsx")
    // Orders already saved from an earlier invoice are skipped: the first invoice's amount stays
    const { fresh: orders, duplicates } = await splitNewOrders(parsed.orders)
    const problems = parsed.problems
    if (req.nextUrl.searchParams.get("preview")) return NextResponse.json({ preview: true, orders, problems, duplicates, credits: parsed.credits })
    await saveInvoiceOrders(orders)
    // Discounts / credit rows on this invoice: the credit check (case-sources.ts) compares them with what we asked back
    await saveInvoiceCredits(file.name || "invoice.xlsx", parsed.credits)
    // Billed above USAdrop's agreed price → #usadrop-supplier-payments now (each finding once)
    // Billed item prices → USAdrop prices for products without a USAdrop quote (highest billed per product)
    const prices = await syncInvoicePrices().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    await syncAgreedPrices().catch(() => null) // a billed price may have replaced an agreed one: agreed only fills gaps
    const agreed = await casesNow("credits", req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }).catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    // Every page that works from COGS picks the billed amounts up right away
    revalidateTag("product-catalog")
    revalidateTag("price-suggestions")
    return NextResponse.json({ ok: true, saved: orders.length, orders, problems, duplicates, agreed, prices, credits: parsed.credits })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}
