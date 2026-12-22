// Product Performance (our own version of Adgain's Dashboard, owner 22 Dec 2026).
//   GET  ?store=&from=&to=[&fresh=1]                  one store's products
//   GET  ?view=variants&store=&product=&from=&to=     one product's sizes and colours
//   GET  ?view=presets                                saved filter sets
//   POST { action: "save_preset", preset } | { action: "delete_preset", name }
// Drafting and taking sizes offline go through /api/product-actions/apply, with its feed limit and Shopify read-back.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { INSIGHT_STORES } from "@/lib/insights-server"
import { storePerformance, productVariants, loadPresets, savePresets } from "@/lib/performance-server"
import { cleanPreset } from "@/lib/performance"

export const dynamic = "force-dynamic"
export const maxDuration = 120

const DAY = /^\d{4}-\d{2}-\d{2}$/
const fail = (e: unknown) => NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const q = req.nextUrl.searchParams
  try {
    if (q.get("view") === "presets") return NextResponse.json({ presets: await loadPresets() })
    const store = q.get("store") || "", from = q.get("from") || "", to = q.get("to") || ""
    if (!INSIGHT_STORES.includes(store)) return NextResponse.json({ error: `Pick a Google store: ${INSIGHT_STORES.join(", ")}` }, { status: 400 })
    if (!DAY.test(from) || !DAY.test(to) || from > to) return NextResponse.json({ error: "from and to must be days (YYYY-MM-DD), from first" }, { status: 400 })
    if (q.get("view") === "variants") {
      const product = q.get("product") || ""
      if (!/^\d+$/.test(product)) return NextResponse.json({ error: "Give a product id" }, { status: 400 })
      return NextResponse.json({ variants: await productVariants(store, product, from, to) })
    }
    return NextResponse.json(await storePerformance(store, from, to, q.get("fresh") === "1"), { headers: { "Cache-Control": "no-store" } })
  } catch (e) { return fail(e) }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = await req.json().catch(() => ({}))
  try {
    if (b.action === "save_preset") {
      const p = cleanPreset(b.preset)
      if (!p) return NextResponse.json({ error: "Give the preset a name" }, { status: 400 })
      return NextResponse.json({ presets: await savePresets((list) => [...list.filter((x) => x.name.toLowerCase() !== p.name.toLowerCase()), p]) })
    }
    if (b.action === "delete_preset") return NextResponse.json({ presets: await savePresets((list) => list.filter((x) => x.name !== String(b.name || ""))) })
    return NextResponse.json({ error: "Unknown action" }, { status: 400 })
  } catch (e) { return fail(e) }
}
