// USAdrop Issues: a "Material / quality" issue gives a new product title that names no material, and Approve changes it in
// Shopify (owner, 23 Dec 2026: "this issue should then change the product title that it mentions non materials").
// Made-up issues, a Shopify in memory and a made-up Claude answer; nothing goes over the network.
// Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const C = "Carter & Collins", OLD = "Men's Faux Leather Look Sherpa-Lined Jacket – Stand Collar Zip Front"
const GOOD = "Men's Vintage Zip Up Jacket – Stand Collar Ribbed Cuffs Side Pockets Casual Winter"
const shop = { product: null, writes: [], ignore: false }
const room = { ok: true }, logged = []
fake("@/lib/variant-images", {
  gql: async (_store, q, v) => {
    if (/productUpdate/.test(q)) { shop.writes.push(v.product); if (!shop.ignore) { shop.product.title = v.product.title; if (v.product.seo) shop.product.seo = v.product.seo } return { productUpdate: { userErrors: [] } } }
    return { product: shop.product && structuredClone(shop.product) }
  },
  fetchSourceJson: async () => null, linkVariantImages: async () => null, importedProducts: async () => [], sourcePhotoByKey: () => null,
})
fake("@/lib/gmc-health", { feedRoom: async (...a) => { room.asked = a; return room.ok ? { ok: true } : { ok: false, error: "today's feed changes reached the 20% maximum" } }, logFeedChange: async (c) => { logged.push(c) }, shopifyGql: async () => ({}), shopify: async () => ({}), isGoogleStore: () => true })
process.env.ANTHROPIC_API_KEY = "test-only"
const claude = { answers: [], asked: [] }
fake("@anthropic-ai/sdk", { default: class { messages = { create: async (p) => {
  claude.asked.push(p)
  const text = claude.answers.shift()
  if (text == null) throw new Error("401 key expired")
  return { stop_reason: "end_turn", content: [{ type: "text", text }] }
} } } })
const { materialsIn, materialNames, withoutMaterials, titleProblem, ideaProblems } = await import("../src/lib/title-materials.ts")
const { productFixes, autoFix, TITLE_FIX } = await import("../src/lib/supplier-issues.ts")
const { titleIdea } = await import("../src/lib/issue-title.ts")
const { applyFix, undoFix } = await import("../src/lib/issue-fix-apply.ts")
const { LISTING_SOP_PROMPT } = await import("../src/lib/listing-sop.ts")

const issue = (o = {}) => ({ id: 7, store: C, product_id: "111", product_name: OLD, problem: "Material / quality", variant: "Brown / M", messages: [], details: null, photos: [], decision: "pending", status: "waiting_owner", ...o })
const setup = (o = {}) => {
  Object.assign(shop, { writes: [], ignore: false, product: { title: OLD, status: "ACTIVE", seo: { title: null }, productType: "Jacket", options: [{ name: "Colour", values: ["Black", "Brown"] }, { name: "Size", values: ["S", "M"] }],
    descriptionHtml: "<p>This men's faux leather look sherpa-lined jacket has a stand collar, a full zip front and long sleeves. The finish gives it a vintage look, with a sherpa-style lining. Ribbed cuffs finish the jacket, and it has side pockets. It zips up and suits autumn and winter wear and casual outfits. It comes in black or brown.</p>",
    featuredMedia: { preview: { image: { url: "https://cdn.shopify.com/test.jpg" } } }, ...o } })
  room.ok = true; logged.length = 0; claude.answers = []; claude.asked = []
  return fakeDb({ sync_status: [] })
}

test("material words: every way of naming one, never how a shoe closes or a texture", () => {
  assert.deepEqual(materialsIn(OLD), ["Faux Leather Look", "Sherpa-Lined"])
  assert.deepEqual(materialNames("A faux leather look jacket, sherpa-style lining, faux leather trim"), ["faux leather", "sherpa"])
  for (const t of ["Men's Lace-Up Ankle Boots – Padded Collar Chunky Lug Sole", "Women's Lace Up Boots", "Women's Diamond Quilted Jacket – Turn-Down Collar", "Men's Ribbed Henley – Button-Down Collar", "Women's Metallic Top – Embroidered Hem"]) assert.deepEqual(materialsIn(t), [], t)
  assert.equal(withoutMaterials(OLD), "Men's Jacket – Stand Collar Zip Front")
  assert.equal(withoutMaterials("Women's Merino Wool Blend Cardigan – Crew Neck, Button Front"), "Women's Cardigan – Crew Neck, Button Front")
  assert.equal(withoutMaterials("Women's Orthopedic Slip-On Trainers – Mesh Knit, Metal Bar Trim"), "Women's Orthopedic Slip-On Trainers – Bar Trim")
  assert.equal(withoutMaterials("Men's Ankle Boots – Lug Sole with Faux Fur"), "Men's Ankle Boots – Lug Sole")
  assert.equal(titleProblem("Men's Suede Jacket", OLD), "it still names a material: Suede")
  assert.equal(titleProblem(GOOD, OLD), null)
  assert.ok(titleProblem(OLD.replace(/Faux Leather Look Sherpa-Lined /, ""), "Men's Jacket – Stand Collar Zip Front"))
})

test("which issues get it: material or quality, a title that names one, and not decided by hand before", () => {
  const keys = (o) => productFixes(issue(o)).map((f) => f.key)
  assert.deepEqual(keys(), [TITLE_FIX])
  assert.equal(autoFix(TITLE_FIX), true)
  assert.deepEqual(keys({ problem: "Other", messages: [{ by: "USAdrop", text: "The fabric is different", at: "2026-12-21T06:00:00Z" }] }), [TITLE_FIX])
  assert.deepEqual(keys({ product_name: "Men's Jacket – Stand Collar" }), ["material"])
  assert.deepEqual(keys({ product_id: null }), ["material"])
  assert.deepEqual(keys({ product_fixes: { material: { status: "approved", at: "x" } } }), ["material"])
  assert.deepEqual(keys({ problem: "Size" }), [])
})

test("Claude's title: the owner's prompt word for word, only words from our page, asked once", async () => {
  const db = setup()
  claude.answers = [`Title: ${GOOD}`]
  const a = await titleIdea(issue())
  assert.deepEqual([a.idea, a.by, a.current, a.description], [GOOD, "claude", OLD, ["faux leather", "sherpa"]])
  assert.equal(claude.asked[0].system, LISTING_SOP_PROMPT)
  assert.equal((await titleIdea(issue())).idea, GOOD)
  assert.equal(claude.asked.length, 1)
  assert.deepEqual([shop.writes.length, logged.length, db.log.length], [0, 0, 1])
})

test("a material, a colour or a made-up word is never suggested: one more try, else only the material words go", async () => {
  setup()
  claude.answers = ["Title: Men's Suede Biker Jacket – Stand Collar", `Title: ${GOOD}`]
  assert.equal((await titleIdea(issue())).idea, GOOD)
  assert.match(claude.asked[1].messages[0].content.at(-1).text, /still names a material: Suede[\s\S]*not on our product page: suede, biker/)
  setup()
  claude.answers = ["Title: Men's Waterproof Jacket – Stand Collar", "Title: Men's Brown Jacket – Stand Collar"]
  const b = await titleIdea(issue())
  assert.deepEqual([b.idea, b.by], ["Men's Jacket – Stand Collar Zip Front", "words"])
  setup() // the key expired
  const c = await titleIdea(issue())
  assert.deepEqual([c.idea, c.by], ["Men's Jacket – Stand Collar Zip Front", "words"])
  assert.match(c.why, /couldn't write one/)
  setup({ title: "Men's Jacket – Stand Collar Zip Front" })
  assert.equal((await titleIdea(issue())).by, "none")
  assert.equal(claude.asked.length, 0)
  assert.deepEqual(ideaProblems("Women's Zip Jacket – Collar", { title: OLD, text: "", colours: [] }).hard, ["it must start with Men's"])
})

test("Approve: changed in Shopify, read back, counted once; Old title back undoes it", async () => {
  setup()
  const r = await applyFix(issue(), TITLE_FIX, { status: "approved", at: "x", new_title: GOOD })
  assert.equal(r.error, undefined)
  assert.equal(shop.product.title, GOOD)
  assert.deepEqual(shop.writes, [{ id: "gid://shopify/Product/111", title: GOOD }])
  assert.deepEqual([logged.length, logged[0].kind, logged[0].old_value, logged[0].new_value], [1, "title", OLD, GOOD])
  assert.doesNotMatch(logged[0].reason, /size/i) // "size" in the reason = a size label change elsewhere
  const u = await undoFix(issue(), { status: "approved", at: "x", applied: r.applied })
  assert.equal(u.ok, true)
  assert.equal(shop.product.title, OLD)
  assert.equal(logged.length, 2)
  shop.product.title = "Changed by hand"
  assert.match((await undoFix(issue(), { status: "approved", at: "x", applied: r.applied })).what, /changed again since/)
  assert.equal(shop.product.title, "Changed by hand")
})

test("Approve never writes a material, never goes over the feed limit and says so when Shopify didn't take it", async () => {
  setup()
  assert.match((await applyFix(issue(), TITLE_FIX, { status: "approved", at: "x", new_title: "Men's Leather Jacket" })).error, /still names a material: Leather/)
  assert.match((await applyFix(issue(), TITLE_FIX, { status: "approved", at: "x" })).error, /write the new title first/)
  room.ok = false
  assert.match((await applyFix(issue(), TITLE_FIX, { status: "approved", at: "x", new_title: GOOD })).error, /20% maximum/)
  assert.equal(shop.writes.length, 0)
  room.ok = true; shop.ignore = true
  assert.match((await applyFix(issue(), TITLE_FIX, { status: "approved", at: "x", new_title: GOOD })).error, /Shopify still says/)
  assert.equal(logged.length, 0)
  setup({ status: "DRAFT", seo: { title: "Men's Faux Leather Jacket" } }) // a draft isn't in the feed; its own search title goes too
  const r = await applyFix(issue(), TITLE_FIX, { status: "approved", at: "x", new_title: GOOD })
  assert.deepEqual([logged.length, shop.product.seo.title], [0, GOOD])
  await undoFix(issue(), { status: "approved", at: "x", applied: r.applied })
  assert.equal(shop.product.seo.title, "Men's Faux Leather Jacket")
  setup({ title: "Men's Jacket" })
  assert.match((await applyFix(issue(), TITLE_FIX, { status: "approved", at: "x" })).applied.what, /names no material/)
  assert.equal(shop.writes.length, 0)
})
