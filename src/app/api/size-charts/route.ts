// Size charts the way the other Google stores have them: one `size_chart` metaobject per product
// (handle = product handle, `products` = that product), read by the theme's "Size chart" block
// (blocks/kr-size-chart.liquid). Measurements are copied from the product's source page (its
// description text or its size-chart photo) by Claude; nothing is estimated or invented, and a
// product whose source has no readable chart gets no chart.
//   GET  ?store=Helen%20Downey&offset=0&limit=3    → preview: the charts it would create, nothing written
//        &ids=123,456                              → only these products (e.g. drafts the Product Importer gave no chart)
//   POST { store, confirm: true, offset, limit }    → creates the definition if missing, then the charts
// Products that already have a chart are skipped. Batches keep each call under the 60 s limit.
import { NextRequest, NextResponse } from "next/server"
import Anthropic from "@anthropic-ai/sdk"
import { SHOPIFY_STORES } from "@/lib/constants"
import { fetchSourceJson, gql, importedProducts } from "@/lib/variant-images"
import { type Chart, type Item, SIZE, chartType, useMetafield, validate, readChart, ensureDefinition, writeChart } from "@/lib/size-chart"

export const maxDuration = 60
export const dynamic = "force-dynamic"

// Charts read from the source page in a browser (the size-chart pop-up), as the other stores were done.
// Same checks as the AI route: our size labels only, numbers only, at least 2 rows.
async function saveCharts(store: string, charts: { productId: string; columns: unknown; rows: unknown }[]) {
  if (!useMetafield(store)) await ensureDefinition(store)
  const out: Item[] = []
  for (const c of charts.slice(0, 25)) {
    const gid = String(c.productId).startsWith("gid://") ? String(c.productId) : `gid://shopify/Product/${c.productId}`
    try {
      const d = await gql(store, `query($id: ID!) { product(id: $id) { handle title options { name values } } }`, { id: gid })
      const prod = d.product
      const sizeOpt = prod && (prod.options as { name: string; values: string[] }[]).find((o) => SIZE.test(o.name.trim()))
      if (!prod || !sizeOpt) { out.push({ productId: gid, status: prod ? "no size option" : "product not found" }); continue }
      const chart = validate({ found: true, columns: c.columns, rows: c.rows }, sizeOpt.values)
      if (!chart) { out.push({ productId: gid, handle: prod.handle, status: "chart rejected (sizes or numbers)" }); continue }
      await writeChart(store, gid, prod.handle, prod.title, chart)
      out.push({ productId: gid, handle: prod.handle, title: prod.title, chart, status: "created" })
    } catch (e) {
      out.push({ productId: gid, status: "error", error: e instanceof Error ? e.message : String(e) })
    }
  }
  return { saved: out.filter((r) => r.status === "created").length, results: out }
}

async function one(store: string, p: { id: string; url: string }, client: Anthropic, write: boolean): Promise<Item> {
  const gid = `gid://shopify/Product/${p.id}`
  const d = await gql(store, `query($id: ID!) { product(id: $id) { handle title options { name values } } }`, { id: gid })
  const prod = d.product
  if (!prod) return { productId: gid, status: "product not found" }
  const sizeOpt = (prod.options as { name: string; values: string[] }[]).find((o) => SIZE.test(o.name.trim()))
  if (!sizeOpt) return { productId: gid, handle: prod.handle, title: prod.title, status: "no size option" }
  const has = await gql(store, `query($h: MetaobjectHandleInput!) { metaobjectByHandle(handle: $h) { id } }`, { h: { type: chartType(store), handle: prod.handle } }).catch(() => ({ metaobjectByHandle: null }))
  if (has.metaobjectByHandle?.id) return { productId: gid, handle: prod.handle, title: prod.title, status: "already has a chart" }

  const chart = await readChart(client, p.url, sizeOpt.values)
  const base = { productId: gid, source: p.url, handle: prod.handle, title: prod.title, sizes: sizeOpt.values }
  if (!chart) return { ...base, status: "no readable chart in source" }
  if (!write) return { ...base, chart, status: "would create" }

  await writeChart(store, gid, prod.handle, prod.title, chart)
  return { ...base, chart, status: "created" }
}

async function run(store: string, offset: number, limit: number, write: boolean, ids?: Set<string>) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set")
  const definition = write && !useMetafield(store) ? await ensureDefinition(store) : undefined
  const all = (await importedProducts(store)).filter((p) => !ids || ids.has(String(p.id)))
  const batch = all.slice(offset, offset + limit)
  const client = new Anthropic()
  const results = await Promise.all(batch.map((p) =>
    one(store, p, client, write).catch((e) => ({ productId: `gid://shopify/Product/${p.id}`, status: "error", error: e instanceof Error ? e.message : String(e) }) as Item),
  ))
  const next = offset + batch.length
  const count = (s: string) => results.filter((r) => r.status === s).length
  return {
    write, definition, total_products: all.length, offset, next_offset: next < all.length ? next : null,
    created: count("created"), would_create: count("would create"), no_chart: count("no readable chart in source"),
    skipped: count("already has a chart") + count("no size option") + count("product not found"), errors: count("error"),
    results,
  }
}

function params(store: unknown, offset: unknown, limit: unknown) {
  const s = String(store || "")
  if (!SHOPIFY_STORES[s]) throw new Error(`Unknown store "${s}"`)
  return { store: s, offset: Math.max(0, Number(offset) || 0), limit: Math.min(6, Math.max(1, Number(limit) || 3)) }
}

export async function GET(req: NextRequest) {
  try {
    const q = req.nextUrl.searchParams
    const p = params(q.get("store"), q.get("offset"), q.get("limit"))
    // list=1: every imported product with its source link (no AI, no Shopify calls)
    if (q.get("list") === "1") return NextResponse.json({ products: await importedProducts(p.store) })
    const ids = q.get("ids") ? new Set(String(q.get("ids")).split(",").map((x) => x.trim().split("/").pop() || "").filter(Boolean)) : undefined
    return NextResponse.json(await run(p.store, p.offset, p.limit, false, ids))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}))
    if (body.confirm !== true) return NextResponse.json({ error: "Send confirm: true to write. GET is the preview." }, { status: 400 })
    const p = params(body.store, body.offset, body.limit)
    if (Array.isArray(body.charts)) return NextResponse.json(await saveCharts(p.store, body.charts))
    return NextResponse.json(await run(p.store, p.offset, p.limit, true))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}
