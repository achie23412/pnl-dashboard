// Approved product fixes from USAdrop Issues, applied in Shopify at once and read back (owner, 17 Dec 2026: "are these
// pushed? do it automatic"). Server only. What it can do:
//  - "pause", whole product: status DRAFT. Undo: back to the status it had (only while it is still a draft).
//  - "pause", only the variants named in the issue, and "remove-size:X" (that size in every colour): each variant
//    tracks inventory (0 available) and doesn't sell when out of stock, so it shows sold out on the store and out of
//    stock in the feed (stopSelling: a stock number left in Shopify goes to 0). Undo: its own policy and tracking back.
//    A variant that still reads "available" after the change is put back and reported, never left half done.
//  - "size-chart" with Keano's size match: the supplier's chart that the page shows (numbers copied from USAdrop's photo,
//    never estimated) is written like the automatic copy (issue-size-chart.ts); USAdrop gets the size mapping.
//  - "material-title": the new title, description, key features and URL without materials that Keano approved, and with
//    them Google's search text and the photo texts (listing-apply.ts). Undo: every part that is still the way we wrote it
//    goes back.
// Offline / back online and page changes check and log the Google feed limit (15% target / 20% max) like the rest.
import { gql } from "./variant-images"
import { feedRoom, logFeedChange } from "./gmc-health"
import { publishEverywhere } from "./product-settings"
import { SIZE } from "./size-chart"
import { putChart, readPhotos, reader, saveIssue } from "./issue-size-chart"
import { chartPhotos, chartRead, rowName } from "./issue-chart"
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
    const room = await feedRoom(it.store, it.product_id, "draft", "hard")
    if (!room.ok) return { error: room.error }
    const stop = await stopSelling(it.store, gid, todo)
    if (!stop.ok) return { error: stop.error }
    // Its counted stock is 0 now: with its own "don't sell when out of stock" back it would stay sold out after Undo
    const undo = todo.map((v) => ({ id: v.id, title: v.title, policy: stop.zeroed.includes(v.id) && v.inventoryItem.tracked ? "CONTINUE" : v.inventoryPolicy, tracked: v.inventoryItem.tracked }))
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
    const stop = await stopSelling(store, gid, todo)
    if (!stop.ok) return stop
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
      if (failed && !isSet(p, vs)) throw failed
      return p
    } catch (e) {
      if (e === failed) throw e
      await pause()
    }
  }
  if (failed) throw failed
  return null
}
const READ_AGAIN_MS = process.env.NODE_ENV === "production" ? 1500 : 1
const pause = () => new Promise((r) => setTimeout(r, READ_AGAIN_MS))
const isSet = (p: P, vs: Parameters<typeof setVariants>[2]) => vs.every((v) => p.variants.nodes.some((x) => x.id === v.id && x.inventoryPolicy === v.policy && x.inventoryItem.tracked === v.tracked))

// ---- Really sold out: the one step of applyFix, takeOffline and switchOff ----
// 31 Dec 2026: two sizes went back on sale ("Shopify still sells ..."). "Track quantity" + "don't sell when out of stock"
// only works at 0 in stock, and 127 of the 265 live products of Walsh & Farley still have the 999 of the first import.
// So a stock number above 0 is set to 0 at every location. The app needs the permission write_inventory for that; the
// stock is only read when a variant keeps selling, so all other products need no extra permission.
type Level = { variant: string; item: string; location: string; available: number }
type Stock = { variant: string; above: number; levels: Level[] } // above = in stock (what counts below 0 left out)
const Q_STOCK = `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id inventoryItem { id
  inventoryLevels(first: 20) { nodes { location { id } quantities(names: ["available"]) { quantity } } } } } } }`
const DENIED = /access denied|access_denied/i
// Shopify's own words, out of its JSON answer
const said = (e: unknown) => { const m = e instanceof Error ? e.message : String(e); return (m.match(/"message":"((?:[^"\\]|\\.)+)"/)?.[1] || m).slice(0, 200).replace(/\.$/, "") }

async function readStock(store: string, ids: string[]): Promise<Stock[]> {
  const out: Stock[] = []
  for (let i = 0; i < ids.length; i += 10) {
    const some = { ids: ids.slice(i, i + 10) }
    try {
      type N = { id: string; inventoryItem: { id: string; inventoryLevels: { nodes: { location: { id: string }; quantities: { quantity: number }[] }[] } } } | null
      for (const n of (await gql(store, Q_STOCK, some)).nodes as N[]) {
        if (!n?.id) continue
        const levels = n.inventoryItem.inventoryLevels.nodes.map((l) => ({ variant: n.id, item: n.inventoryItem.id, location: l.location.id, available: l.quantities[0]?.quantity ?? 0 }))
        out.push({ variant: n.id, above: levels.reduce((t, l) => t + Math.max(0, l.available), 0), levels })
      }
    } catch (e) {
      if (!DENIED.test(msgOf(e))) throw e
      // The app may not see the locations: the total comes with the products
      const d = await gql(store, `query($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { id inventoryQuantity } } }`, some)
      for (const n of d.nodes as ({ id: string; inventoryQuantity: number | null } | null)[]) {
        if (!n?.id) continue
        if (n.inventoryQuantity == null) throw e
        out.push({ variant: n.id, above: Math.max(0, n.inventoryQuantity), levels: [] })
      }
    }
  }
  return out
}

// from = the number we read: when it changed meanwhile (a sale), Shopify refuses and it is read again
async function setStock(store: string, list: { item: string; location: string; from: number; to: number }[]) {
  const d = await gql(store, `mutation($input: InventorySetQuantitiesInput!, $idempotencyKey: String!) { inventorySetQuantities(input: $input) @idempotent(key: $idempotencyKey) { userErrors { field message } } }`,
    { input: { name: "available", reason: "correction", quantities: list.map((x) => ({ inventoryItemId: x.item, locationId: x.location, quantity: x.to, changeFromQuantity: x.from })) }, idempotencyKey: crypto.randomUUID() })
  const errs = (d.inventorySetQuantities?.userErrors || []) as { message: string }[]
  if (errs.length) throw new Error(errs.map((e) => e.message).join("; "))
}

// zeroed = the variants whose stock number went to 0. unreadIsDone: Shopify took the change but the product can't be read
// at all after it = done (switchOff, as before; not when we know that it has a stock number we may not change)
async function stopSelling(store: string, gid: string, todo: V[], unreadIsDone = false): Promise<{ ok: true; zeroed: string[] } | { ok: false; error: string }> {
  const sells = (p: P) => p.variants.nodes.filter((v) => v.availableForSale && todo.some((t) => t.id === v.id))
  const want = todo.map((v) => ({ id: v.id, policy: "DENY", tracked: true }))
  // No answer and nothing to read: it can have been done, so it goes on below and ends sold out or put back (switchOff
  // keeps its own note, and its next run looks: stock-memory.ts). Readable and not changed = Shopify's own error
  const back = await changeAndRead(store, gid, want).catch(async (e) => {
    const p = unreadIsDone ? null : await readProduct(store, gid).catch(() => null)
    if (unreadIsDone || (p && !isSet(p, want))) throw e
    return p
  })
  let still = back ? sells(back) : todo, seen = !!back
  let high: Stock[] = [], stockRead = false, denied = false, refused = "", noAnswer = ""
  const zeroed: Record<string, Level> = {}
  for (let i = 0; i < 3 && still.length && !denied; i++) {
    try {
      const stock = await readStock(store, still.map((v) => v.id))
      stockRead = true; refused = ""
      const now = stock.filter((s) => s.above > 0)
      if (now.length) {
        high = now
        const levels = now.flatMap((s) => s.levels.filter((l) => l.available > 0))
        if (now.some((s) => !s.levels.length)) { denied = true; break }
        for (const l of levels) zeroed[`${l.item} ${l.location}`] = l // before the change: no answer can still mean it was done
        await setStock(store, levels.map((l) => ({ ...l, from: l.available, to: 0 }))).catch((e) => { refused = said(e); denied = DENIED.test(msgOf(e)) })
        if (denied) break
      }
    } catch (e) { noAnswer = said(e); denied = DENIED.test(msgOf(e)); if (denied) break }
    await pause() // Shopify can need a moment
    const p = await readProduct(store, gid).catch((e) => { noAnswer = said(e); return null })
    if (p) { still = sells(p); seen = true }
  }
  if (!still.length || (unreadIsDone && !seen && !denied && !refused)) return { ok: true, zeroed: Array.from(new Set(Object.values(zeroed).map((l) => l.variant))) }
  const title = (id: string) => todo.find((t) => t.id === id)?.title || id
  const left = high.every((s) => todo.some((t) => t.id === s.variant && !t.inventoryItem.tracked)) ? " (a number left from the import)" : ""
  const has = high.length ? `Shopify has ${Array.from(new Set(high.map((s) => s.above))).map((n) => `${n} in stock for ${high.filter((s) => s.above === n).map((s) => title(s.variant)).join(", ")}`).join(" and ")}${left}` : ""
  const cleared = high.filter((s) => still.some((v) => v.id === s.variant)) // another size can have had the number
  const keeps = `Shopify still sells ${names(still)} after the change`
  const why = denied ? `${has || keeps} and our app may not ${has ? "change" : "read"} stock yet: it needs the permission write_inventory in this store`
    : refused ? `${has} and didn't let us set it to 0: ${refused}`
    : !seen ? `Shopify couldn't be read after the change (${noAnswer}), so it isn't sure that ${names(still)} is sold out`
    : cleared.length ? `${keeps}, also after we set its stock number from ${Array.from(new Set(cleared.map((s) => s.above))).join(" and ")} to 0`
    : stockRead ? `${keeps}, with nothing in stock` : `${keeps} and its stock couldn't be read: ${noAnswer}`
  return { ok: false, error: `${why}. ${await putBack(store, gid, todo, Object.values(zeroed))}` }
}

// Everything as it was: the stock numbers first (while Shopify still counts them), then the settings, read back
async function putBack(store: string, gid: string, was: V[], zeroed: Level[]): Promise<string> {
  const thrice = async (run: () => Promise<void>) => { for (let i = 0; ; i++) try { return await run() } catch (e) { if (i > 1) throw e; await pause() } }
  const bad: string[] = []
  let read = true
  // Only where it is 0 now: Shopify refused our change, or someone changed the number meanwhile = theirs stays
  const gone = async () => {
    const levels = (await readStock(store, Array.from(new Set(zeroed.map((l) => l.variant))))).flatMap((s) => s.levels)
    return zeroed.filter((z) => levels.some((l) => l.item === z.item && l.location === z.location && l.available === 0))
  }
  if (zeroed.length) await thrice(async () => {
    const list = await gone()
    if (!list.length) return
    await setStock(store, list.map((l) => ({ ...l, from: 0, to: l.available })))
    if ((await gone()).length) throw new Error("Shopify still shows 0")
  }).catch((e) => { bad.push(`stock number, it was ${Array.from(new Set(zeroed.map((l) => l.available))).join(" and ")}: ${said(e)}`) })
  const own = was.map((v) => ({ id: v.id, policy: v.inventoryPolicy, tracked: v.inventoryItem.tracked }))
  await thrice(async () => {
    const p = await changeAndRead(store, gid, own)
    read = !!p
    if (p && !isSet(p, own)) throw new Error("Shopify still shows the changed setting")
  }).catch((e) => { bad.push(`"Continue selling" and "Track quantity": ${said(e)}`) })
  return bad.length ? `Putting it back failed too (${bad.join("; ")}). Check ${names(was)} in Shopify by hand.` : `Put back as it was${read ? "" : " (Shopify took it, not read back)"}.`
}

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
    const stop = await stopSelling(store, gid, todo, true)
    if (!stop.ok) return { ok: false, why: "stuck", error: stop.error }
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

// Size chart with Keano's size match (our size → the supplier's row; "" = none). The chart the page shows; an issue from
// before 30 Dec 2026 has no saved reading: read from the photo now.
async function applyChart(it: SupplierIssue, gid: string, mapping: Record<string, string>): Promise<Result> {
  const picked = Object.entries(mapping).filter(([, s]) => s)
  if (picked.length < 2) return { error: "pick the supplier's size for at least 2 of our sizes" }
  const p = await readProduct(it.store, gid)
  const ours = p.options.find((o) => SIZE.test(o.name.trim()))?.values
  if (!ours) return { error: "the product has no size option" }
  const gone = picked.filter(([o]) => !ours.includes(o)).map(([o]) => o)
  if (gone.length) return { error: `not a size on the product any more: ${gone.join(", ")}` }
  const saved = chartRead(it)
  if (!saved && !process.env.ANTHROPIC_API_KEY) return { error: "ANTHROPIC_API_KEY is not set" }
  const read = saved || await readPhotos(reader(), chartPhotos(it), p.title)
  if (!read) return { error: "no readable supplier size chart in USAdrop's photos" }
  const names = read.rows.map((_, i) => rowName(read, i))
  const lost = picked.filter(([, s]) => !names.includes(s)).map(([, s]) => s)
  if (lost.length) return { error: `the supplier's chart now reads ${names.join(", ")}: ${lost.join(", ")} isn't in it, pick again` }
  const r = await putChart(it, { gid, handle: p.handle, title: p.title }, read, ours, Object.fromEntries(picked))
  if ("error" in r) return r
  // Same wording as the automatic copy, so that job sees it as done and USAdrop ships by the mapping
  await saveIssue(it.id, { text: r.text, status: r.status })
  return { applied: { at: nowIso(), what: r.what } }
}
