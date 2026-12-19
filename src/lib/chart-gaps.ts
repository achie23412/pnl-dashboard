// Which products have no size chart (owner, 19 Dec 2026: "all products need sizecharts all stores"). Read in bulk per
// store: every live and draft product with a size option, its chart (the size_chart metaobject the theme reads by product
// handle, Helen Downey's custom.hd_size_chart, the supplier's chart), and a chart that exists under another handle (the
// product's handle changed, so the theme can't find it). Read-only.
import { gql, importedProducts } from "@/lib/variant-images"
import { getServiceClient } from "@/lib/supabase"
import { SIZE, SUPPLIER_FIELD, chartType } from "@/lib/size-chart"

export type SavedChart = { columns: string[]; rows: string[][] }
export type ChartState = {
  id: string; title: string; handle: string; status: string; sizes: string[]; image: string | null
  chart: SavedChart | null // what the shop shows now
  elsewhere?: { handle: string; chart: SavedChart } // this product's chart, saved under another handle
  source?: string // the competitor link it was imported from
}

const fromJson = (v: string | undefined): SavedChart | null => {
  try {
    const j = JSON.parse(v || "null") as { columns?: string[]; rows?: { size: string; values: string[] }[] } | null
    return j?.columns?.length && j.rows?.length ? { columns: j.columns, rows: j.rows.map((r) => [r.size, ...(r.values || [])]) } : null
  } catch { return null }
}

export async function chartStates(store: string): Promise<{ products: ChartState[]; noSize: number; chartsRead: boolean }> {
  type Mo = { handle: string; columns: { value: string } | null; rows: { value: string } | null; products: { value: string } | null }
  const byHandle = new Map<string, SavedChart>()
  const byProduct = new Map<string, { handle: string; chart: SavedChart }>()
  let chartsRead = true
  try {
    for (let after: string | null = null, i = 0; i < 20; i++) {
      const d: { metaobjects: { nodes: Mo[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await gql(store,
        `query($t: String!, $a: String) { metaobjects(type: $t, first: 250, after: $a) { nodes { handle columns: field(key: "columns") { value } rows: field(key: "rows") { value } products: field(key: "products") { value } } pageInfo { hasNextPage endCursor } } }`,
        { t: chartType(store), a: after })
      for (const n of d.metaobjects.nodes) {
        const rows = (n.rows?.value || "").split("\n").filter((l) => l.trim()).map((l) => l.split("|"))
        let columns: string[] = []
        try { columns = JSON.parse(n.columns?.value || "[]") } catch { /* shown as no columns */ }
        if (!rows.length) continue
        const chart = { columns, rows }
        byHandle.set(n.handle, chart)
        try { for (const p of JSON.parse(n.products?.value || "[]") as string[]) byProduct.set(p.split("/").pop()!, { handle: n.handle, chart }) } catch { /* no product link */ }
      }
      if (!d.metaobjects.pageInfo.hasNextPage) break
      after = d.metaobjects.pageInfo.endCursor
    }
  } catch { chartsRead = false } // the store has no size_chart type, or it belongs to another app
  const sources = new Map((await importedProducts(store)).map((p) => [p.id, p.url]))
  type P = { id: string; title: string; handle: string; status: string; options: { name: string; values: string[] }[]; featuredMedia: { preview: { image: { url: string } | null } | null } | null; hd: { value: string } | null; sup: { value: string } | null }
  const products: ChartState[] = []
  let noSize = 0
  for (let after: string | null = null, i = 0; i < 40; i++) {
    const d: { products: { nodes: P[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await gql(store,
      `query($a: String) { products(first: 100, after: $a, query: "status:active OR status:draft") { nodes { id title handle status options { name values } featuredMedia { preview { image { url } } }
          hd: metafield(namespace: "custom", key: "hd_size_chart") { value }
          sup: metafield(namespace: "${SUPPLIER_FIELD.namespace}", key: "${SUPPLIER_FIELD.key}") { value } }
          pageInfo { hasNextPage endCursor } } }`, { a: after })
    for (const p of d.products.nodes) {
      const id = p.id.split("/").pop()!
      const size = p.options.find((o) => SIZE.test(o.name.trim()))
      if (!size) { noSize++; continue }
      const chart = fromJson(p.sup?.value) || fromJson(p.hd?.value) || byHandle.get(p.handle) || null
      const other = !chart ? byProduct.get(id) : undefined
      products.push({ id, title: p.title, handle: p.handle, status: p.status, sizes: size.values, image: p.featuredMedia?.preview?.image?.url || null, chart, ...(other ? { elsewhere: other } : {}), ...(sources.get(id) ? { source: sources.get(id) } : {}) })
    }
    if (!d.products.pageInfo.hasNextPage) break
    after = d.products.pageInfo.endCursor
  }
  return { products, noSize, chartsRead }
}

// Saved competitor products whose title holds all these words (read-only, from our own scans: no competitor site is
// opened). Candidates for a photo comparison, never a match by themselves.
export async function savedProducts(words: string[]): Promise<{ url: string; title: string; image: string }[]> {
  const w = words.map((x) => String(x).toLowerCase().replace(/[^a-z0-9]/g, "")).filter((x) => x.length > 2).slice(0, 6)
  if (w.length < 2) return []
  const since = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10)
  const { data, error } = await w.reduce((q, x) => q.ilike("title", `%${x}%`), getServiceClient().from("competitor_products").select("url,title,image").gte("last_seen", since).not("image", "is", null)).limit(1000)
  if (error) throw new Error(error.message)
  return (data || []) as { url: string; title: string; image: string }[]
}
