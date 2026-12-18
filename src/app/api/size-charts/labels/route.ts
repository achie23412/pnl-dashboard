// Owner only. One size format (owner, 15 Dec 2026): size chart rows show the market's number next to the letter
// ("S (UK 8/10)" in the UK / IE stores, "S (US 4-6)" in the US store; size-format.ts). Charts are not in the Google
// feed, so this is no feed change. Measurements are never touched.
//   GET  ?store=Carter%20%26%20Collins&after=<cursor>  → 40 products: the chart labels that would change (nothing written)
//   GET  ?scan=1                                      → all stores at once, in bulk
//   POST { store, confirm: true, ids: ["123", …] }      → rewrites those products' chart labels, then reads them back
//   GET  ?notes=1                                     → chart notes that name one unit (wrong in the other view), all stores
//   POST { notes: true, store, confirm: true, ids: [metaobject gid, …] } → makes those notes unit-free, reads them back
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { gql } from "@/lib/variant-images"
import { relabelChart, chartsToRelabel } from "@/lib/size-chart"
import { ISSUE_STORES } from "@/lib/supplier-issues"
import { chartNotesToFix, fixChartNotes } from "@/lib/chart-notes"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  // ?notes=1 → chart notes that name one unit ("Foot length in centimetres" while the IN view shows inches)
  if (req.nextUrl.searchParams.get("notes")) {
    const stores = await Promise.all(ISSUE_STORES.map(async (st) => {
      try { return { store: st, notes: await chartNotesToFix(st) } } catch (e) { return { store: st, notes: [], error: e instanceof Error ? e.message : String(e) } }
    }))
    return NextResponse.json({ stores })
  }
  // ?scan=1 → every store's products whose chart labels still need the new format, in bulk (Product Actions list)
  if (req.nextUrl.searchParams.get("scan")) {
    const stores = await Promise.all(ISSUE_STORES.map(async (st) => {
      try { return { store: st, products: await chartsToRelabel(st) } } catch (e) { return { store: st, products: [], error: e instanceof Error ? e.message : String(e) } }
    }))
    return NextResponse.json({ stores })
  }
  const store = req.nextUrl.searchParams.get("store") || ""
  const after = req.nextUrl.searchParams.get("after")
  try {
    const d = await gql(store, `query($a: String) { products(first: 40, after: $a) { nodes { id title status } pageInfo { hasNextPage endCursor } } }`, { a: after })
    const out = []
    for (const p of d.products.nodes as { id: string; title: string; status: string }[]) {
      try {
        const c = await relabelChart(store, p.id, true)
        if (c.length) out.push({ id: p.id.split("/").pop(), title: p.title, status: p.status, changes: c })
      } catch (e) {
        out.push({ id: p.id.split("/").pop(), title: p.title, status: p.status, error: e instanceof Error ? e.message : String(e) })
      }
    }
    return NextResponse.json({ store, products: out, next: d.products.pageInfo.hasNextPage ? d.products.pageInfo.endCursor : null })
  } catch (e) {
    return NextResponse.json({ store, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = await req.json().catch(() => ({}))
  if (b.notes) {
    if (!b.confirm || !b.store || !Array.isArray(b.ids)) return NextResponse.json({ error: "store, confirm and ids needed" }, { status: 400 })
    return NextResponse.json({ store: b.store, results: await fixChartNotes(b.store, (b.ids as string[]).slice(0, 100)) })
  }
  if (!b.confirm || !b.store || !Array.isArray(b.ids)) return NextResponse.json({ error: "store, confirm and ids needed" }, { status: 400 })
  const out = []
  for (const id of (b.ids as string[]).slice(0, 30)) {
    const gid = `gid://shopify/Product/${id}`
    try {
      const done = await relabelChart(b.store, gid)
      const left = await relabelChart(b.store, gid, true) // read back: nothing left to change
      out.push({ id, ok: !left.length, changed: done, left })
    } catch (e) {
      out.push({ id, ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return NextResponse.json({ store: b.store, results: out })
}
