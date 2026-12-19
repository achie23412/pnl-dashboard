// Size charts the way the other Google stores have them: one `size_chart` metaobject per product
// (handle = product handle, `products` = that product), read by the theme's "Size chart" block
// (blocks/kr-size-chart.liquid). Measurements are copied from the product's source page (its
// description text or its size-chart photo) by Claude; nothing is estimated or invented, and a
// product whose source has no readable chart gets no chart.
//   GET  ?store=Helen%20Downey&offset=0&limit=3    → preview: the charts it would create, nothing written
//        &ids=123,456                              → only these products (e.g. drafts the Product Importer gave no chart)
//   GET  ?store=…&gaps=1                             → every live and draft product with its chart, or none (chart-gaps.ts)
//   POST { store, read: [{ id, urls: [...] }] }     → the chart each product would get from these competitor pages of the
//        exact same product (the first page with a readable chart wins; also: true on an item = then the same photo at
//        other stores); nothing written
//   POST { store, saved: [["words","of","a","title"]] } → saved competitor products with those words; nothing written
//   POST { store, confirm: true, offset, limit }    → creates the definition if missing, then the charts
// Products that already have a chart are skipped. Batches keep each call under the 60 s limit.
import { NextRequest, NextResponse } from "next/server"
import Anthropic from "@anthropic-ai/sdk"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getRole } from "@/lib/auth-role"
import { fetchSourceJson, gql, importedProducts } from "@/lib/variant-images"
import { chartStates, savedProducts } from "@/lib/chart-gaps"
import { type Chart, type Item, SIZE, chartType, useMetafield, validate, readChart, samePhotoLinks, ensureDefinition, writeChart } from "@/lib/size-chart"

export const maxDuration = 300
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

  const chart = await readChart(client, p.url, sizeOpt.values, store, prod.title)
  const base = { productId: gid, source: p.url, handle: prod.handle, title: prod.title, sizes: sizeOpt.values }
  if (!chart) return { ...base, status: "no readable chart in source" }
  if (!write) return { ...base, chart, status: "would create" }

  await writeChart(store, gid, prod.handle, prod.title, chart)
  return { ...base, chart, status: "created" }
}

// Preview only: each product's chart from the given competitor pages, tried one after the other
// also: true = then the same item (same photo) at other stores in our scans
async function readFrom(store: string, list: { id: string; urls: string[]; also?: boolean }[]) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set")
  const client = new Anthropic()
  return Promise.all(list.slice(0, 8).map(async (x) => {
    const id = String(x.id)
    const tried: string[] = []
    try {
      const d = await gql(store, `query($id: ID!) { product(id: $id) { title options { name values } } }`, { id: `gid://shopify/Product/${id}` })
      const sizes = (d.product?.options as { name: string; values: string[] }[] | undefined)?.find((o) => SIZE.test(o.name.trim()))?.values
      if (!sizes) return { id, chart: null, tried, error: d.product ? "no size option" : "product not found" }
      const given = (Array.isArray(x.urls) ? x.urls : []).slice(0, 5).map(String)
      const more = x.also ? (await Promise.all(given.slice(0, 2).map((u) => samePhotoLinks(u, store)))).flat() : []
      for (const url of Array.from(new Set([...given, ...more])).slice(0, 7)) {
        try {
          const chart = await readChart(client, String(url), sizes, store, d.product.title)
          tried.push(`${new URL(url).hostname}: ${chart ? "chart" : "no chart"}`)
          if (chart) return { id, title: d.product.title, sizes, chart, url, tried }
        } catch (e) { tried.push(`${String(url).slice(0, 60)}: ${e instanceof Error ? e.message.slice(0, 80) : String(e)}`) }
      }
      return { id, title: d.product.title, sizes, chart: null, tried }
    } catch (e) {
      return { id, chart: null, tried, error: e instanceof Error ? e.message : String(e) }
    }
  }))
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
    if (q.get("gaps")) {
      if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
      return NextResponse.json({ store: p.store, ...(await chartStates(p.store)) })
    }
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
    if (Array.isArray(body.read)) {
      if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
      return NextResponse.json({ results: await readFrom(params(body.store, 0, 1).store, body.read) })
    }
    // Read-only: saved competitor products by title words, to compare photos with
    if (Array.isArray(body.saved)) {
      if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
      return NextResponse.json({ results: await Promise.all((body.saved as string[][]).slice(0, 10).map((w) => savedProducts(w).catch(() => []))) })
    }
    if (body.confirm !== true) return NextResponse.json({ error: "Send confirm: true to write. GET is the preview." }, { status: 400 })
    const p = params(body.store, body.offset, body.limit)
    if (Array.isArray(body.charts)) return NextResponse.json(await saveCharts(p.store, body.charts))
    return NextResponse.json(await run(p.store, p.offset, p.limit, true))
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}
