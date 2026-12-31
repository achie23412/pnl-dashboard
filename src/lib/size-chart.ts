// Size charts the way the Google stores have them: one `size_chart` metaobject per product (handle = product
// handle), read by the theme's "Size chart" block; Helen Downey uses the product metafield custom.hd_size_chart.
// Measurements are copied exactly from the competitor's product page by Claude, in cm, mapped onto our own size labels;
// nothing is estimated. Sources (chart-sources.ts, 18 Dec 2026): the chart of a size-chart app (Kiwi Sizing,
// ScaleChart), tables and chart pictures in the product page, the description and the photos. Used by
// /api/size-charts and the Product Importer.
import Anthropic from "@anthropic-ai/sdk"
import { askSonnet, ClaudeBusy } from "@/lib/claude-limit"
import { fetchSourceJson, gql } from "@/lib/variant-images"
import { auLabel, chartLabel, chartMarket, letterSize, ownMarketLabels } from "@/lib/size-format"
import { numberSizes, sameSize, renamedRow } from "@/lib/shoe-size"
import { sourceCurrency } from "@/lib/product-quotes"
import { neutralNote, dropRepeatedColumns } from "@/lib/chart-clean"
import { materialsIn } from "@/lib/title-materials"
import { pageTables, chartImages, kiwiParams, kiwiTables, scaleChartParams, scaleChartTables, tablesText, sizeSystemClear, type SourceTable } from "@/lib/chart-sources"

export const SIZE_CHART_MODEL = "claude-sonnet-5-5"
export const chartType = (_store: string) => "size_chart"
// Helen Downey: Shopify refuses this app any size-chart metaobject type ("reserved for use by another
// application"), so the chart goes in a product metafield custom.hd_size_chart (JSON, same shape the theme's
// renderer uses: {unit, columns, rows:[{size, values}]}); the HD theme's size chart block reads it.
export const useMetafield = (store: string) => store === "Helen Downey"
// "Size", "US Size", "Shoe size", "EU-maat"… (a colour option never contains these words)
export const SIZE = /(size|maat|taille|größe|grösse|grootte|talla|taglia)/i
const NUM = /^\d+(\.\d+)?(\s*[-–]\s*\d+(\.\d+)?)?$/

export type Chart = { unit: "cm"; columns: string[]; rows: string[][]; source?: string }
export type Item = { productId: string; source?: string; handle?: string; title?: string; sizes?: string[]; chart?: Chart; status: string; error?: string }

const PROMPT = `You copy a competitor's size chart for one garment, exactly as the competitor shows it, so we can show the same chart on our listing.
You get: the charts found on the competitor's product page (the chart of a size-chart app such as Kiwi Sizing or ScaleChart, and tables in the page), the product's description (HTML) and photos (pictures of a size chart may be among them, often the last ones).

Return JSON only, no prose:
{"found": true, "source": "Chart 1", "unit": "cm", "columns": ["Bust", "Length"], "rows": [["S", "88", "64"], ["M", "92", "65"]]}
or {"found": false}
"source": which one you copied: "Chart N", "description" or "photo".

Which chart:
- A size-chart app's chart is this product's own chart: use it first.
- Then a chart in the description or a photo of this product.
- A table on the page can be the store's general chart for other products (e.g. a women's chart or a shoe chart on a men's jacket). Use it only when it is for this kind of garment and this gender; otherwise return {"found": false}.

How to copy:
- Copy only numbers you can actually read. Never estimate, average or invent a measurement. If no chart for this product is readable, return {"found": false}.
- Keep every measurement column the chart has (e.g. Bust, Chest, Waist, Hips, Length, Shoulder, Sleeve, Hem width, Inseam, Thigh, Foot length), in the chart's order, with the chart's own values. Keep ranges as written, e.g. "88-92".
- Output centimetres. If the chart is in inches, convert (× 2.54, one decimal). If it shows both, use the cm values.
- Columns: short English names without the unit. Leave out the size column itself, size-number columns (US / UK / EU / AU size), weight, height and age. One exception: our sizes are letters (S, M, L) and the chart gives each of them a size number for "Our market": then add that column first, named exactly "UK" or "US", with the chart's own numbers.
- The first cell of each row is the size label. Use the labels from "Our sizes" exactly. Map the chart's sizes to ours only when they clearly match (same letters, e.g. "S US 4-6" is S, or the same order of the same sizes). Leave out sizes we do not sell. Do not add a row for a size the chart does not have.
- Our sizes are plain numbers (e.g. shoes "6", "6.5") and the chart has several size systems (UK, US, EU): use the one system column that has every one of our sizes. If no single column has them all, return {"found": false}.
- Every row has exactly one value per column.`

export function validate(raw: unknown, ours: string[]): Chart | null {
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

// Everything on the competitor's product page that can hold its size chart, besides the description and photos:
// the page's own HTML (tables, chart pictures), Kiwi Sizing and ScaleChart (public APIs the apps' scripts call).
// Never throws: a source that doesn't answer is left out, and a page that didn't open is reported in `failed`
// (19 Dec 2026: a store that limits requests (429) used to count as "no chart").
export async function chartSources(url: string): Promise<{ tables: SourceTable[]; images: string[]; failed?: string }> {
  const get = async (u: string, ms: number) => {
    const r = await fetch(u, { headers: { "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", Accept: "text/html,application/json", "Accept-Language": "en-US,en;q=0.9" }, cache: "no-store", signal: AbortSignal.timeout(ms) })
    if (!r.ok) throw new Error(String(r.status))
    return r.text()
  }
  try {
    const u = new URL(url)
    const parts = u.pathname.split("/")
    const handle = parts[parts.indexOf("products") + 1]?.replace(/\.(json|js)$/, "")
    if (!handle || parts.indexOf("products") < 0) return { tables: [], images: [] }
    const page = `${u.origin}/products/${handle}`
    const html = (await get(page, 15000).catch(async (e) => {
      if (!/^4(29|30)$/.test(e instanceof Error ? e.message : "")) throw e
      await new Promise((r) => setTimeout(r, 8000)) // the store limits requests: wait, then ask once more
      return get(page, 15000)
    })).slice(0, 4_000_000)
    const kp = kiwiParams(html)
    const sp = scaleChartParams(html)
    const json = (t: string) => { try { return JSON.parse(t) } catch { return null } }
    const [kiwi, scale] = await Promise.all([
      kp ? get(`https://app.kiwisizing.com/api/getSizingChart?${new URLSearchParams(kp)}`, 10000).then((t) => kiwiTables(json(t))).catch(() => [] as SourceTable[]) : Promise.resolve([] as SourceTable[]),
      sp ? get(`https://tryscalechart.com/api/chart?${new URLSearchParams({ shop: sp.shop, lang: "en", unit: "auto", productId: sp.productId })}`, 10000)
        .catch(() => get(`${u.origin}/apps/scalechart/chart?${new URLSearchParams({ shop: sp.shop, lang: "en", unit: "auto", productId: sp.productId })}`, 10000))
        .then((t) => scaleChartTables(json(t))).catch(() => [] as SourceTable[]) : Promise.resolve([] as SourceTable[]),
    ])
    return { tables: [...kiwi, ...scale, ...pageTables(html)].slice(0, 8), images: chartImages(html, u.origin) }
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e)
    return { tables: [], images: [], failed: /^\d{3}$/.test(m) ? `error ${m}` : m.slice(0, 80) }
  }
}

// The competitor's chart for this product, from every source above (one Claude call). null = the page opened and shows
// no chart. Throws when the page didn't open and the photos and description show no chart either: that is not "no chart".
// Numbered sizes (shoes): the chart is read with the source's own sizes and each row then gets our label of that same
// size, so a US 7 row lands on our UK 5 and never on UK 7 (owner, 19 Dec 2026).
export async function readChart(client: Anthropic, url: string, ours: string[], store: string, title = ""): Promise<Chart | null> {
  const [src, more] = await Promise.all([fetchSourceJson(url), chartSources(url)])
  const opts = (src.options || []).map((o) => ({ name: o.name, values: o.values || [] }))
  const about = [src.product_type, ...([] as string[]).concat(src.tags || [])].join(" ")
  const n = ours.every((s) => /\d/.test(s) && !letterSize(s)) ? numberSizes(store, [title, src.title || ""], opts, { currency: await sourceCurrency(url), tables: more.tables, about }) : null
  const ownRun = !!n && "from" in n && ours.every((o) => n.from.includes(o)) && !ours.some((o) => n.to.includes(o)) // our product still has the source's own labels
  if (n && "unsure" in n && !ours.every((o) => opts.some((x) => x.values.includes(o)))) throw new Error(`size chart not copied, sizes ${n.unsure}`)
  const plan = n && "from" in n && !ownRun ? n : null
  let chart = await extract(client, src, plan ? plan.from : ours, more, chartMarket(store))
  if (chart && plan) {
    const rows = chart.rows.flatMap((r) => { const l = sameSize(store, plan.map[r[0]] || r[0], ours); return l ? [[l, ...r.slice(1)]] : [] })
    chart = rows.length >= 2 ? { ...chart, rows } : null
  }
  if (!chart && more.failed) throw new Error(`the competitor's page did not open (${more.failed})`)
  return chart
}

// The same item at other competitor stores (same product photo in our scans, never on a title alone)
export async function samePhotoLinks(url: string, store: string): Promise<string[]> {
  const { sameProductElsewhere } = await import("@/lib/listing-workflow")
  return (await sameProductElsewhere(url, store).catch(() => [])).filter((x) => x.photo).map((x) => x.url)
}

export async function extract(client: Anthropic, src: Awaited<ReturnType<typeof fetchSourceJson>>, ours: string[], more: { tables: SourceTable[]; images: string[] } = { tables: [], images: [] }, market: "UK" | "US" | null = null) {
  const imgs = (src.images || []).map((i) => i.src).filter(Boolean) as string[]
  // Charts are usually among the last photos: send the first 2 and the last 6, after any chart picture from the page
  const photos = imgs.length <= 8 ? imgs : [...imgs.slice(0, 2), ...imgs.slice(-6)]
  const pick = [...more.images, ...photos.filter((p) => !more.images.includes(p))].slice(0, 10)
  const text = [
    `Our sizes: ${ours.join(", ")}`,
    market ? `Our market: ${market}` : "",
    `Source title: ${src.title || ""}`,
    more.tables.length ? `Charts found on the competitor's product page:\n${tablesText(more.tables)}` : "Charts found on the competitor's product page: none",
    more.images.length ? `The first ${more.images.length} picture(s) are from the page's size chart / size guide.` : "",
    `Source description (HTML):`,
    String(src.body_html || "").slice(0, 12000),
  ].filter(Boolean).join("\n")
  const params = {
    model: SIZE_CHART_MODEL,
    max_tokens: 1500,
    system: PROMPT,
    output_config: { effort: "low" },
    messages: [{ role: "user", content: [...pick.map((url) => ({ type: "image", source: { type: "url", url } })), { type: "text", text }] }],
  } as unknown as Anthropic.MessageCreateParamsNonStreaming
  const res = await askSonnet(client, params)
  if ((res.stop_reason as string) === "refusal") return null
  const out = res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("")
  const json = out.match(/\{[\s\S]*\}/)?.[0]
  if (!json) return null
  try {
    const raw = JSON.parse(json)
    const chart = validate(raw, ours)
    if (!chart) return null
    // Where it came from, for the listing's note
    const n = Number(String(raw.source || "").match(/Chart (\d+)/i)?.[1])
    const t = n ? more.tables[n - 1] : undefined
    if (!sizeSystemClear(t, ours)) return null
    chart.source = t ? t.from.replace(/ \(.*\)$/, "") : /photo/i.test(String(raw.source)) ? "a photo" : /description/i.test(String(raw.source)) ? "the description" : undefined
    return chart
  } catch {
    return null
  }
}

export async function ensureDefinition(store: string) {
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

// advice = the note under the table (rich text). Only fields the store's size_chart definition has are written
// (Susan & Allen's has no "title"; owner, 14 Dec 2026).
export async function writeChart(store: string, gid: string, handle: string, title: string, chart: Chart, advice?: string) {
  // Row labels in the store's chart format, e.g. "S (UK 8/10)" (size-format.ts); the variant keeps the plain "S"
  chart = { ...chart, rows: chart.rows.map((r) => [chartLabel(store, r[0]), ...r.slice(1)]) }
  // The chart's own UK / US size wins: "M (UK 12/14)", shoes "5 (UK 3)"; that column then repeats the label and goes
  chart = { ...chart, rows: ownMarketLabels(store, chart.columns, chart.rows) }
  // No column that repeats the size label, no note that names one unit (chart-clean.ts, 18 Dec 2026)
  const dedup = dropRepeatedColumns(chart.columns, chart.rows)
  chart = { ...chart, columns: dedup.columns, rows: dedup.rows }
  // Rows are stored as "size|value|value": a size name with its own "|" ("XS | 32 - 34") would move every number one
  // column over (19 Dec 2026)
  chart = { ...chart, rows: chart.rows.map((r) => r.map((c) => c.replace(/\s*\|\s*/g, " / "))) }
  if (advice) advice = neutralNote(advice)
  if (useMetafield(store)) {
    chart = { ...chart, rows: chart.rows.map((r) => [auLabel(title, r[0]), ...r.slice(1)]) }
    const value = JSON.stringify({ unit: chart.unit, columns: chart.columns, rows: chart.rows.map((r) => ({ size: r[0], values: r.slice(1) })) })
    const m = await gql(store, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { id } userErrors { field message } } }`, {
      m: [{ ownerId: gid, namespace: "custom", key: "hd_size_chart", type: "json", value }],
    })
    const e = m.metafieldsSet.userErrors
    if (e?.length) throw new Error(e.map((x: { message: string }) => x.message).join("; "))
    return
  }
  const def = await gql(store, `query($t: String!) { metaobjectDefinitionByType(type: $t) { fieldDefinitions { key name required } } }`, { t: chartType(store) })
  const fieldDefs = (def.metaobjectDefinitionByType?.fieldDefinitions || []) as { key: string; name: string; required: boolean }[]
  const keys = new Set<string>(fieldDefs.map((f) => f.key))
  // The definition's name field gets the product title: required on Carter & Collins ("Name can't be blank" on 2
  // imports, 17 Dec 2026), and the chart's name in Shopify admin on the other stores (their definitions have no "title")
  const nameKeys = fieldDefs.filter((f) => f.key !== "title" && (f.key === "name" || (f.required && /^(name|title)$/i.test(f.name.trim())))).map((f) => f.key)
  const fields = [
    { key: "title", value: title },
    { key: "unit", value: chart.unit },
    { key: "columns", value: JSON.stringify(chart.columns) },
    { key: "rows", value: chart.rows.map((row) => row.join("|")).join("\n") },
    { key: "products", value: JSON.stringify([gid]) },
    ...(advice ? [{ key: "advice", value: JSON.stringify({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: advice }] }] }) }] : []),
    ...nameKeys.map((key) => ({ key, value: title })),
  ].filter((f) => !keys.size || keys.has(f.key))
  const r = await gql(store, `mutation($h: MetaobjectHandleInput!, $m: MetaobjectUpsertInput!) {
      metaobjectUpsert(handle: $h, metaobject: $m) { metaobject { id } userErrors { field message } }
    }`, {
    h: { type: chartType(store), handle },
    m: { fields },
  })
  const errs = r.metaobjectUpsert.userErrors
  if (errs?.length) throw new Error(errs.map((e: { message: string }) => e.message).join("; "))
}


// Product Importer: right after a new draft is made, copy the competitor's chart onto it. Never throws.
export async function addSizeChart(store: string, productGid: string, sourceUrl: string): Promise<string> {
  try {
    if (!process.env.ANTHROPIC_API_KEY) return "no size chart: ANTHROPIC_API_KEY missing"
    const d = await gql(store, `query($id: ID!) { product(id: $id) { handle title options { name values } } }`, { id: productGid })
    const prod = d.product
    const sizeOpt = prod && (prod.options as { name: string; values: string[] }[]).find((o) => SIZE.test(o.name.trim()))
    if (!prod) return "no size chart: product not found"
    if (!sizeOpt) return "no size chart: no size option"
    // The source store first; shows it none, then the same item (same photo) at other stores (owner, 19 Dec 2026: "all
    // products need sizecharts all stores")
    const client = new Anthropic()
    const start = Date.now() // the import has 120 s in all: no new store after 50 s
    let why = ""
    let from = ""
    let busy = false // Claude is at its limit: another store would be refused too
    const read = (u: string) => readChart(client, u, sizeOpt.values, store, prod.title).catch((e) => { busy = busy || e instanceof ClaudeBusy; why = why || (e instanceof Error ? e.message : String(e)); return null })
    let chart = await read(sourceUrl)
    if (!chart) for (const u of (await samePhotoLinks(sourceUrl, store)).slice(0, 3)) {
      if (busy || Date.now() - start > 50000) break
      chart = await read(u)
      if (chart) { from = new URL(u).hostname.replace(/^www\./, ""); break }
    }
    if (!chart) return `no size chart: ${why || "the competitor shows no readable chart for this product (checked size-chart apps, page tables, description and photos, and other stores with the same photo)"}`.slice(0, 260)
    if (!useMetafield(store)) await ensureDefinition(store)
    await writeChart(store, productGid, prod.handle, prod.title, chart)
    return `size chart added (${chart.rows.length} sizes: ${chart.columns.join(", ")}, cm${chart.source ? `; copied from ${chart.source}` : ""}${from ? ` at ${from}, same photo` : ""})`
  } catch (e) {
    return `no size chart: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200)
  }
}

// The supplier's chart (issue-size-chart.ts). Where this app may write the size_chart metaobject it goes there, like
// every other chart; where the type belongs to another app ("reserved for use by another application", e.g. Susan &
// Allen) it goes in the product metafield custom.supplier_size_chart (same JSON shape as hd_size_chart), which the
// theme's size chart block shows instead of the metaobject when it is filled. Returns where it went.
export const SUPPLIER_FIELD = { namespace: "custom", key: "supplier_size_chart" }
// The note under a supplier chart: these are the garment's own measurements, not body sizes
// No unit named: the note shows the same in the IN and the CM view (18 Dec 2026)
export const SUPPLIER_ADVICE = "Garment measurements: the item itself, laid flat and measured. Use the IN / CM switch above. Compare with a similar piece you own that fits well. Measurements can differ slightly."
export async function writeSupplierChart(store: string, gid: string, handle: string, title: string, chart: Chart): Promise<"metaobject" | "metafield"> {
  if (useMetafield(store)) { await writeChart(store, gid, handle, title, chart); return "metafield" }
  try {
    await ensureDefinition(store)
    await writeChart(store, gid, handle, title, chart, SUPPLIER_ADVICE)
    return "metaobject"
  } catch (e) {
    if (!/reserved|not authorized|access denied/i.test(e instanceof Error ? e.message : String(e))) throw e
  }
  const labelled = chart.rows.map((r) => [chartLabel(store, r[0]), ...r.slice(1)])
  const dedup = dropRepeatedColumns(chart.columns, labelled)
  const value = JSON.stringify({ unit: chart.unit, columns: dedup.columns, rows: dedup.rows.map((r) => ({ size: r[0], values: r.slice(1) })) })
  const m = await gql(store, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { metafields { id } userErrors { field message } } }`, {
    m: [{ ownerId: gid, ...SUPPLIER_FIELD, type: "json", value }],
  })
  const errs = m.metafieldsSet.userErrors
  if (errs?.length) throw new Error(errs.map((x: { message: string }) => x.message).join("; "))
  return "metafield"
}

// One size format (owner, 15 Dec 2026): rewrites the row labels of a product's existing chart(s) to the store's chart
// format ("8/10 (S)" or "S" → "S (UK 8/10)"), measurements untouched. dry = only report. Returns what changed.
// sizeMap: a size rename on the product itself (AU 3 → AU 5): the rows follow the size they were measured for.
export async function relabelChart(store: string, gid: string, dry = false, sizeMap?: Record<string, string>): Promise<{ where: string; from: string[]; to: string[] }[]> {
  const d = await gql(store, `query($id: ID!) { product(id: $id) { handle
      hd: metafield(namespace: "custom", key: "hd_size_chart") { value }
      sup: metafield(namespace: "${SUPPLIER_FIELD.namespace}", key: "${SUPPLIER_FIELD.key}") { value } } }`, { id: gid })
  const p = d.product
  if (!p) throw new Error("product not found")
  const out: { where: string; from: string[]; to: string[] }[] = []
  const label = (s: string) => (sizeMap && renamedRow(s, sizeMap)) || chartLabel(store, s)
  // JSON metafields (Helen Downey's chart, supplier charts)
  for (const [key, mf] of [["hd_size_chart", p.hd], [SUPPLIER_FIELD.key, p.sup]] as [string, { value: string } | null][]) {
    if (!mf?.value) continue
    const j = JSON.parse(mf.value) as { rows?: { size: string }[] }
    const from = (j.rows || []).map((r) => r.size)
    const to = from.map(label)
    if (to.every((s, i) => s === from[i])) continue
    out.push({ where: key, from, to })
    if (dry) continue
    j.rows = (j.rows || []).map((r, i) => ({ ...r, size: to[i] }))
    const m = await gql(store, `mutation($m: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $m) { userErrors { message } } }`, {
      m: [{ ownerId: gid, namespace: "custom", key, type: "json", value: JSON.stringify(j) }],
    })
    if (m.metafieldsSet.userErrors?.length) throw new Error(m.metafieldsSet.userErrors.map((e: { message: string }) => e.message).join("; "))
  }
  // The size_chart metaobject (handle = product handle); may belong to another app (then it can't be read or written)
  const mo = await gql(store, `query($h: MetaobjectHandleInput!) { metaobjectByHandle(handle: $h) { id field(key: "rows") { value } } }`, {
    h: { type: chartType(store), handle: p.handle },
  }).catch(() => ({ metaobjectByHandle: null }))
  const rows = mo.metaobjectByHandle?.field?.value as string | undefined
  if (rows) {
    const lines = rows.split("\n").filter((l) => l.trim())
    const from = lines.map((l) => l.split("|")[0])
    const to = from.map(label)
    if (!to.every((s, i) => s === from[i])) {
      out.push({ where: "size_chart", from, to })
      if (!dry) {
        const value = lines.map((l, i) => [to[i], ...l.split("|").slice(1)].join("|")).join("\n")
        const r = await gql(store, `mutation($id: ID!, $m: MetaobjectUpdateInput!) { metaobjectUpdate(id: $id, metaobject: $m) { userErrors { message } } }`, {
          id: mo.metaobjectByHandle.id, m: { fields: [{ key: "rows", value }] },
        })
        if (r.metaobjectUpdate.userErrors?.length) throw new Error(r.metaobjectUpdate.userErrors.map((e: { message: string }) => e.message).join("; "))
      }
    }
  }
  return out
}

// The chart a product shows now: the supplier's when that is filled, else Helen Downey's metafield, else the size_chart
// metaobject with its handle. null = none. Throws when this store's charts can't be seen: "none" isn't sure then.
async function shownChart(store: string, gid: string): Promise<{ chart: Chart; advice?: string; supplier: boolean } | null> {
  const d = await gql(store, `query($id: ID!, $t: String!) { metaobjectDefinitionByType(type: $t) { id } product(id: $id) { handle
      hd: metafield(namespace: "custom", key: "hd_size_chart") { value }
      sup: metafield(namespace: "${SUPPLIER_FIELD.namespace}", key: "${SUPPLIER_FIELD.key}") { value } } }`, { id: gid, t: chartType(store) })
  const p = d.product
  if (!p) throw new Error("product not found")
  const saved = p.sup?.value || (useMetafield(store) ? p.hd?.value : null)
  if (saved) {
    const j = JSON.parse(saved) as { unit?: Chart["unit"]; columns: string[]; rows: { size: string; values: string[] }[] }
    return { chart: { unit: j.unit || "cm", columns: j.columns, rows: j.rows.map((r) => [r.size, ...r.values]) }, supplier: !!p.sup?.value }
  }
  if (useMetafield(store)) return null
  const mo = await gql(store, `query($h: MetaobjectHandleInput!) { metaobjectByHandle(handle: $h) { fields { key value } } }`, { h: { type: chartType(store), handle: p.handle } })
  if (!mo.metaobjectByHandle) {
    if (!d.metaobjectDefinitionByType?.id) throw new Error("the dashboard can't see this store's size charts")
    return null
  }
  const f = new Map((mo.metaobjectByHandle.fields as { key: string; value: string | null }[]).map((x) => [x.key, x.value]))
  const rows = (f.get("rows") || "").split("\n").filter((l) => l.trim()).map((l) => l.split("|"))
  if (!rows.length) return null
  // The note under the table is rich text: its words
  const words = (n: { value?: string; children?: unknown[] }): string => n.value || (n.children || []).map((c) => words(c as typeof n)).join(" ")
  let advice = f.get("advice") || ""
  try { advice = words(JSON.parse(advice || "{}")).trim() } catch { /* plain text already */ }
  return { chart: { unit: (f.get("unit") as Chart["unit"]) || "cm", columns: JSON.parse(f.get("columns") || "[]"), rows }, supplier: false, ...(advice ? { advice } : {}) }
}

// A bestseller copy shows the original's size chart (31 Dec 2026: copies went live without one). maps = the size renames
// the copy got, in order, so every row stays with the size it was measured for; sizes = the copy's size names after them.
// null = the chart is on the copy, else what is wrong with it, for the owner. Never throws.
export async function copyChart(store: string, from: string, to: { gid: string; handle: string; title: string }, maps: Record<string, string>[], sizes: string[]): Promise<string | null> {
  try {
    const now = await shownChart(store, from)
    if (!now) return "no size chart: the original shows none"
    const bare = (s: string) => s.replace(/\s*\([^)]*\)$/, "")
    // A letter keeps the size number the chart gives it: "XXL (UK 18/20)" → "2XL (UK 18/20)"
    const label = (s: string) => maps.reduce((x, m) => { const n = renamedRow(x, m); return n == null ? x : letterSize(n) && bare(x) !== x ? `${n}${x.slice(bare(x).length)}` : n }, s)
    const chart = { ...now.chart, rows: now.chart.rows.map((r) => [label(r[0]), ...r.slice(1)]) }
    if (now.supplier) await writeSupplierChart(store, to.gid, to.handle, to.title, chart)
    else await writeChart(store, to.gid, to.handle, to.title, chart, now.advice)
    const back = await shownChart(store, to.gid)
    if (back?.chart.rows.length !== chart.rows.length) return "size chart written, but Shopify doesn't show it on the copy: check it"
    const odd = maps.some((m) => Object.keys(m).length) ? chart.rows.map((r) => r[0]).filter((s) => !sizes.includes(s) && !sizes.includes(bare(s)) && !sameSize(store, bare(s), sizes)) : []
    return odd.length ? `size chart copied, but its row${odd.length === 1 ? "" : "s"} ${odd.join(", ")} match${odd.length === 1 ? "es" : ""} no size of the copy: check it` : null
  } catch (e) {
    return `no size chart copied: ${e instanceof Error ? e.message : String(e)}`.slice(0, 220)
  }
}

// The product's URL changes (USAdrop Issues, 23 Dec 2026): the theme finds the size_chart metaobject by the product's URL,
// so the chart gets the new one too. name = the product's title before and after (the chart carries it in Shopify admin).
// "stays" = the product keeps its chart without this: it has none, or it sits on the product itself (metafields).
// Throws when the chart can't be moved or can't be seen: the URL then has to stay, or the page loses its size chart.
export async function moveChart(store: string, gid: string, from: string, to: string, name: { from: string; to: string }): Promise<"moved" | "stays"> {
  if (useMetafield(store)) return "stays"
  const d = await gql(store, `query($t: String!, $h: MetaobjectHandleInput!, $id: ID!) {
      metaobjectDefinitionByType(type: $t) { id }
      metaobjectByHandle(handle: $h) { id fields { key value } }
      product(id: $id) { metafield(namespace: "${SUPPLIER_FIELD.namespace}", key: "${SUPPLIER_FIELD.key}") { value } }
    }`, { t: chartType(store), h: { type: chartType(store), handle: from }, id: gid })
  const mo = d.metaobjectByHandle as { id: string; fields: { key: string; value: string | null }[] } | null
  if (!mo) {
    if (d.metaobjectDefinitionByType?.id || d.product?.metafield?.value) return "stays"
    throw new Error("the dashboard can't see this store's size charts")
  }
  const fields = mo.fields.filter((f) => (f.key === "title" || f.key === "name") && f.value && (f.value === name.from || materialsIn(f.value).length)).map((f) => ({ key: f.key, value: name.to }))
  const r = await gql(store, `mutation($id: ID!, $m: MetaobjectUpdateInput!) { metaobjectUpdate(id: $id, metaobject: $m) { metaobject { handle } userErrors { message } } }`, { id: mo.id, m: { handle: to, ...(fields.length ? { fields } : {}) } })
  const errs = (r.metaobjectUpdate.userErrors || []) as { message: string }[]
  if (errs.length) throw new Error(errs.map((e) => e.message).join("; "))
  const got = r.metaobjectUpdate.metaobject?.handle
  if (got !== to) {
    await gql(store, `mutation($id: ID!, $m: MetaobjectUpdateInput!) { metaobjectUpdate(id: $id, metaobject: $m) { userErrors { message } } }`, { id: mo.id, m: { handle: from } })
    throw new Error(`another size chart has the name "${to}" already`)
  }
  return "moved"
}

// Every product in a store whose size chart rows aren't in the store's chart format yet (owner, 15 Dec 2026), read in
// bulk (a few calls per store, not one per product): the size_chart metaobjects plus the JSON chart metafields.
export type ChartFix = { productId: string; title: string; handle: string; status: string; from: string[]; to: string[] }
export async function chartsToRelabel(store: string): Promise<ChartFix[]> {
  type P = { id: string; title: string; handle: string; status: string; hd: { value: string } | null; sup: { value: string } | null }
  const products: P[] = []
  for (let after: string | null = null, i = 0; i < 20; i++) {
    const d: { products: { nodes: P[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await gql(store, `query($a: String) { products(first: 250, after: $a) { nodes { id title handle status
        hd: metafield(namespace: "custom", key: "hd_size_chart") { value }
        sup: metafield(namespace: "${SUPPLIER_FIELD.namespace}", key: "${SUPPLIER_FIELD.key}") { value } }
        pageInfo { hasNextPage endCursor } } }`, { a: after })
    products.push(...d.products.nodes)
    if (!d.products.pageInfo.hasNextPage) break
    after = d.products.pageInfo.endCursor
  }
  const rowsByHandle = new Map<string, string[]>()
  try {
    for (let after: string | null = null, i = 0; i < 20; i++) {
      const d: { metaobjects: { nodes: { handle: string; field: { value: string } | null }[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await gql(store, `query($t: String!, $a: String) { metaobjects(type: $t, first: 250, after: $a) { nodes { handle field(key: "rows") { value } } pageInfo { hasNextPage endCursor } } }`, { t: chartType(store), a: after })
      for (const n of d.metaobjects.nodes) if (n.field?.value) rowsByHandle.set(n.handle, n.field.value.split("\n").filter((l) => l.trim()).map((l) => l.split("|")[0]))
      if (!d.metaobjects.pageInfo.hasNextPage) break
      after = d.metaobjects.pageInfo.endCursor
    }
  } catch { /* the type belongs to another app in this store: those charts can't be read or written here */ }
  const out: ChartFix[] = []
  for (const p of products) {
    const from: string[] = []
    const to: string[] = []
    const add = (labels: string[]) => { const t = labels.map((s) => chartLabel(store, s)); if (t.some((x, i) => x !== labels[i])) { from.push(...labels); to.push(...t) } }
    for (const mf of [p.hd, p.sup]) {
      if (!mf?.value) continue
      try { add(((JSON.parse(mf.value) as { rows?: { size: string }[] }).rows || []).map((r) => r.size)) } catch { /* not a chart */ }
    }
    const mo = rowsByHandle.get(p.handle)
    if (mo) add(mo)
    if (from.length) out.push({ productId: p.id.split("/").pop()!, title: p.title, handle: p.handle, status: p.status, from, to })
  }
  return out
}
