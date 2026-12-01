// Size charts the way the other Google stores have them: one `size_chart` metaobject per product
// (handle = product handle, `products` = that product), read by the theme's "Size chart" block
// (blocks/kr-size-chart.liquid). Measurements are copied from the product's source page (its
// description text or its size-chart photo) by Claude; nothing is estimated or invented, and a
// product whose source has no readable chart gets no chart.
//   GET  ?store=Helen%20Downey&offset=0&limit=3    → preview: the charts it would create, nothing written
//   POST { store, confirm: true, offset, limit }    → creates the definition if missing, then the charts
// Products that already have a chart are skipped. Batches keep each call under the 60 s limit.
import { NextRequest, NextResponse } from "next/server"
import Anthropic from "@anthropic-ai/sdk"
import { SHOPIFY_STORES } from "@/lib/constants"
import { fetchSourceJson, gql, importedProducts } from "@/lib/variant-images"

export const maxDuration = 60
export const dynamic = "force-dynamic"

const MODEL = "claude-sonnet-5-5"
const chartType = (_store: string) => "size_chart"
// Helen Downey: Shopify refuses this app any size-chart metaobject type ("reserved for use by another
// application"), so the chart goes in a product metafield custom.hd_size_chart (JSON, same shape the theme's
// renderer uses: {unit, columns, rows:[{size, values}]}); the HD theme's size chart block reads it.
const useMetafield = (store: string) => store === "Helen Downey"
// "Size", "US Size", "Shoe size", "EU-maat"… (a colour option never contains these words)
const SIZE = /(size|maat|taille|größe|grösse|grootte|talla|taglia)/i
const NUM = /^\d+(\.\d+)?(\s*[-–]\s*\d+(\.\d+)?)?$/

type Chart = { unit: "cm"; columns: string[]; rows: string[][] }
type Item = { productId: string; source?: string; handle?: string; title?: string; sizes?: string[]; chart?: Chart; status: string; error?: string }

const PROMPT = `You copy a garment's size chart from a product page so it can be shown as a table.
You get the product's description (HTML) and its photos. Size charts are usually a table in the description or one of the last photos.

Return JSON only, no prose:
{"found": true, "unit": "cm", "columns": ["Bust", "Length"], "rows": [["S", "88", "64"], ["M", "92", "65"]]}
or {"found": false}

Rules:
- Copy only numbers you can actually read in the description or a photo. Never estimate, average or invent a measurement. If no chart is readable, return {"found": false}.
- Output centimetres. If the chart is in inches, convert (× 2.54, one decimal). If it shows both, use the cm values.
- Keep ranges as written, e.g. "88-92".
- Columns: short English measurement names (Bust, Chest, Waist, Hips, Length, Shoulder, Sleeve, Inseam, Thigh, Foot length). Leave out the size column itself, weight/height recommendations and age.
- The first cell of each row is the size label. Use the labels from "Our sizes" exactly. Map the source's sizes to ours only when they clearly match (same letters, or the same order of the same sizes). Leave out sizes we do not sell. Do not add a row for a size the source chart does not have.
- Every row has exactly one value per column.`

function validate(raw: unknown, ours: string[]): Chart | null {
  const r = raw as { found?: boolean; columns?: unknown; rows?: unknown }
  if (!r?.found || !Array.isArray(r.columns) || !Array.isArray(r.rows)) return null
  const columns = r.columns.map((c) => String(c).trim()).filter(Boolean).slice(0, 8)
  if (!columns.length) return null
  const lookup = new Map(ours.map((s) => [s.trim().toLowerCase(), s]))
  const rows: string[][] = []
  for (const row of r.rows as unknown[]) {
    if (!Array.isArray(row) || row.length !== columns.length + 1) continue
    const size = lookup.get(String(row[0]).trim().toLowerCase())
    const cells = row.slice(1).map((c) => String(c).trim().replace(/\s*[–]\s*/, "-"))
    if (!size || rows.some((x) => x[0] === size) || !cells.every((c) => NUM.test(c))) continue
    rows.push([size, ...cells])
  }
  // Order rows like our size option
  rows.sort((a, b) => ours.indexOf(a[0]) - ours.indexOf(b[0]))
  return rows.length >= 2 ? { unit: "cm", columns, rows } : null
}

async function extract(client: Anthropic, src: Awaited<ReturnType<typeof fetchSourceJson>>, ours: string[]) {
  const imgs = (src.images || []).map((i) => i.src).filter(Boolean) as string[]
  // Charts are usually among the last photos: send the first 2 and the last 6
  const pick = imgs.length <= 8 ? imgs : [...imgs.slice(0, 2), ...imgs.slice(-6)]
  const text = [
    `Our sizes: ${ours.join(", ")}`,
    `Source title: ${src.title || ""}`,
    `Source description (HTML):`,
    String(src.body_html || "").slice(0, 12000),
  ].join("\n")
  const params = {
    model: MODEL,
    max_tokens: 1500,
    system: PROMPT,
    output_config: { effort: "low" },
    messages: [{ role: "user", content: [...pick.map((url) => ({ type: "image", source: { type: "url", url } })), { type: "text", text }] }],
  } as unknown as Anthropic.MessageCreateParamsNonStreaming
  const res = await client.messages.create(params)
  if ((res.stop_reason as string) === "refusal") return null
  const out = res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("")
  const json = out.match(/\{[\s\S]*\}/)?.[0]
  if (!json) return null
  try {
    return validate(JSON.parse(json), ours)
  } catch {
    return null
  }
}

async function ensureDefinition(store: string) {
  const type = chartType(store)
  const d = await gql(store, `query($t: String!) { metaobjectDefinitionByType(type: $t) { id } }`, { t: type })
  if (d.metaobjectDefinitionByType?.id) return "exists"
  const r = await gql(store, `mutation($d: MetaobjectDefinitionCreateInput!) {
      metaobjectDefinitionCreate(definition: $d) { metaobjectDefinition { id } userErrors { field message } }
    }`, {
    d: {
      type,
      name: "Size chart",
      displayNameKey: "title",
      access: { storefront: "PUBLIC_READ" },
      fieldDefinitions: [
        { key: "title", name: "Title", type: "single_line_text_field" },
        { key: "unit", name: "Unit", type: "single_line_text_field" },
        { key: "columns", name: "Columns", type: "list.single_line_text_field" },
        { key: "rows", name: "Rows (size|value|value per line)", type: "multi_line_text_field" },
        { key: "advice", name: "Advice", type: "rich_text_field" },
        { key: "products", name: "Products", type: "list.product_reference" },
      ],
    },
  })
  const errs = r.metaobjectDefinitionCreate.userErrors
  if (errs?.length) throw new Error(`Size chart definition: ${errs.map((e: { message: string }) => e.message).join("; ")}`)
  return "created"
}

async function writeChart(store: string, gid: string, handle: string, title: string, chart: Chart) {
  if (useMetafield(store)) {
    const value = JSON.stringify({ unit: chart.unit, columns: chart.columns, rows: chart.rows.map((r) => ({ size: r[0], values: r.slice(1) })) })
    const m = await gql(store, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { id } userErrors { field message } } }`, {
      m: [{ ownerId: gid, namespace: "custom", key: "hd_size_chart", type: "json", value }],
    })
    const e = m.metafieldsSet.userErrors
    if (e?.length) throw new Error(e.map((x: { message: string }) => x.message).join("; "))
    return
  }
  const r = await gql(store, `mutation($h: MetaobjectHandleInput!, $m: MetaobjectUpsertInput!) {
      metaobjectUpsert(handle: $h, metaobject: $m) { metaobject { id } userErrors { field message } }
    }`, {
    h: { type: chartType(store), handle },
    m: {
      fields: [
        { key: "title", value: title },
        { key: "unit", value: chart.unit },
        { key: "columns", value: JSON.stringify(chart.columns) },
        { key: "rows", value: chart.rows.map((row) => row.join("|")).join("\n") },
        { key: "products", value: JSON.stringify([gid]) },
      ],
    },
  })
  const errs = r.metaobjectUpsert.userErrors
  if (errs?.length) throw new Error(errs.map((e: { message: string }) => e.message).join("; "))
}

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

  const src = await fetchSourceJson(p.url)
  const chart = await extract(client, src, sizeOpt.values)
  const base = { productId: gid, source: p.url, handle: prod.handle, title: prod.title, sizes: sizeOpt.values }
  if (!chart) return { ...base, status: "no readable chart in source" }
  if (!write) return { ...base, chart, status: "would create" }

  await writeChart(store, gid, prod.handle, prod.title, chart)
  return { ...base, chart, status: "created" }
}

async function run(store: string, offset: number, limit: number, write: boolean) {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set")
  const definition = write && !useMetafield(store) ? await ensureDefinition(store) : undefined
  const all = await importedProducts(store)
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
    return NextResponse.json(await run(p.store, p.offset, p.limit, false))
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
