// USAdrop agreed prices. GET: the list + what's quoted/billed above it right now (nothing is posted).
// POST (owner): { rows: [{ link, price_usd, title? }] } or { text } (pasted sheet: Product link | Ship to | Product |
// ShipGoods | USAdrop); rows without a USAdrop price are skipped. ?post=1 also runs the Slack post now.
import { NextRequest, NextResponse } from "next/server"
import { revalidateTag } from "next/cache"
import { kickPnl } from "@/lib/pnl-refresh"
import { getRole } from "@/lib/auth-role"
import { syncAgreedPrices } from "@/lib/usadrop-invoice-prices"
import { casesNow } from "@/lib/case-run"
import { loadAgreed, saveAgreed, findAboveAgreed, storeFromLink, handleFromLink, type AgreedPrice } from "@/lib/usadrop-agreed"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const money = (v: string | number | undefined) => Number(String(v ?? "").replace(/[^\d.,]/g, "").replace(",", ".")) || 0

export async function GET() {
  try {
    const [prices, above] = await Promise.all([loadAgreed(), findAboveAgreed()])
    return NextResponse.json({ prices, above })
  } catch (e) {
    return NextResponse.json({ prices: [], above: [], error: e instanceof Error ? e.message : String(e) })
  }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const body = await req.json().catch(() => ({}))
  const rows: AgreedPrice[] = []
  const add = (link: string, price: number, title?: string) => {
    const store = storeFromLink(link), handle = handleFromLink(link)
    if (store && handle && price > 0) rows.push({ store, handle, title: (title || handle.replace(/-/g, " ")).trim(), price_usd: price })
  }
  if (typeof body.text === "string") {
    for (const line of body.text.split(/\r?\n/)) {
      const c = line.split("\t")
      if (!/^https?:\/\//i.test(c[0] || "")) continue
      add(c[0], money(c[4]), c[2]) // Product link | Ship to | Product | ShipGoods | USAdrop
    }
  }
  for (const r of (Array.isArray(body.rows) ? body.rows : []) as { link?: string; price_usd?: number | string; title?: string }[]) add(String(r.link || ""), money(r.price_usd), r.title)
  try {
    const saved = await saveAgreed(rows)
    // Agreed prices count as USAdrop prices for products without a quote or billed price (owner, 12 Dec 2026)
    const prices = await syncAgreedPrices().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    revalidateTag("product-catalog"); revalidateTag("price-suggestions"); await kickPnl(req)
    const slack = req.nextUrl.searchParams.get("post") ? await casesNow("credits", req.nextUrl.origin, { cookie: req.headers.get("cookie") || "" }) : null
    return NextResponse.json({ ok: true, saved, slack, prices })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
