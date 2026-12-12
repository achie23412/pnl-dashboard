// USAdrop invoices. GET: the billed orders saved so far (latest first). POST (owner, multipart "file"): read
// USAdrop's invoice export (.xlsx or .csv) and save each order's billed amount (USD) as its COGS.
// ?preview=1 only reads the file and returns what would be saved. See lib/usadrop-invoices.ts.
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { parseInvoice, saveInvoiceOrders } from "@/lib/usadrop-invoices"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET() {
  const { data, error } = await getServiceClient().from("usadrop_invoice_orders")
    .select("store,order_name,order_date,paid_date,billed_usd,billed_eur,currency,vat,products,file,uploaded_at")
    .order("uploaded_at", { ascending: false }).order("order_date", { ascending: false }).limit(300)
  if (error) return NextResponse.json({ orders: [], error: /relation|does not exist|schema cache/i.test(error.message) ? "Run supabase/usadrop-invoices.sql in Supabase first" : error.message })
  return NextResponse.json({ orders: data || [] })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const form = await req.formData().catch(() => null)
  const file = form?.get("file")
  if (!file || typeof file === "string") return NextResponse.json({ error: "Pick the invoice file (.xlsx or .csv)" }, { status: 400 })
  try {
    const { orders, problems } = await parseInvoice(Buffer.from(await file.arrayBuffer()), file.name || "invoice.xlsx")
    if (req.nextUrl.searchParams.get("preview")) return NextResponse.json({ preview: true, orders, problems })
    await saveInvoiceOrders(orders)
    // Every page that works from COGS picks the billed amounts up right away
    revalidateTag("product-catalog")
    revalidateTag("price-suggestions")
    return NextResponse.json({ ok: true, saved: orders.length, orders, problems })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}
