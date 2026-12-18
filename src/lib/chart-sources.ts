// Where a competitor keeps its size chart (owner, 18 Dec 2026: "take exact same sizechart from competitor and add it to
// the listing standard"). The Product Importer used to read only the product's description and photos, which found a
// chart on 10 of 58 drafts. Checked on 12 of the competitor pages that gave nothing: 3 use the Kiwi Sizing app and 1
// ScaleChart (both load the chart from their own server by script, so it's not in the page), 5 have the chart as a
// table in the product page's HTML (theme size guide), 3 show no chart at all.
// Pure parsing (no fetch, no imports): size-chart.ts does the fetching. tests/chart-sources.test.mjs loads this file.

export type SourceTable = { from: string; name?: string; rows: string[][] }

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", times: "×", deg: "°", frac12: "½", frac14: "¼", frac34: "¾" }
export function decode(s: string): string {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z0-9]+);/gi, (m, n) => ENT[n.toLowerCase()] ?? m)
}
const cellText = (h: string) => decode(h.replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()

// A table is a size chart when its header row names a body or garment measurement (English, or German / Dutch / French:
// a store can send its own language version by the visitor's country)
const MEASURE = /\b(bust|chest|waist|hips?|length|sleeve|shoulder|inseam|thigh|foot|feet|neck|rise|hem|width|cm|inch(es)?|in\.?|brust|taille|hüfte|länge|ärmel|schulter|borst|heup|lengte|mouw|schouder|poitrine|hanches?|longueur|manche|épaule)\b|\((cm|in)\)/i

// Tables in the product page's HTML (theme size guides, tables in tabs). Only tables whose header row names a
// measurement; at most 6 tables, 30 rows, 10 columns each.
export function pageTables(html: string): SourceTable[] {
  const out: SourceTable[] = []
  for (const t of html.match(/<table[\s\S]*?<\/table>/gi) || []) {
    const rows = (t.match(/<tr[\s\S]*?<\/tr>/gi) || [])
      .map((r) => (r.match(/<t[dh][^>]*>[\s\S]*?<\/t[dh]>/gi) || []).map((c) => cellText(c.replace(/^<t[dh][^>]*>|<\/t[dh]>$/gi, ""))).slice(0, 10))
      .filter((r) => r.some(Boolean))
      .slice(0, 30)
    if (rows.length < 3 || !rows[0].some((c) => MEASURE.test(c))) continue
    if (out.some((o) => JSON.stringify(o.rows) === JSON.stringify(rows))) continue // the same table twice (mobile + desktop)
    out.push({ from: "a table on the product page", rows })
    if (out.length >= 6) break
  }
  return out
}

// Pictures of a size chart in the page: <img> near the words "size chart" / "size guide" (a theme pop-up), or with
// those words in the file name or alt text. At most 3.
export function chartImages(html: string, origin: string): string[] {
  const found: string[] = []
  const add = (raw: string) => {
    let u = decode(raw.trim())
    if (/\.svg|logo|icon|payment|flag|sprite|placeholder/i.test(u) || !/\.(png|jpe?g|webp)/i.test(u)) return
    if (u.startsWith("//")) u = `https:${u}`
    else if (u.startsWith("/")) u = `${origin}${u}`
    if (!/^https?:\/\//.test(u)) return
    u = u.replace(/([?&])width=\d+&?/, "$1").replace(/[?&]$/, "")
    if (!found.includes(u)) found.push(u)
  }
  for (const img of html.match(/<img[^>]+>/gi) || []) {
    const src = img.match(/\b(?:data-src|src)="([^"]+)"/i)?.[1]
    const alt = img.match(/\balt="([^"]*)"/i)?.[1] || ""
    if (src && /size[-_ ]?(chart|guide)|measurement/i.test(`${src} ${alt}`)) add(src)
  }
  const re = /size[-_ ]?(chart|guide)/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(html)) && found.length < 3) {
    const near = html.slice(m.index, m.index + 1500)
    for (const img of near.match(/<img[^>]+>/gi) || []) {
      const src = img.match(/\b(?:data-src|src)="([^"]+)"/i)?.[1]
      if (src) add(src)
    }
  }
  return found.slice(0, 3)
}

// Kiwi Sizing: the page sets KiwiSizing.shop and KiwiSizing.data; the chart comes from Kiwi's public API with these
// (the same request the app's script makes in the shopper's browser)
export function kiwiParams(html: string): Record<string, string> | null {
  const shop = html.match(/KiwiSizing\.shop\s*=\s*"([^"]+)"/)?.[1]
  const i = html.indexOf("KiwiSizing.data = {")
  if (!shop || i < 0) return null
  const block = html.slice(i, i + 5000)
  const get = (k: string) => {
    const m = block.match(new RegExp(`\\b${k}:\\s*"((?:[^"\\\\]|\\\\.)*)"`))
    if (!m) return ""
    try { return JSON.parse(`"${m[1]}"`) as string } catch { return m[1] }
  }
  const p: Record<string, string> = { shop, product: get("product"), title: get("title"), tags: get("tags"), type: get("type"), vendor: get("vendor"), collections: get("collections") }
  return p.product ? p : null
}

type KiwiCell = { type?: string; value?: unknown; unitType?: string }
export function kiwiTables(json: unknown): SourceTable[] {
  const sizings = ((json as { sizings?: unknown[] })?.sizings || []) as { name?: string; isEnabled?: boolean; tables?: Record<string, { data?: KiwiCell[][] }> }[]
  const out: SourceTable[] = []
  for (const s of sizings) {
    if (s.isEnabled === false) continue
    for (const t of Object.values(s.tables || {})) {
      const rows = (t.data || []).map((r) => r.map((c) => {
        const v = String(c?.value ?? "").trim()
        return v && (c.unitType === "in" || c.unitType === "cm") ? `${v} ${c.unitType}` : v
      })).filter((r) => r.some(Boolean))
      if (rows.length >= 2) out.push({ from: "the Kiwi Sizing app (this product's own chart)", name: s.name, rows: rows.slice(0, 30) })
    }
  }
  return out
}

// ScaleChart: the page sets window.scalechart_product_id; the chart comes from ScaleChart's public API
export function scaleChartParams(html: string): { shop: string; productId: string } | null {
  const productId = html.match(/scalechart_product_id\s*=\s*"(\d+)"/)?.[1]
  const shop = html.match(/Shopify\.shop\s*=\s*"([^"]+)"/)?.[1] || html.match(/shop_domain"?\s*[:=]\s*"([^"]+)"/)?.[1]
  return productId && shop ? { shop, productId } : null
}

export function scaleChartTables(json: unknown): SourceTable[] {
  const chart = (json as { chart?: { name?: string; unit?: string; content?: string; sections?: unknown[] } })?.chart
  if (!chart) return []
  let sections = chart.sections as { type?: string; data?: { headers?: unknown[]; rows?: unknown[][] } }[] | undefined
  if (!sections && chart.content) { try { sections = JSON.parse(chart.content).sections } catch { sections = [] } }
  const out: SourceTable[] = []
  for (const s of sections || []) {
    if (s.type !== "table" || !s.data?.rows?.length) continue
    const head = (s.data.headers || []).map((h) => String(h ?? "").trim())
    const rows = [head, ...s.data.rows.map((r) => r.map((c) => String(c ?? "").trim()))].filter((r) => r.some(Boolean))
    if (rows.length >= 2) out.push({ from: `the ScaleChart app (this product's own chart${chart.unit ? `, unit ${chart.unit}` : ""})`, name: chart.name, rows: rows.slice(0, 30) })
  }
  return out
}

// The tables as text for the chart reader, app charts first (they belong to this product), then the page's tables
export function tablesText(tables: SourceTable[]): string {
  return tables.map((t, i) => [`Chart ${i + 1}, from ${t.from}${t.name ? ` "${t.name}"` : ""}:`, ...t.rows.map((r) => r.join(" | "))].join("\n")).join("\n\n")
}

// Plain-number sizes (shoes: "6", "6.5") and a chart with several size systems (UK | US | EU): the chart can only be
// copied when exactly one system's column has every one of our sizes. Otherwise which row is our "6" is a guess
// (oliverandblake boots, 18 Dec 2026: sizes 4-11, chart UK 3-8 and US 5-10 → no chart). Other cases: true.
export function sizeSystemClear(table: SourceTable | undefined, ours: string[]): boolean {
  if (!table || !ours.length || !ours.every((s) => /^\d+(\.\d)?$/.test(s.trim()))) return true
  const head = table.rows[0] || []
  const systems = head.map((h, i) => (/^(uk|us|eu|au|fr|it|jp|cn|mx|br)\b/i.test(h.trim()) ? i : -1)).filter((i) => i >= 0)
  if (systems.length < 2) return true
  const cells = (i: number) => new Set(table.rows.slice(1).flatMap((r) => String(r[i] || "").split(/\s*[-–/]\s*/).map((x) => x.trim())))
  return systems.filter((i) => { const have = cells(i); return ours.every((s) => have.has(s.trim())) }).length === 1
}
