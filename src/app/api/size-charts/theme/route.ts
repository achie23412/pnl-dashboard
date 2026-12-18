// Owner only. Shows how a store's live theme renders the size chart, so the dashboard can write charts itself
// where the size_chart metaobjects belong to another app (owner, 14 Dec 2026: supplier charts go on automatically).
//   GET ?store=Susan%20%26%20Allen → the app's scopes, the main theme and the theme files that render the chart
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { gql } from "@/lib/variant-images"

export const dynamic = "force-dynamic"
export const maxDuration = 60

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const store = req.nextUrl.searchParams.get("store") || ""
  try {
    // ?charts=<product ids>: each product's size chart as Shopify has it now (read-only back-check after writing)
    const ids = req.nextUrl.searchParams.get("charts")
    if (ids) {
      const charts = await Promise.all(ids.split(",").map((x) => x.trim()).filter(Boolean).slice(0, 30).map(async (id) => {
        const gid = id.startsWith("gid://") ? id : `gid://shopify/Product/${id}`
        const p = await gql(store, `query($id: ID!) { product(id: $id) { handle title status } }`, { id: gid }).catch(() => ({ product: null }))
        if (!p.product) return { id, error: "product not found" }
        const m = await gql(store, `query($h: MetaobjectHandleInput!) { metaobjectByHandle(handle: $h) { id fields { key value } } }`, { h: { type: "size_chart", handle: p.product.handle } }).catch((e) => ({ metaobjectByHandle: null, e: String(e) }))
        const f = Object.fromEntries(((m.metaobjectByHandle?.fields || []) as { key: string; value: string | null }[]).map((x) => [x.key, x.value]))
        return { id, handle: p.product.handle, title: p.product.title, status: p.product.status, chart: m.metaobjectByHandle ? f : null }
      }))
      return NextResponse.json({ store, charts })
    }
    // ?def=1: the size_chart metaobject definition's fields (read-only), e.g. which are required
    if (req.nextUrl.searchParams.get("def")) {
      const d = await gql(store, `{ metaobjectDefinitionByType(type: "size_chart") { id name displayNameKey fieldDefinitions { key name required type { name } } } }`, {})
      return NextResponse.json({ store, definition: d.metaobjectDefinitionByType })
    }
    const scopes = await gql(store, `{ currentAppInstallation { accessScopes { handle } } }`, {})
      .then((d) => (d.currentAppInstallation.accessScopes as { handle: string }[]).map((s) => s.handle))
    if (!scopes.includes("read_themes")) return NextResponse.json({ store, scopes, error: "no read_themes scope" })
    const t = await gql(store, `{ themes(first: 1, roles: [MAIN]) { nodes { id name } } }`, {})
    const theme = t.themes.nodes[0]
    const files = await gql(store, `query($id: ID!) { theme(id: $id) { files(first: 250, filenames: ["blocks/*size*", "snippets/*size*", "sections/*size*"]) {
        nodes { filename body { ... on OnlineStoreThemeFileBodyText { content } } } } } }`, { id: theme.id })
    return NextResponse.json({ store, scopes, theme, files: files.theme.files.nodes })
  } catch (e) {
    return NextResponse.json({ store, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
