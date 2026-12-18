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
