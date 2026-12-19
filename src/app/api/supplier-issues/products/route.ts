// Products of one store for the USAdrop Issues picker: title, photo and variants, from the store's public
// products feed (what any shopper sees; no prices or numbers sent on). Cached 15 minutes.
import { NextRequest, NextResponse } from "next/server"
import { ISSUE_DOMAINS } from "@/lib/supplier-issues"

export const dynamic = "force-dynamic"
export const maxDuration = 60

type Raw = { id: number; title: string; handle: string; images: { src: string }[]; variants: { title: string }[] }

export async function GET(req: NextRequest) {
  const store = req.nextUrl.searchParams.get("store") || ""
  const domain = ISSUE_DOMAINS[store]
  if (!domain) return NextResponse.json({ error: "Unknown store" }, { status: 400 })
  const out: { id: string; title: string; handle: string; image: string | null; variants: string[] }[] = []
  for (let page = 1; page <= 20; page++) {
    const res = await fetch(`https://${domain}/products.json?limit=250&page=${page}`, { headers: { "User-Agent": "Mozilla/5.0 (compatible; pnl-dashboard)" }, cache: "no-store" }) // a page over 2 MB froze in the saved copy: see store-products.ts
    if (!res.ok) return NextResponse.json({ error: `${store}: feed returned ${res.status}` }, { status: 502 })
    const batch: Raw[] = (await res.json()).products || []
    for (const p of batch) out.push({ id: String(p.id), title: p.title, handle: p.handle, image: p.images?.[0]?.src || null, variants: (p.variants || []).map((v) => v.title).filter((t) => t && t !== "Default Title") })
    if (batch.length < 250) break
  }
  out.sort((a, b) => a.title.localeCompare(b.title))
  return NextResponse.json({ store, products: out })
}
