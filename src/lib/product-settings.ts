// Product settings for every product in every store (owner, 17 Dec 2026: "always have these sections on all products:
// charge taxes is off, and continue selling when out of stock on always … all new and old products all stores. and
// only when turned on live it goes to all channels and all catalogs"). Server only.
//  - New products: createDraftInShopify sets both on every variant (listing-workflow.ts), and a draft is on no channel.
//  - Going live (Product Launch, duplicates, back live, issue undo): publishEverywhere = every sales channel AND every
//    catalog (market / app catalogs have their own publication), read back per publication.
//  - Old products: scanSettings lists what's off; applySettings fixes one store's products (after the owner's yes on the
//    list), read back from Shopify.
// Exception: variants the USAdrop issue fixes made "sold out" (not in stock at USAdrop, owner 17 Dec 2026) keep "don't
// sell when out of stock", or they would sell again.
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { shopify, shopifyGql, feedRoom, logFeedChange } from "./gmc-health"
import { getServiceClient } from "./supabase"
import { offsOf, stockCases } from "./stock-memory"

type Pub = { id: string; name: string }
const gidOf = (id: string | number, type = "Product") => (String(id).startsWith("gid://") ? String(id) : `gid://shopify/${type}/${id}`)
const num = (gid: string) => gid.split("/").pop() || gid

// Every publication: the sales channels plus each catalog's publication (markets, apps)
export async function allPublications(store: string): Promise<{ pubs: Pub[]; note?: string }> {
  const d = await shopifyGql<{ publications: { nodes: Pub[] } }>(store, `{ publications(first: 50) { nodes { id name } } }`)
  const pubs = new Map(d.publications.nodes.map((p) => [p.id, p]))
  let note: string | undefined
  try {
    const c = await shopifyGql<{ catalogs: { nodes: { title: string; status: string; publication: { id: string } | null }[] } }>(store,
      `{ catalogs(first: 50) { nodes { title status publication { id } } } }`)
    for (const x of c.catalogs.nodes) if (x.publication && x.status !== "ARCHIVED" && !pubs.has(x.publication.id)) pubs.set(x.publication.id, { id: x.publication.id, name: `${x.title} (catalog)` })
  } catch (e) { note = `catalogs not readable: ${e instanceof Error ? e.message.slice(0, 120) : String(e)}` }
  return { pubs: Array.from(pubs.values()), note }
}

// Which publications a product is on (one cheap boolean per publication)
async function publishedOn(store: string, gid: string, pubs: Pub[]): Promise<Record<string, boolean>> {
  if (!pubs.length) return {}
  const fields = pubs.map((p, i) => `p${i}: publishedOnPublication(publicationId: "${p.id}")`).join(" ")
  const d = await shopifyGql<{ product: Record<string, boolean> | null }>(store, `query($id: ID!) { product(id: $id) { ${fields} } }`, { id: gid })
  if (!d.product) throw new Error("product not found in Shopify")
  return Object.fromEntries(pubs.map((p, i) => [p.id, !!d.product![`p${i}`]]))
}

// Live = status ACTIVE + on every channel and catalog, read back
export async function publishEverywhere(store: string, productId: string | number, setActive = true, known?: { pubs: Pub[]; note?: string }): Promise<{ on: string[]; missing: string[]; note?: string }> {
  const gid = gidOf(productId)
  // A store app without read_publications (Lumé) still goes live; the note says channels weren't read
  const { pubs, note } = known || (await allPublications(store).catch((e) => ({ pubs: [] as Pub[], note: `channels not readable: ${e instanceof Error ? e.message.slice(0, 140) : String(e)}` })))
  if (setActive) await shopify(store, `products/${num(gid)}.json`, { method: "PUT", body: { product: { id: Number(num(gid)), status: "active" } } })
  if (pubs.length) {
    const r = await shopifyGql<{ publishablePublish: { userErrors: { message: string }[] } }>(store,
      `mutation($id: ID!, $input: [PublicationInput!]!) { publishablePublish(id: $id, input: $input) { userErrors { message } } }`,
      { id: gid, input: pubs.map((p) => ({ publicationId: p.id })) })
    if (r.publishablePublish.userErrors?.length) throw new Error(r.publishablePublish.userErrors.map((e) => e.message).join("; "))
  }
  const on = await publishedOn(store, gid, pubs)
  return { on: pubs.filter((p) => on[p.id]).map((p) => p.name), missing: pubs.filter((p) => !on[p.id]).map((p) => p.name), note }
}

// ---- Old products ----
type RestVariant = { id: number; title: string; taxable: boolean; inventory_policy: string; inventory_management: string | null; inventory_quantity?: number }
type RestProduct = { id: number; title: string; status: string; variants: RestVariant[] }
export type SettingsRow = { id: string; title: string; status: string; taxes_on: number; stop_selling: number; tracked_stop: number; sold_out_now: number; variants: string[] }
export type StoreScan = { store: string; products: number; variants: number; rows: SettingsRow[]; kept_sold_out: number; publications: string[]; live: number; live_missing: { id: string; title: string; missing: string[] }[]; note?: string; error?: string }

async function allRestProducts(store: string): Promise<RestProduct[]> {
  const out: RestProduct[] = []
  let since = 0
  for (let i = 0; i < 40; i++) {
    const j = await shopify<{ products?: RestProduct[] }>(store, `products.json?limit=250&since_id=${since}&fields=id,title,status,variants`)
    const list = j.products || []
    out.push(...list)
    if (list.length < 250) break
    since = list[list.length - 1].id
  }
  return out
}

// Variants set to sold out because the supplier has none: by a USAdrop issue fix, or by the out-of-stock automation until
// the supplier says it's back (stock-auto.ts). Kept that way
async function soldOutByIssue(): Promise<Set<string>> {
  const { data } = await getServiceClient().from("supplier_issues").select("product_fixes").not("product_fixes", "is", null)
  const ids = new Set<string>()
  for (const r of (data || []) as { product_fixes: Record<string, { applied?: { undo?: { variants?: { id: string }[] } } | null }> | null }[]) {
    for (const f of Object.values(r.product_fixes || {})) for (const v of f.applied?.undo?.variants || []) ids.add(num(String(v.id)))
  }
  for (const o of (await stockCases()).flatMap(offsOf)) if (!o.on_at) for (const v of o.variants) ids.add(num(v.id))
  return ids
}

export async function scanStore(store: string, withChannels = true): Promise<StoreScan> {
  const keep = await soldOutByIssue()
  const products = await allRestProducts(store)
  const rows: SettingsRow[] = []
  let variants = 0, kept = 0
  for (const p of products) {
    variants += p.variants.length
    const tax = p.variants.filter((v) => v.taxable)
    const deny = p.variants.filter((v) => v.inventory_policy !== "continue")
    const denyFix = deny.filter((v) => !keep.has(String(v.id)))
    kept += deny.length - denyFix.length
    if (tax.length || denyFix.length) {
      // tracked_stop: stock is counted AND it stops selling at 0 = shows sold out once the count is 0
      rows.push({ id: String(p.id), title: p.title, status: p.status, taxes_on: tax.length, stop_selling: denyFix.length, tracked_stop: denyFix.filter((v) => v.inventory_management === "shopify").length, sold_out_now: denyFix.filter((v) => v.inventory_management === "shopify" && (v.inventory_quantity ?? 0) <= 0).length, variants: Array.from(new Set([...tax, ...denyFix].map((v) => String(v.id)))) })
    }
  }
  const live = products.filter((p) => p.status === "active")
  // A store app without read_publications (Lumé) can't read channels: the settings part still works
  const { pubs, note } = withChannels ? await allPublications(store).catch((e) => ({ pubs: [] as Pub[], note: `channels not readable: ${e instanceof Error ? e.message.slice(0, 140) : String(e)}` })) : { pubs: [] as Pub[], note: undefined }
  const liveMissing: StoreScan["live_missing"] = []
  if (withChannels && pubs.length) {
    // 25 products per query, one boolean per publication each
    for (let i = 0; i < live.length; i += 25) {
      const chunk = live.slice(i, i + 25)
      const fields = pubs.map((p, k) => `p${k}: publishedOnPublication(publicationId: "${p.id}")`).join(" ")
      const d = await shopifyGql<{ nodes: (Record<string, boolean> & { id: string } | null)[] }>(store,
        `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id ${fields} } } }`, { ids: chunk.map((p) => gidOf(p.id)) })
      chunk.forEach((p, k) => {
        const n = d.nodes[k]
        if (!n) return
        const missing = pubs.filter((_, x) => !n[`p${x}`]).map((x) => x.name)
        if (missing.length) liveMissing.push({ id: String(p.id), title: p.title, missing })
      })
    }
  }
  return { store, products: products.length, variants, rows, kept_sold_out: kept, publications: pubs.map((p) => p.name), live: live.length, live_missing: liveMissing, note }
}

export async function scanSettings(withChannels = true): Promise<StoreScan[]> {
  const stores = Object.keys(SHOPIFY_STORES).filter((s) => !STOPPED_STORES[s])
  return Promise.all(stores.map((s) => scanStore(s, withChannels).catch((e) => ({ store: s, products: 0, variants: 0, rows: [], kept_sold_out: 0, publications: [], live: 0, live_missing: [], error: e instanceof Error ? e.message : String(e) }))))
}

// Old live products onto every channel and catalog (max `limit` per call), read back. Only products that are live now;
// a draft is left alone (it goes everywhere when it's put live).
export async function publishLiveEverywhere(store: string, productIds: string[], limit = 40): Promise<{ done: { id: string; on: number }[]; failed: { id: string; error: string }[]; skipped: string[]; left: number }> {
  const known = await allPublications(store)
  const done: { id: string; on: number }[] = []
  const failed: { id: string; error: string }[] = []
  const skipped: string[] = []
  const todo = productIds.slice(0, limit)
  for (const id of todo) {
    try {
      const st = await shopify<{ product?: { status: string } }>(store, `products/${num(id)}.json?fields=id,status`)
      if (st.product?.status !== "active") { skipped.push(id); continue }
      const r = await publishEverywhere(store, id, false, known)
      if (r.missing.length) throw new Error(`read back: not on ${r.missing.join(", ")}`)
      done.push({ id, on: r.on.length })
    } catch (e) { failed.push({ id, error: e instanceof Error ? e.message : String(e) }) }
  }
  return { done, failed, skipped, left: Math.max(0, productIds.length - todo.length) }
}

// Charge taxes off + continue selling on, for the given products of one store (max `limit` per call), read back.
// Variants the issue fixes made sold out are left alone, and so is any size that counts stock and is at 0 now (sold out
// on purpose: owner 17 Dec 2026, "keep those sold-out sizes sold out"); those only get charge taxes off.
// No price, title, status or photo change.
export async function applySettings(store: string, productIds: string[], limit = 40): Promise<{ done: { id: string; title: string; variants: number; kept_sold_out: number }[]; failed: { id: string; error: string }[]; left: number }> {
  const issueKeep = await soldOutByIssue()
  const done: { id: string; title: string; variants: number; kept_sold_out: number }[] = []
  const failed: { id: string; error: string }[] = []
  const todo = productIds.slice(0, limit)
  type GV = { id: string; taxable: boolean; inventoryPolicy: string; inventoryQuantity: number | null; inventoryItem: { tracked: boolean } | null }
  const read = async (gid: string) => (await shopifyGql<{ product: { title: string; status: string; variants: { nodes: GV[] } } | null }>(store,
    `query($id: ID!) { product(id: $id) { title status variants(first: 250) { nodes { id taxable inventoryPolicy inventoryQuantity inventoryItem { tracked } } } } }`, { id: gid })).product
  for (const id of todo) {
    const gid = gidOf(id)
    try {
      const p = await read(gid)
      if (!p) throw new Error("not in Shopify any more")
      // Sizes that stay sold out: set sold out by an issue fix, or counting stock and at 0 now (decided on this first read)
      const keep = new Set(p.variants.nodes.filter((v) => v.inventoryPolicy !== "CONTINUE" && (issueKeep.has(num(v.id)) || (v.inventoryItem?.tracked && (v.inventoryQuantity ?? 0) <= 0))).map((v) => num(v.id)))
      const bad = p.variants.nodes.filter((v) => v.taxable || (v.inventoryPolicy !== "CONTINUE" && !keep.has(num(v.id))))
      // A live product's size settings count toward today's feed changes (owner, 17 Dec 2026): never over the 20% max
      const live = p.status === "ACTIVE"
      if (bad.length && live) {
        const room = await feedRoom(store, id, "settings", "hard")
        if (!room.ok) throw new Error(room.error)
      }
      if (bad.length) {
        const r = await shopifyGql<{ productVariantsBulkUpdate: { userErrors: { message: string }[] } }>(store,
          `mutation($pid: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $pid, variants: $v) { userErrors { message } } }`,
          { pid: gid, v: bad.map((v) => ({ id: v.id, taxable: false, ...(keep.has(num(v.id)) ? {} : { inventoryPolicy: "CONTINUE" }) })) })
        if (r.productVariantsBulkUpdate.userErrors?.length) throw new Error(r.productVariantsBulkUpdate.userErrors.map((e) => e.message).join("; "))
        const after = await read(gid)
        const still = (after?.variants.nodes || []).filter((v) => v.taxable || (v.inventoryPolicy !== "CONTINUE" && !keep.has(num(v.id))))
        if (still.length) throw new Error(`read back: ${still.length} variant(s) still not right`)
        if (live) await logFeedChange({ store, product_id: id, title: p.title, kind: "settings", old_value: `${bad.length} size(s): charge taxes on / stop selling at 0`, new_value: "charge taxes off, continue selling", reason: "Product settings: charge taxes off, continue selling on (owner, 17 Dec 2026)" })
      }
      done.push({ id, title: p.title, variants: bad.length, kept_sold_out: keep.size })
    } catch (e) { failed.push({ id, error: e instanceof Error ? e.message : String(e) }) }
  }
  return { done, failed, left: Math.max(0, productIds.length - todo.length) }
}

// ---- Collections (owner, 17 Dec 2026: "for the new products it also goes to the right collections immediately") ----
// Read-only: every collection with its rules, and the collections each product is in.
export type CollectionInfo = { id: string; title: string; smart: boolean; any: boolean; rules: string[]; count: number }
export async function collectionsReport(store: string): Promise<{ collections: CollectionInfo[]; products: { id: string; title: string; status: string; created: string; type: string; tags: string[]; in: string[] }[] }> {
  type GC = { id: string; title: string; productsCount?: { count: number } | null; ruleSet: { appliedDisjunctively: boolean; rules: { column: string; relation: string; condition: string }[] } | null }
  const cols: CollectionInfo[] = []
  let after: string | null = null
  for (let i = 0; i < 10; i++) {
    const d: { collections: { nodes: GC[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await shopifyGql(store,
      `query($a: String) { collections(first: 100, after: $a) { nodes { id title productsCount { count } ruleSet { appliedDisjunctively rules { column relation condition } } } pageInfo { hasNextPage endCursor } } }`, { a: after })
    for (const c of d.collections.nodes) cols.push({ id: c.id, title: c.title, smart: !!c.ruleSet, any: !!c.ruleSet?.appliedDisjunctively, rules: (c.ruleSet?.rules || []).map((r) => `${r.column} ${r.relation} ${r.condition}`), count: c.productsCount?.count ?? 0 })
    if (!d.collections.pageInfo.hasNextPage) break
    after = d.collections.pageInfo.endCursor
  }
  type GP = { id: string; title: string; status: string; createdAt: string; productType: string; tags: string[]; collections: { nodes: { title: string }[] } }
  const products: { id: string; title: string; status: string; created: string; type: string; tags: string[]; in: string[] }[] = []
  after = null
  for (let i = 0; i < 40; i++) {
    const d: { products: { nodes: GP[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await shopifyGql(store,
      `query($a: String) { products(first: 40, after: $a, sortKey: CREATED_AT, reverse: true) { nodes { id title status createdAt productType tags collections(first: 20) { nodes { title } } } pageInfo { hasNextPage endCursor } } }`, { a: after })
    for (const p of d.products.nodes) products.push({ id: num(p.id), title: p.title, status: p.status, created: p.createdAt.slice(0, 10), type: p.productType, tags: p.tags, in: p.collections.nodes.map((c) => c.title) })
    if (!d.products.pageInfo.hasNextPage) break
    after = d.products.pageInfo.endCursor
  }
  return { collections: cols, products }
}

// Exact tags the owner approved on a list (17 Dec 2026: "Yes, add all 51"), so the product joins its tag collections;
// no new pick. Then the collections are read back from Shopify (tag collections can take a moment). Max 20 per call.
export async function addApprovedTags(store: string, items: { id: string; tags: string[]; want: string[] }[]): Promise<{ id: string; title: string; status: string; added: string[]; in: string[]; missing: string[]; error?: string }[]> {
  const out: { id: string; title: string; status: string; added: string[]; in: string[]; missing: string[]; error?: string }[] = []
  const readCols = async (gid: string) => (await shopifyGql<{ product: { title: string; status: string; tags: string[]; collections: { nodes: { title: string }[] } } | null }>(store,
    `query($id: ID!) { product(id: $id) { title status tags collections(first: 30) { nodes { title } } } }`, { id: gid })).product
  for (const it of items.slice(0, 20)) {
    const gid = gidOf(it.id)
    try {
      const p = await readCols(gid)
      if (!p) { out.push({ id: it.id, title: "", status: "", added: [], in: [], missing: it.want, error: "not in Shopify" }); continue }
      const add = it.tags.filter((t) => !p.tags.includes(t))
      if (add.length) {
        const r = await shopifyGql<{ tagsAdd: { userErrors: { message: string }[] } }>(store,
          `mutation($id: ID!, $tags: [String!]!) { tagsAdd(id: $id, tags: $tags) { userErrors { message } } }`, { id: gid, tags: add })
        if (r.tagsAdd.userErrors?.length) throw new Error(r.tagsAdd.userErrors.map((e) => e.message).join("; "))
      }
      let now = p
      for (let i = 0; i < 4; i++) {
        now = (await readCols(gid)) || now
        if (it.want.every((w) => now.collections.nodes.some((c) => c.title === w))) break
        await new Promise((r) => setTimeout(r, 2000))
      }
      const inNow = now.collections.nodes.map((c) => c.title)
      out.push({ id: it.id, title: p.title, status: now.status, added: add, in: inNow, missing: it.want.filter((w) => !inNow.includes(w)) })
    } catch (e) { out.push({ id: it.id, title: "", status: "", added: [], in: [], missing: it.want, error: e instanceof Error ? e.message : String(e) }) }
  }
  return out
}
