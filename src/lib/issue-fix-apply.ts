// Approved product fixes from USAdrop Issues, applied in Shopify at once and read back (owner, 17 Dec 2026: "are these
// pushed? do it automatic"). Server only. The store apps have write_products but not write_inventory, so:
//  - "pause", whole product: status DRAFT. Undo: back to the status it had (only while it is still a draft).
//  - "pause", only the variants named in the issue, and "remove-size:X" (that size in every colour): each variant
//    tracks inventory (0 available) and doesn't sell when out of stock, so it shows sold out on the store and out of
//    stock in the feed. Undo: its own policy and tracking back. A variant that still reads "available" after the change
//    is put back and reported, never left half done.
//  - "size-chart" with Keano's size match: the supplier's chart is read again from USAdrop's photo (numbers copied,
//    never estimated) and written like the automatic copy (issue-size-chart.ts); USAdrop gets the size mapping.
//  - "material-title": the new title, description, key features and URL without materials that Keano approved, and with
//    them Google's search text and the photo texts (listing-apply.ts). Undo: every part that is still the way we wrote it
//    goes back.
// Offline / back online and page changes check and log the Google feed limit (15% target / 20% max) like the rest.
import Anthropic from "@anthropic-ai/sdk"
import { getServiceClient } from "./supabase"
import { gql } from "./variant-images"
import { feedRoom, logFeedChange } from "./gmc-health"
import { publishEverywhere } from "./product-settings"
import { SIZE, validate, writeSupplierChart, useMetafield } from "./size-chart"
import { readChart, addMessage, type Read } from "./issue-size-chart"
import { TITLE_FIX, issueVariants, type FixState, type SupplierIssue } from "./supplier-issues"
import { applyListing, undoListing } from "./listing-apply"

export type V = { id: string; title: string; availableForSale: boolean; inventoryPolicy: string; inventoryItem: { tracked: boolean }; selectedOptions: { name: string; value: string }[] }
type P = { id: string; title: string; handle: string; status: string; options: { name: string; values: string[] }[]; variants: { nodes: V[] } }
type Result = { applied?: FixState["applied"]; error?: string }

const Q_PRODUCT = `query($id: ID!) { product(id: $id) { id title handle status options { name values }
  variants(first: 250) { nodes { id title availableForSale inventoryPolicy inventoryItem { tracked } selectedOptions { name value } } } } }`
const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim()
const nowIso = () => new Date().toISOString()
const msgOf = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 300)

async function readProduct(store: string, gid: string): Promise<P> {
  const d = await gql(store, Q_PRODUCT, { id: gid })
  if (!d.product) throw new Error("product not found in Shopify (deleted?)")
  return d.product as P
}

async function setVariants(store: string, gid: string, list: { id: string; policy: string; tracked: boolean }[]) {
  const d = await gql(store, `mutation($pid: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $pid, variants: $v) { userErrors { field message } } }`,
    { pid: gid, v: list.map((x) => ({ id: x.id, inventoryPolicy: x.policy, inventoryItem: { tracked: x.tracked } })) })
  const errs = (d.productVariantsBulkUpdate?.userErrors || []) as { message: string }[]
  if (errs.length) throw new Error(errs.map((e) => e.message).join("; "))
}

async function setStatus(store: string, gid: string, status: string) {
  const d = await gql(store, `mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { userErrors { message } } }`, { product: { id: gid, status } })
  const errs = (d.productUpdate?.userErrors || []) as { message: string }[]
  if (errs.length) throw new Error(errs.map((e) => e.message).join("; "))
}

// The variants a fix takes offline: the size in every colour, or the variants named on the issue (all must exist)
function targets(it: SupplierIssue, key: string, vs: V[]): { list: V[]; missing: string[] } {
  if (key.startsWith("remove-size:")) {
    const size = key.slice("remove-size:".length)
    const list = vs.filter((v) => v.selectedOptions.some((o) => SIZE.test(o.name) && norm(o.value) === norm(size)))
    return { list, missing: list.length ? [] : [`size ${size}`] }
  }
  const named = issueVariants(it)
  return { list: vs.filter((v) => named.some((n) => norm(n) === norm(v.title))), missing: named.filter((n) => !vs.some((v) => norm(v.title) === norm(n))) }
}

export async function applyFix(it: SupplierIssue, key: string, st: FixState): Promise<Result> {
  if (!it.product_id) return { error: "the issue has no Shopify product linked" }
  const gid = `gid://shopify/Product/${it.product_id}`
  const reason = `USAdrop issue #${it.id}: ${key === "pause" ? "no supplier" : key.startsWith("remove-size:") ? "size not available" : key}, approved by Keano`
  try {
    if (key === "size-chart") return await applyChart(it, gid, st.mapping || {})
    if (key === TITLE_FIX) {
      const r = await applyListing(it.store, it.product_id, { title: st.new_title, ...(st.new_text || {}), ...(st.new_handle ? { handle: st.new_handle } : {}) }, `USAdrop issue #${it.id}: page without materials, approved by Keano`)
      if ("error" in r) return r
      return { applied: { at: nowIso(), what: r.what, ...(r.left ? { left: r.left } : {}), ...(r.done ? { undo: { listing: r.done } } : {}) } }
    }
    if (key !== "pause" && !key.startsWith("remove-size:")) return { error: "this fix is done by hand" }
    const p = await readProduct(it.store, gid)

    // Whole product → draft
    if (key === "pause" && st.scope === "product") {
      if (p.status === "DRAFT") return { applied: { at: nowIso(), what: "Already a draft in Shopify", undo: {} } }
      const room = await feedRoom(it.store, it.product_id, "draft", "hard")
      if (!room.ok) return { error: room.error }
      await setStatus(it.store, gid, "DRAFT")
      const back = await readProduct(it.store, gid)
      if (back.status !== "DRAFT") return { error: `Shopify still says ${back.status.toLowerCase()} after the change` }
      await logFeedChange({ store: it.store, product_id: it.product_id, title: p.title, kind: "draft", old_value: p.status, new_value: "DRAFT", reason })
      return { applied: { at: nowIso(), what: `Product set to draft in Shopify (was ${p.status.toLowerCase()}; read back)`, undo: { product: { from: p.status } } } }
    }

    // Only some variants → sold out
    if (key === "pause" && st.scope !== "variants") return { error: "pick what goes offline: only these variants or the whole product" }
    const { list, missing } = targets(it, key, p.variants.nodes)
    if (missing.length) return { error: `not found on the product in Shopify: ${missing.join(", ")}` }
    const todo = list.filter((v) => v.availableForSale)
    if (!todo.length) return { applied: { at: nowIso(), what: `Already sold out in Shopify: ${list.map((v) => v.title).join(", ")}`, undo: { variants: [] } } }
    const undo = todo.map((v) => ({ id: v.id, title: v.title, policy: v.inventoryPolicy, tracked: v.inventoryItem.tracked }))
    const room = await feedRoom(it.store, it.product_id, "draft", "hard")
    if (!room.ok) return { error: room.error }
    await setVariants(it.store, gid, todo.map((v) => ({ id: v.id, policy: "DENY", tracked: true })))
    const back = await readProduct(it.store, gid)
    const still = back.variants.nodes.filter((v) => todo.some((t) => t.id === v.id) && v.availableForSale)
    if (still.length) {
      await setVariants(it.store, gid, undo.map((u) => ({ id: u.id, policy: u.policy, tracked: u.tracked }))).catch(() => null)
      return { error: `Shopify still sells ${still.map((v) => v.title).join(", ")} after the change (stock at a location?), so it was put back as it was` }
    }
    await logFeedChange({ store: it.store, product_id: it.product_id, title: p.title, kind: "draft", old_value: "on sale", new_value: `sold out: ${todo.map((v) => v.title).join(", ")}`, reason })
    return { applied: { at: nowIso(), what: `Sold out in Shopify (read back): ${todo.map((v) => v.title).join(", ")}`, undo: { variants: undo } } }
  } catch (e) {
    return { error: msgOf(e) }
  }
}

// Take variants offline (sold out) or, when nothing else of the product would be on sale, the product to draft; read
// back. The Drafting SOP's sizes and "Take offline" on Product Performance; out of stock at the supplier uses switchOff.
export async function takeOffline(store: string, productId: string, pick: (v: V) => boolean, reason: string, by: string): Promise<{ ok: true; what: string } | { ok: false; error: string }> {
  const gid = `gid://shopify/Product/${productId}`
  try {
    const p = await readProduct(store, gid)
    if (p.status !== "ACTIVE") return { ok: true, what: `Not live in Shopify (${p.status.toLowerCase()}): nothing to take offline` }
    const list = p.variants.nodes.filter(pick)
    if (!list.length) return { ok: false, error: "those variants aren't on the product in Shopify any more" }
    const todo = list.filter((v) => v.availableForSale)
    if (!todo.length) return { ok: true, what: `Already sold out in Shopify: ${list.map((v) => v.title).join(", ")}` }
    const room = await feedRoom(store, productId, "draft", "hard")
    if (!room.ok) return { ok: false, error: room.error }
    // Nothing else on sale: the whole product goes to draft
    if (p.variants.nodes.filter((v) => v.availableForSale).every((v) => todo.some((t) => t.id === v.id))) {
      await setStatus(store, gid, "DRAFT")
      const back = await readProduct(store, gid)
      if (back.status !== "DRAFT") return { ok: false, error: `Shopify still says ${back.status.toLowerCase()} after the change` }
      await logFeedChange({ store, product_id: productId, title: p.title, kind: "draft", old_value: p.status, new_value: "DRAFT", reason }, by)
      return { ok: true, what: "Product set to draft in Shopify (nothing else was on sale; read back)" }
    }
    const undo = todo.map((v) => ({ id: v.id, policy: v.inventoryPolicy, tracked: v.inventoryItem.tracked }))
    await setVariants(store, gid, todo.map((v) => ({ id: v.id, policy: "DENY", tracked: true })))
    const back = await readProduct(store, gid)
    const still = back.variants.nodes.filter((v) => todo.some((t) => t.id === v.id) && v.availableForSale)
    if (still.length) {
      await setVariants(store, gid, undo).catch(() => null)
      return { ok: false, error: `Shopify still sells ${still.map((v) => v.title).join(", ")} after the change (stock at a location?), so it was put back as it was` }
    }
    await logFeedChange({ store, product_id: productId, title: p.title, kind: "draft", old_value: "on sale", new_value: `sold out: ${todo.map((v) => v.title).join(", ")}`, reason }, by)
    return { ok: true, what: `Sold out in Shopify (read back): ${todo.map((v) => v.title).join(", ")}` }
  } catch (e) {
    return { ok: false, error: msgOf(e) }
  }
}

// ---- Only "continue selling when out of stock" of the given variants (owner, 24 Dec 2026: "we dont put it offline but we
// turn off continue when selling out of stock on that exact variation size or color") ----
// Off: those variants show sold out; the product is never drafted, also when nothing else of it is on sale. On: they sell
// again. Both are read back. On a live product it is one feed change (never over the 20% maximum); a draft only gets the
// setting. changed = what was really switched (tracked = "Track quantity" as it was before).
//   why: room = no feed room today, stuck = Shopify still shows it the old way (put back), gone = not in Shopify any more
//   before: called right before Shopify changes, so what happens can't get lost when the answer doesn't come (stock-memory.ts)
export type Switched = { ok: true; live: boolean; title: string; handle: string; changed: { id: string; title: string; tracked: boolean }[] }
  | { ok: false; why: "room" | "stuck" | "gone" | "error"; error: string }
const names = (vs: { title: string }[]) => vs.map((v) => v.title).join(", ")

// Shopify's answer to a change. No answer (timeout) can still mean it was done: the read-back says so. Three reads; when
// Shopify accepted the change but can't be read, it counts as done (null).
async function changeAndRead(store: string, gid: string, vs: Parameters<typeof setVariants>[2]): Promise<Awaited<ReturnType<typeof readProduct>> | null> {
  let failed: unknown = null
  await setVariants(store, gid, vs).catch((e) => { failed = e })
  for (let i = 0; i < 3; i++) {
    try {
      const p = await readProduct(store, gid)
      const done = vs.every((v) => p.variants.nodes.some((x) => x.id === v.id && x.inventoryPolicy === v.policy && x.inventoryItem.tracked === v.tracked))
      if (failed && !done) throw failed
      return p
    } catch (e) {
      if (e === failed) throw e
      await new Promise((r) => setTimeout(r, READ_AGAIN_MS))
    }
  }
  if (failed) throw failed
  return null
}
const READ_AGAIN_MS = process.env.NODE_ENV === "production" ? 1500 : 1

export async function switchOff(store: string, productId: string, pick: (v: V) => boolean, reason: string, by: string, before?: (x: { title: string; handle: string; changed: { id: string; title: string; tracked: boolean }[] }) => Promise<void>): Promise<Switched> {
  const gid = `gid://shopify/Product/${productId}`
  try {
    const p = await readProduct(store, gid)
    const live = p.status === "ACTIVE"
    const list = p.variants.nodes.filter(pick)
    if (!list.length) return { ok: false, why: "gone", error: "those variants aren't on the product in Shopify any more" }
    const todo = list.filter((v) => v.availableForSale)
    const changed = todo.map((v) => ({ id: v.id, title: v.title, tracked: v.inventoryItem.tracked }))
    if (!todo.length) return { ok: true, live, title: p.title, handle: p.handle, changed }
    if (live) {
      const room = await feedRoom(store, productId, "settings", "hard")
      if (!room.ok) return { ok: false, why: "room", error: room.error }
    }
    await before?.({ title: p.title, handle: p.handle, changed })
    const back = await changeAndRead(store, gid, todo.map((v) => ({ id: v.id, policy: "DENY", tracked: true })))
    const still = (back?.variants.nodes || []).filter((v) => todo.some((t) => t.id === v.id) && v.availableForSale)
    if (still.length) {
      await setVariants(store, gid, todo.map((v) => ({ id: v.id, policy: v.inventoryPolicy, tracked: v.inventoryItem.tracked }))).catch(() => null)
      return { ok: false, why: "stuck", error: `Shopify still sells ${names(still)} after the change (stock at a location?), so it was put back as it was` }
    }
    if (live) await logFeedChange({ store, product_id: productId, title: p.title, kind: "settings", old_value: "on sale", new_value: `sold out: ${names(todo)}`, reason }, by)
    return { ok: true, live, title: p.title, handle: p.handle, changed }
  } catch (e) { return switchError(e) }
}

export async function switchOn(store: string, productId: string, variants: { id: string; tracked?: boolean }[], reason: string, by: string): Promise<Switched> {
  const gid = `gid://shopify/Product/${productId}`
  try {
    const p = await readProduct(store, gid)
    const live = p.status === "ACTIVE"
    const list = p.variants.nodes.filter((v) => variants.some((x) => x.id === v.id))
    if (!list.length) return { ok: false, why: "gone", error: "those variants aren't on the product in Shopify any more" }
    const isOff = (v: V) => (live ? !v.availableForSale : v.inventoryPolicy !== "CONTINUE")
    const todo = list.filter(isOff)
    const changed = todo.map((v) => ({ id: v.id, title: v.title, tracked: v.inventoryItem.tracked }))
    if (!todo.length) return { ok: true, live, title: p.title, handle: p.handle, changed }
    if (live) {
      const room = await feedRoom(store, productId, "settings", "hard")
      if (!room.ok) return { ok: false, why: "room", error: room.error }
    }
    // "Track quantity" as it was; not known = like the product's other variants
    const other = p.variants.nodes.find((v) => !variants.some((x) => x.id === v.id))?.inventoryItem.tracked ?? false
    const back = await changeAndRead(store, gid, todo.map((v) => ({ id: v.id, policy: "CONTINUE", tracked: variants.find((x) => x.id === v.id)?.tracked ?? other })))
    const off = (back?.variants.nodes || []).filter((v) => todo.some((t) => t.id === v.id) && isOff(v))
    if (off.length) return { ok: false, why: "stuck", error: `Shopify still shows ${names(off)} as sold out` }
    if (live) await logFeedChange({ store, product_id: productId, title: p.title, kind: "settings", old_value: "sold out", new_value: `on sale: ${names(todo)}`, reason }, by)
    return { ok: true, live, title: p.title, handle: p.handle, changed }
  } catch (e) { return switchError(e) }
}
const switchError = (e: unknown): Switched => ({ ok: false, why: /not found in Shopify/.test(msgOf(e)) ? "gone" : "error", error: msgOf(e) })

// Undo in Shopify what applyFix changed. A product only goes back while it is still a draft (someone may have changed it
// since); variants get their own policy and tracking back and are read back.
export async function undoFix(it: SupplierIssue, st: FixState): Promise<{ ok: true; what: string } | { ok: false; error: string }> {
  const u = st.applied?.undo
  if (!u || !it.product_id) return { ok: true, what: "" }
  const gid = `gid://shopify/Product/${it.product_id}`
  const reason = `USAdrop issue #${it.id}: offline undone by Keano`
  try {
    // (u.title: approved on 23 Dec 2026 when only the title changed)
    const page = u.listing || (u.title && { title: u.title, ...(u.title.seo ? { seoTitle: { from: u.title.seo, to: u.title.to } } : {}) })
    if (page) return await undoListing(it.store, it.product_id, page, `USAdrop issue #${it.id}: old page back, by Keano`)
    if (u.product?.from) {
      const p = await readProduct(it.store, gid)
      if (p.status !== "DRAFT") return { ok: true, what: `Not changed: it is ${p.status.toLowerCase()} in Shopify now` }
      const room = await feedRoom(it.store, it.product_id, "publish", "hard")
      if (!room.ok) return { ok: false, error: room.error }
      await setStatus(it.store, gid, u.product.from)
      // Live again = every sales channel and every catalog (owner, 17 Dec 2026)
      if (u.product.from === "ACTIVE") await publishEverywhere(it.store, gid, false)
      const back = await readProduct(it.store, gid)
      if (back.status !== u.product.from) return { ok: false, error: `Shopify says ${back.status.toLowerCase()} after putting it back` }
      await logFeedChange({ store: it.store, product_id: it.product_id, title: p.title, kind: "publish", old_value: "DRAFT", new_value: u.product.from, reason })
      return { ok: true, what: `Back to ${u.product.from.toLowerCase()} in Shopify (read back)` }
    }
    if (u.variants?.length) {
      const room = await feedRoom(it.store, it.product_id, "publish", "hard")
      if (!room.ok) return { ok: false, error: room.error }
      await setVariants(it.store, gid, u.variants.map((v) => ({ id: v.id, policy: v.policy, tracked: v.tracked })))
      const back = await readProduct(it.store, gid)
      const off = back.variants.nodes.filter((v) => u.variants!.some((x) => x.id === v.id) && !v.availableForSale)
      if (off.length) return { ok: false, error: `Shopify still shows ${off.map((v) => v.title).join(", ")} as sold out` }
      await logFeedChange({ store: it.store, product_id: it.product_id, title: back.title, kind: "publish", old_value: "sold out", new_value: `on sale: ${u.variants.map((v) => v.title).join(", ")}`, reason })
      return { ok: true, what: `Back on sale in Shopify (read back): ${u.variants.map((v) => v.title).join(", ")}` }
    }
    return { ok: true, what: "" }
  } catch (e) {
    return { ok: false, error: msgOf(e) }
  }
}

// Size chart with Keano's size match (our size → the supplier's; "" = no supplier size)
async function applyChart(it: SupplierIssue, gid: string, mapping: Record<string, string>): Promise<Result> {
  const picked = Object.entries(mapping).filter(([, s]) => s)
  if (picked.length < 2) return { error: "pick the supplier's size for at least 2 of our sizes" }
  if (!process.env.ANTHROPIC_API_KEY) return { error: "ANTHROPIC_API_KEY is not set" }
  const p = await readProduct(it.store, gid)
  const sizeOpt = p.options.find((o) => SIZE.test(o.name.trim()))
  if (!sizeOpt) return { error: "the product has no size option" }
  const ours = sizeOpt.values
  const gone = picked.filter(([o]) => !ours.includes(o)).map(([o]) => o)
  if (gone.length) return { error: `not a size on the product any more: ${gone.join(", ")}` }
  const db = getServiceClient()
  const client = new Anthropic()
  const photos = (it.photos || []).filter((x) => x.by === "USAdrop" && x.kind !== "alternative" && x.kind !== "rejected")
  let read: Read | null = null
  for (const ph of [...photos].reverse()) {
    const { data: s } = await db.storage.from("supplier-issues").createSignedUrl(ph.path, 600)
    if (s?.signedUrl) read = await readChart(client, s.signedUrl)
    if (read) break
  }
  if (!read) return { error: "no readable supplier size chart in USAdrop's photos" }
  const lab = (s: string) => s.trim().toUpperCase().replace(/^XXL$/, "2XL").replace(/^XXXL$/, "3XL")
  const rowOf = (sup: string) => read!.rows.find((r) => lab(r[0]) === lab(sup))
  const lost = picked.filter(([, s]) => !rowOf(s)).map(([, s]) => s)
  if (lost.length) return { error: `the supplier's chart now reads ${read.rows.map((r) => r[0]).join(", ")}: ${lost.join(", ")} isn't in it, pick again` }
  const chart = validate({ found: true, columns: read.columns, rows: picked.map(([o, s]) => [o, ...rowOf(s)!.slice(1)]) }, ours)
  if (!chart) return { error: "the supplier's chart has values that aren't plain numbers" }
  const where = await writeSupplierChart(it.store, gid, p.handle, p.title, chart)
  const ship = chart.rows.map((r) => `${r[0]} = ${mapping[r[0]]}`).join(", ")
  const none = ours.filter((o) => !mapping[o])
  const shown = where === "metaobject" || useMetafield(it.store)
  // Same wording as the automatic copy, so that job sees it as done and USAdrop ships by the mapping
  await addMessage(it, `Size chart ${shown ? "updated to" : "saved from"} your chart (${chart.columns.join(", ")}, cm). Ship by this size mapping from now on: ${ship}.${none.length ? ` We have no supplier size for ${none.join(", ")}.` : ""}`)
  return { applied: { at: nowIso(), what: `Supplier chart ${shown ? "on the store" : "saved on the product, not shown yet (theme access missing)"}: ${ship}${none.length ? `; no supplier size for ${none.join(", ")}` : ""}` } }
}
