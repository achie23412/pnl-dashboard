// The row "this bestseller was copied" stops a second copy later: it is tried twice, and when it still isn't saved the
// result says so (audit, 22 Dec 2026). Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

let made = 0
fake("@/lib/size-todo", { sizeTodoFor: () => null })
fake("@/lib/size-check", { foundSizes: async () => [], foundTodo: () => null })
fake("@/lib/gmc-health", { shopify: async () => ({ product: { title: "Wool Coat", body_html: "", vendor: "x", product_type: "Coat", tags: "", images: [], options: [], variants: [{ title: "M", price: "39.95", sku: "", option1: "M" }] } }) })
fake("@/lib/product-apply", { findProductIds: async () => ["77"] })
fake("@/lib/listing-workflow", { generateListing: async () => ({ title: "Long Winter Coat" }), createDraftInShopify: async () => { made++; return { id: "gid://shopify/Product/99" } }, checkPhotos: async () => "", adminUrl: () => "https://shop.test/99" })
fake("@/lib/higgsfield", { newAngles: async () => ({ photos: [], errors: [] }), higgsfieldConfigured: () => false, isNoCredits: () => false })
fake("@/lib/openai-images", { newAnglesOpenAI: async () => ({ photos: [], errors: [] }), openaiImagesConfigured: () => false })
const copy = async (failures) => {
  const db = fakeDb({ price_changes: [] })
  let tries = 0
  db.fail = (t, a) => (t === "price_changes" && a === "insert" && tries++ < failures ? "database busy" : null)
  made = 0
  const { createBestsellerDuplicate } = await import("../src/lib/product-duplicate.ts")
  const out = await createBestsellerDuplicate("Carter & Collins", "Wool Coat", 49.95)
  return { out, saved: db.tables.price_changes, tries }
}

test("saved at once, or at the second try: one row and no remark", async () => {
  for (const failures of [0, 1]) {
    const { out, saved, tries } = await copy(failures)
    assert.equal(tries, failures + 1)
    assert.deepEqual(saved.map((r) => [r.product_name, r.rule, r.status, r.new_price]), [["Wool Coat", "duplicate", "duplicated", 49.95]])
    assert.doesNotMatch(out.aiNote, /not saved/)
    assert.equal(made, 1)
  }
})

test("not saved twice: the copy is there and the result says it isn't in the list", async () => {
  const { out, saved, tries } = await copy(9)
  assert.equal(tries, 2)
  assert.deepEqual(saved, [])
  assert.equal(made, 1)
  assert.match(out.aiNote, /copy made, but not saved in the list \(database busy\)/)
})
