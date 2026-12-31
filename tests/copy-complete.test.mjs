// A bestseller copy is right before it goes live (31 Dec 2026): no colour or size the supplier is out of, a photo per
// colour and the original's size chart, or the result says what is missing. The real code with a small fake shop; made-up
// data only, nothing goes over the network. Run: npm test
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"
import { keepVariants, soldOut } from "../src/lib/copy-rules.ts"

const CC = "Carter & Collins", HD = "Helen Downey"
let shop, todo, sizesRenamed, sent
fake("@/lib/shopify-sessions", { getShopifyToken: async () => "x" })
fake("@/lib/size-todo", { sizeTodoFor: () => todo })
fake("@/lib/size-check", { foundSizes: async () => ({}), foundTodo: () => null })
fake("@/lib/product-apply", { findProductIds: async () => ["77"] })
fake("@/lib/higgsfield", { newAngles: async () => ({ photos: [], errors: [] }), higgsfieldConfigured: () => false, isNoCredits: () => false })
fake("@/lib/openai-images", { newAnglesOpenAI: async () => ({ photos: [], errors: [] }), openaiImagesConfigured: () => false })
fake("@/lib/gmc-health", { shopify: async (_s, path, init) => {
  if (!init) return { product: shop.original }
  assert.equal(path, "products/99/images.json")
  if (shop.noPhotos) throw new Error("Shopify 422")
  shop.media.push(init.body.image.src)
}, shopifyGql: async () => ({}), feedRoom: async () => ({ ok: true }), logFeedChange: async () => {}, isGoogleStore: () => true })
// The draft as Shopify makes it: the first 20 photos, no photo on a variant, the sizes renamed as asked
fake("@/lib/listing-workflow", {
  generateListing: async (src) => { sent.listing = structuredClone(src); return { title: "Long Winter Coat" } }, checkPhotos: async () => "photos: ready", adminUrl: () => "https://shop.test/99",
  createDraftInShopify: async ({ before, price }) => {
    sent.draft = { price, base: before.price }
    shop.media = before.images.slice(0, 20)
    shop.copy = before.variants.map((v, i) => ({ id: `n${i}`, options: before.options.map((o, k) => ({ name: o.name, value: sizesRenamed && o.name === "Size" ? sizesRenamed[v.options[k]] || v.options[k] : v.options[k] })), photo: null }))
    return { id: "gid://shopify/Product/99", handle: "long-winter-coat", sizes: sizesRenamed ? { option: "Size", map: sizesRenamed } : null }
  },
})
globalThis.fetch = async (_u, init) => {
  const { query: q, variables: v } = JSON.parse(init.body)
  const id = String(v.id || "").split("/").pop()
  const fields = (h) => (shop.charts[h] ? { fields: Object.entries(shop.charts[h]).map(([key, value]) => ({ key, value })) } : null)
  const ok = { userErrors: [] }
  if (shop.fail && q.includes(shop.fail)) return Response.json({ errors: [{ message: "busy" }] }, { status: 500 })
  if (q.includes("productVariantsBulkUpdate")) { for (const x of v.variants) shop.copy.find((c) => c.id === x.id).photo = x.mediaId; return Response.json({ data: { productVariantsBulkUpdate: ok } }) }
  if (q.includes("mediaContentType")) return Response.json({ data: { product: { media: { nodes: shop.media.map((s) => ({ id: s, mediaContentType: "IMAGE" })) }, variants: { nodes: shop.copy.map((c) => ({ id: c.id, selectedOptions: c.options, media: { nodes: c.photo ? [{ id: c.photo }] : [] } })) } } } })
  if (q.includes("metafieldsSet")) { for (const m of v.m) shop.meta[`${m.ownerId.split("/").pop()}.${m.key}`] = m.value; return Response.json({ data: { metafieldsSet: ok } }) }
  if (q.includes("metaobjectUpsert") && shop.reserved) return Response.json({ data: { metaobjectUpsert: { userErrors: [{ message: "Type is reserved for use by another application" }] } } })
  if (q.includes("productSet(")) { sent.input = v.input; return Response.json({ data: { productSet: { product: { id: "gid://shopify/Product/99", handle: "h" }, userErrors: [] } } }) }
  if (q.includes("metaobjectUpsert")) { shop.charts[v.h.handle] = Object.fromEntries(v.m.fields.map((f) => [f.key, f.value])); return Response.json({ data: { metaobjectUpsert: ok } }) }
  if (q.includes("fieldDefinitions")) return Response.json({ data: { metaobjectDefinitionByType: { fieldDefinitions: ["title", "unit", "columns", "rows", "advice", "products"].map((key) => ({ key, name: key, required: false })) } } })
  if (q.includes("metaobjectDefinitionByType") && !q.includes("product(")) return Response.json({ data: { metaobjectDefinitionByType: { id: "d" } } })
  if (q.includes("metaobjectByHandle")) return Response.json({ data: { metaobjectByHandle: fields(v.h.handle) } })
  if (q.includes("product(id: $id) { handle")) return Response.json({ data: { metaobjectDefinitionByType: shop.unseen ? null : { id: "d" }, product: { handle: id === "77" ? "wool-coat" : "long-winter-coat", hd: shop.meta[`${id}.hd_size_chart`] ? { value: shop.meta[`${id}.hd_size_chart`] } : null, sup: shop.meta[`${id}.supplier_size_chart`] ? { value: shop.meta[`${id}.supplier_size_chart`] } : null } } })
  throw new Error(`fake shop: ${q.slice(0, 80)}`)
}

const COLOURS = ["Red", "Blue"], SIZES = ["S", "M"]
const chart = (rows) => ({ title: "Wool Coat", unit: "cm", columns: '["Chest","Length"]', rows, advice: JSON.stringify({ type: "root", children: [{ type: "paragraph", children: [{ type: "text", value: "Measured flat." }] }] }), products: '["gid://shopify/Product/77"]' })
// Every colour has its own photo: Red the 2nd, Blue the last of `photos`
function original({ photos = 4, sizes = SIZES, off = [] } = {}) {
  const images = Array.from({ length: photos }, (_, i) => ({ id: 500 + i, src: `https://cdn.test/${i}.jpg` }))
  const variants = COLOURS.flatMap((c) => sizes.map((s) => ({ c, s }))).map(({ c, s }, i) => ({
    id: 700 + i, title: `${c} / ${s}`, price: "59.95", sku: "", option1: c, option2: s, option3: null, image_id: c === "Red" ? 501 : 500 + photos - 1,
    ...(off.includes(`${c} / ${s}`) ? { inventory_policy: "deny", inventory_management: "shopify", inventory_quantity: 0 } : { inventory_policy: "continue", inventory_management: "shopify", inventory_quantity: 0 }),
  }))
  return { title: "Wool Coat", body_html: "", vendor: "x", product_type: "Coat", tags: "", images, options: [{ name: "Colour", values: COLOURS }, { name: "Size", values: sizes }], variants }
}
beforeEach(() => {
  todo = null; sizesRenamed = null; sent = {}
  shop = { original: original(), charts: { "wool-coat": chart("S (UK 8/10)|90|60\nM (UK 10/12)|94|62") }, meta: {}, media: [], copy: [] }
  fakeDb({ price_changes: [] })
})
const copy = async (store = CC) => (await import("../src/lib/product-duplicate.ts")).createBestsellerDuplicate(store, "Wool Coat", 79.95)
const photos = () => shop.copy.map((c) => [c.options.map((o) => o.value).join(" / "), c.photo])
const NOTHING = "no new angles: no Higgsfield credits and OpenAI isn't connected"

test("everything there: each colour its photo, the same size chart with its note, and no remark", async () => {
  const r = await copy()
  assert.deepEqual(photos(), [["Red / S", "https://cdn.test/1.jpg"], ["Red / M", "https://cdn.test/1.jpg"], ["Blue / S", "https://cdn.test/3.jpg"], ["Blue / M", "https://cdn.test/3.jpg"]])
  const own = shop.charts["wool-coat"]
  assert.deepEqual(shop.charts["long-winter-coat"], { ...own, title: "Long Winter Coat", products: '["gid://shopify/Product/99"]' })
  assert.deepEqual([r.aiNote, r.aiPhotos], [NOTHING, 0])
})

test("what is sold out on the original stays off the copy, by name", async () => {
  shop.original = original({ off: ["Blue / S", "Blue / M", "Red / M"] })
  shop.original.variants[0].price = "64.95" // the cheapest was sold out: the price goes by what is copied
  const r = await copy()
  assert.deepEqual(sent.listing.options, [{ name: "Colour", values: ["Red"] }, { name: "Size", values: ["S"] }])
  assert.deepEqual([sent.listing.variants.map((v) => v.title), sent.draft], [["Red / S"], { price: 79.95, base: 64.95 }])
  assert.match(r.aiNote, /left out, sold out on the original: Blue, M \(not added to the copy by itself/)
  shop.original = original({ off: ["Red / S"] })
  assert.match((await copy()).aiNote, /left out, sold out on the original: Red \/ S \(/)
  assert.deepEqual(photos().map((x) => x[0]), ["Red / M", "Blue / S", "Blue / M"])
})

test("everything sold out: no copy at all, and no listing is written", async () => {
  shop.original = original({ off: ["Red / S", "Red / M", "Blue / S", "Blue / M"] })
  await assert.rejects(copy(), /Not copied: every colour and size of the original is sold out/)
  assert.deepEqual(sent, {})
})

test("sold out = counted, stops at 0, and none left; anything else is for sale", () => {
  const v = { inventory_policy: "deny", inventory_management: "shopify", inventory_quantity: 0 }
  assert.deepEqual([v, { ...v, inventory_quantity: -2 }, { ...v, inventory_quantity: 3 }, { ...v, inventory_policy: "continue" }, { ...v, inventory_management: null }].map(soldOut), [true, true, false, false, false])
  // Nothing sold out: nothing changes
  const options = [{ name: "Size", values: ["S", "M"] }], variants = [{ options: ["S"] }, { options: ["M"] }]
  assert.deepEqual(keepVariants(options, variants, [true, true]), { options, variants, names: [] })
})

test("a colour whose photo comes after the first 20 gets it too; when that fails the result says so", async () => {
  shop.original = original({ photos: 25 })
  assert.equal((await copy()).aiNote, NOTHING)
  assert.equal(shop.media.length, 21)
  assert.deepEqual(photos().map((x) => x[1]), ["https://cdn.test/1.jpg", "https://cdn.test/1.jpg", "https://cdn.test/24.jpg", "https://cdn.test/24.jpg"])
  shop.noPhotos = true
  const r = await copy()
  assert.match(r.aiNote, /2 of 4 variants have no photo of their own colour: set it in Shopify \(Blue: adding to Shopify failed \(Shopify 422\)\)/)
  assert.deepEqual(photos().map((x) => x[1]), ["https://cdn.test/1.jpg", "https://cdn.test/1.jpg", null, null])
  // Linking itself refused
  shop.noPhotos = false; shop.fail = "productVariantsBulkUpdate"
  assert.match((await copy()).aiNote, /4 of 4 variants have no photo of their own colour.*busy/)
  // The original has none per colour either: nothing to say
  shop.fail = null
  for (const v of shop.original.variants) v.image_id = null
  assert.equal((await copy()).aiNote, NOTHING)
})

test("photos per variant without a colour option follow the size names the copy got", async () => {
  shop.original = original({ sizes: ["S", "XXL"] })
  shop.original.options[0].name = "Pattern"
  sizesRenamed = { XXL: "2XL" }
  await copy()
  assert.deepEqual(photos()[3], ["Blue / 2XL", "https://cdn.test/3.jpg"])
})

test("the chart rows go with the sizes: a wrong number put right, a letter renamed", async () => {
  // AU 3 was really AU 5 and AU 5 really AU 7: 22 cm stays with the size it was measured for
  todo = { kind: "numbers", optional: false, map: { "AU 3": "AU 5", "AU 5": "AU 7" } }
  shop.original = original({ sizes: ["AU 3", "AU 5"] })
  shop.charts = {}; shop.meta["77.hd_size_chart"] = JSON.stringify({ unit: "cm", columns: ["Foot length"], rows: [{ size: "AU 3", values: ["22"] }, { size: "AU 5", values: ["24"] }] })
  assert.equal((await copy(HD)).aiNote, NOTHING)
  assert.deepEqual(JSON.parse(shop.meta["99.hd_size_chart"]).rows, [{ size: "AU 5", values: ["22"] }, { size: "AU 7", values: ["24"] }])
  // The chart's own number stays with a renamed letter
  todo = null; sizesRenamed = { XXL: "2XL" }
  shop.original = original({ sizes: ["S", "XXL"] })
  shop.charts = { "wool-coat": chart("S (UK 8/10)|90|60\nXXL (UK 18/20)|110|66") }
  assert.equal((await copy()).aiNote, NOTHING)
  assert.equal(shop.charts["long-winter-coat"].rows, "S (UK 8/10)|90|60\n2XL (UK 18/20)|110|66")
  // A row that fits no size of the copy is said, not guessed
  shop.charts["wool-coat"].rows = "S|90|60\nOne|110|66"
  assert.match((await copy()).aiNote, /size chart copied, but its row One matches no size of the copy: check it/)
})

test("the supplier's chart is what the shop shows, so that one is copied", async () => {
  shop.meta["77.supplier_size_chart"] = JSON.stringify({ unit: "cm", columns: ["Chest"], rows: [{ size: "S (UK 8/10)", values: ["88"] }, { size: "M (UK 10/12)", values: ["92"] }] })
  assert.equal((await copy()).aiNote, NOTHING)
  assert.equal(shop.charts["long-winter-coat"].rows, "S (UK 8/10)|88\nM (UK 10/12)|92")
  // A store whose charts belong to another app: it goes on the product, where the original has it
  shop.reserved = true
  assert.equal((await copy("Susan & Allen")).aiNote, NOTHING)
  assert.deepEqual(JSON.parse(shop.meta["99.supplier_size_chart"]).rows.map((r) => r.values), [["88"], ["92"]])
})

test("a new draft tells which size names it changed, so a chart and photos can follow", async () => {
  const { createDraftInShopify } = await import("../src/lib/listing-workflow.ts") // the real one
  const v = (s) => ({ title: s, price: "59.95", sku: "", options: [s] })
  const before = { url: "", title: "Wool Coat", description: "", bodyHtml: "", vendor: "x", productType: "Coat", tags: [], images: Array.from({ length: 25 }, (_, i) => `https://cdn.test/${i}.jpg`), options: [{ name: "Size", values: ["S", "XXL"] }], variants: [v("S"), v("XXL")], price: 59.95 }
  const after = { title: "Long Winter Coat", description: "", bullets: [], features: [], fileNames: [] }
  const d = await createDraftInShopify({ store: CC, before, after, price: 79.95 })
  assert.deepEqual([d.sizes, d.handle, sent.input.files.length], [{ option: "Size", map: { XXL: "2XL" } }, "h", 20])
  const right = await createDraftInShopify({ store: CC, before: { ...before, options: [{ name: "Size", values: ["S", "2XL"] }], variants: [v("S"), v("2XL")] }, after, price: 79.95 })
  assert.equal(right.sizes, null)
})

test("no chart on the copy is always said: none on the original, not visible, or Shopify refuses", async () => {
  shop.charts = {}
  assert.match((await copy()).aiNote, /no size chart: the original shows none/)
  shop.unseen = true
  assert.match((await copy()).aiNote, /no size chart copied: the dashboard can't see this store's size charts/)
  shop.unseen = false; shop.charts["wool-coat"] = chart("S|90|60"); shop.fail = "metaobjectUpsert"
  assert.match((await copy()).aiNote, /no size chart copied: Shopify 500/)
  // No sizes, no chart needed
  shop.fail = null
  shop.original.options = [{ name: "Colour", values: COLOURS }]
  shop.original.variants = shop.original.variants.filter((v) => v.option2 === "S").map((v) => ({ ...v, option2: null }))
  assert.equal((await copy()).aiNote, NOTHING)
})
