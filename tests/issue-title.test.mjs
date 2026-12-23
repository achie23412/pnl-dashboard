// USAdrop Issues: a "Material / quality" issue gives a new title, description, key features, URL, Google search text and
// photo texts that name no material, and one Approve changes them all in Shopify (owner, 23 Dec 2026: "this issue should then
// change the product title that it mentions non materials", then "Build it" for the rest of the page).
// Made-up issues, a Shopify in memory and a made-up Claude answer; nothing goes over the network.
// Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const C = "Carter & Collins", OLD = "Men's Faux Leather Look Sherpa-Lined Jacket – Stand Collar Zip Front"
const GOOD = "Men's Vintage Zip Up Jacket – Stand Collar Ribbed Cuffs Side Pockets Casual Winter"
// Shopify in memory: one product, the URLs other products have, and the size charts by name
const shop = { product: null, writes: [], ignore: false, taken: {}, charts: {}, chartsSeen: true, chartsLocked: false, suffix: "", photosFail: "" }
const room = { ok: true }, logged = []
fake("@/lib/variant-images", {
  gql: async (_store, q, v) => {
    const p = shop.product
    if (/productUpdateMedia/.test(q)) { if (shop.photosFail) return { productUpdateMedia: { mediaUserErrors: [{ message: shop.photosFail }] } }; for (const m of v.media) p.media.nodes.find((x) => x.id === m.id).alt = m.alt; return { productUpdateMedia: { mediaUserErrors: [] } } }
    if (/productUpdate\(/.test(q)) {
      shop.writes.push(v.product)
      if (shop.refuse) return { productUpdate: { userErrors: [{ message: shop.refuse }] } }
      if (!shop.ignore) { const { id: _id, redirectNewHandle: _r, handle, seo, ...rest } = v.product; Object.assign(p, rest); if (handle) p.handle = handle + shop.suffix; if (seo) p.seo = seo }
      return { productUpdate: { userErrors: [] } }
    }
    if (/productByIdentifier/.test(q)) return { productByIdentifier: v.h === p.handle ? { id: "gid://shopify/Product/111" } : shop.taken[v.h] ? { id: shop.taken[v.h] } : null }
    if (/metaobjectUpdate/.test(q)) {
      if (shop.chartsLocked) return { metaobjectUpdate: { metaobject: null, userErrors: [{ message: "reserved for use by another application" }] } }
      const [was, chart] = Object.entries(shop.charts).find(([, c]) => c.id === v.id)
      delete shop.charts[was]; shop.charts[v.m.handle] = chart
      for (const f of v.m.fields || []) chart.fields.find((x) => x.key === f.key).value = f.value
      return { metaobjectUpdate: { metaobject: { handle: v.m.handle }, userErrors: [] } }
    }
    if (/metaobjectByHandle/.test(q)) return structuredClone({ metaobjectDefinitionByType: shop.chartsSeen ? { id: "def" } : null, metaobjectByHandle: (shop.chartsSeen && shop.charts[v.h.handle]) || null, product: { metafield: null } })
    return { product: p && structuredClone(p) }
  },
  fetchSourceJson: async () => null, linkVariantImages: async () => null, importedProducts: async () => [], sourcePhotoByKey: () => null,
})
fake("@/lib/gmc-health", { feedRoom: async (...a) => { room.asked = a; return room.ok ? { ok: true } : { ok: false, error: "today's feed changes reached the 20% maximum" } }, logFeedChange: async (c) => { logged.push(c) }, shopifyGql: async () => ({}), shopify: async () => ({}), isGoogleStore: () => true })
process.env.ANTHROPIC_API_KEY = "test-only"
// Claude is asked twice at the same time: answers = titles, texts = descriptions with key features
const claude = { answers: [], texts: [], asked: [], askedText: [] }
fake("@anthropic-ai/sdk", { default: class { messages = { create: async (p) => {
  const forText = typeof p.messages[0].content === "string"
  claude[forText ? "askedText" : "asked"].push(p)
  const text = claude[forText ? "texts" : "answers"].shift()
  if (text == null) throw new Error("401 key expired")
  return { stop_reason: "end_turn", content: [{ type: "text", text }] }
} } } })
const { materialsIn, materialNames, withoutMaterials, titleProblem, ideaProblems } = await import("../src/lib/title-materials.ts")
const { productFixes, autoFix, TITLE_FIX } = await import("../src/lib/supplier-issues.ts")
const { textWithoutMaterials } = await import("../src/lib/title-materials.ts")
const { splitDescription, withoutMaterialText, slugOf, textIdeaProblems, changesFor, partsOf, plain } = await import("../src/lib/listing-materials.ts")
const { titleIdea } = await import("../src/lib/issue-title.ts")
const { applyFix, undoFix } = await import("../src/lib/issue-fix-apply.ts")
const { saveAgreed } = await import("../src/lib/usadrop-agreed.ts")
const { urlNow } = await import("../src/lib/product-urls.ts")
const { withNewUrls } = await import("../src/lib/quote-sheet.ts")
const { LISTING_SOP_PROMPT } = await import("../src/lib/listing-sop.ts")

const issue = (o = {}) => ({ id: 7, store: C, product_id: "111", product_name: OLD, problem: "Material / quality", variant: "Brown / M", messages: [], details: null, photos: [], decision: "pending", status: "waiting_owner", ...o })
const URL_OLD = "mens-faux-leather-look-sherpa-lined-jacket-stand-collar-zip-front"
const HTML = "<p>This men's faux leather look sherpa-lined jacket has a stand collar, a full zip front and long sleeves. The finish gives it a vintage look, with a sherpa-style lining. Ribbed cuffs finish the jacket, and it has side pockets. It zips up and suits autumn and winter wear and casual outfits. It comes in black or brown.</p><ul><li>Collar: Stand collar with a full zip front</li><li>Lining: Sherpa-style lining</li><li>Finish: Faux leather look with ribbed cuffs</li></ul>"
const TEXT = { description: "This men's jacket has a stand collar, a full zip front and long sleeves. The finish gives it a vintage look. Ribbed cuffs finish the jacket, and it has side pockets. It zips up and suits autumn and winter wear and casual outfits. It comes in black or brown.", features: ["Collar: Stand collar with a full zip front", "Pockets: Side pockets", "Cuffs: Ribbed cuffs"] }
const ANSWER = `Description:\n${TEXT.description}\n\nKey Features:\n${TEXT.features.map((f) => `- ${f}`).join("\n")}`
const URL_NEW = slugOf(GOOD)
const store = { answers: [], asked: [] } // the shop itself: what an old link answers
const setup = (o = {}) => {
  Object.assign(shop, { writes: [], ignore: false, refuse: "", taken: {}, chartsSeen: true, chartsLocked: false, suffix: "", photosFail: "",
    charts: { [URL_OLD]: { id: "chart1", fields: [{ key: "title", value: OLD }, { key: "rows", value: "S|50" }] } },
    product: { title: OLD, handle: URL_OLD, status: "ACTIVE", seo: { title: null, description: "Men's faux leather look sherpa-lined jacket with a stand collar. In black or brown." }, productType: "Jacket", options: [{ name: "Colour", values: ["Black", "Brown"] }, { name: "Size", values: ["S", "M"] }],
      descriptionHtml: HTML, media: { nodes: [{ id: "m1", alt: "Men's faux leather look sherpa-lined jacket in black" }, { id: "m2", alt: "Men's faux leather look sherpa-lined jacket in brown" }, { id: "m3", alt: null }] },
      featuredMedia: { preview: { image: { url: "https://cdn.shopify.com/test.jpg" } } }, ...o } })
  room.ok = true; logged.length = 0
  Object.assign(claude, { answers: [], texts: [], asked: [], askedText: [] })
  Object.assign(store, { asked: [], status: 301 })
  globalThis.fetch = async (u) => { store.asked.push(String(u)); return new Response(null, { status: store.status, headers: store.status === 301 ? { location: `/products/${shop.product.handle}` } : {} }) }
  return fakeDb({ sync_status: [] })
}
const all = (o = {}) => ({ status: "approved", at: "x", new_title: GOOD, new_text: TEXT, new_handle: URL_NEW, ...o })
const saved = (db, key) => db.tables.sync_status.find((r) => r.key === key)?.result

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

test("Claude's title and description: the owner's prompt word for word, only words from our page, asked once", async () => {
  const db = setup()
  claude.answers = [`Title: ${GOOD}`]; claude.texts = [ANSWER]
  const a = await titleIdea(issue())
  assert.deepEqual([a.idea, a.by, a.current], [GOOD, "claude", OLD])
  assert.deepEqual(a.text, { ...TEXT, by: "claude", why: null })
  assert.equal(claude.asked[0].system, LISTING_SOP_PROMPT)
  assert.equal(claude.askedText[0].system, LISTING_SOP_PROMPT)
  const b = await titleIdea(issue())
  assert.deepEqual([b.idea, b.text.description], [GOOD, TEXT.description])
  assert.deepEqual([claude.asked.length, claude.askedText.length, shop.writes.length, logged.length, db.log.length], [1, 1, 0, 0, 2])
})

test("a material, a colour or a made-up word is never suggested: one more try, else only the material words go", async () => {
  setup()
  claude.answers = ["Title: Men's Suede Biker Jacket – Stand Collar", `Title: ${GOOD}`]
  claude.texts = [ANSWER.replace("side pockets.", "side pockets and a waterproof cotton hood."), ANSWER]
  const a = await titleIdea(issue())
  assert.deepEqual([a.idea, a.text.description], [GOOD, TEXT.description])
  assert.match(claude.asked[1].messages[0].content.at(-1).text, /still names a material: Suede[\s\S]*not on our product page: suede, biker/)
  assert.match(claude.askedText[1].messages[0].content, /still names a material: cotton[\s\S]*not on our product page: waterproof, cotton, hood/)
  setup()
  claude.answers = ["Title: Men's Waterproof Jacket – Stand Collar", "Title: Men's Brown Jacket – Stand Collar"]
  claude.texts = [ANSWER.replace("Ribbed cuffs finish", "Windproof cuffs finish"), "Sorry"]
  const b = await titleIdea(issue())
  assert.deepEqual([b.idea, b.by, b.text.by], ["Men's Jacket – Stand Collar Zip Front", "words", "words"])
  assert.match(b.text.description, /^This men's jacket has a stand collar, a full zip front and long sleeves\. The finish gives it a vintage look, with a lining\. Ribbed/)
  assert.deepEqual(b.text.features, ["Collar: Stand collar with a full zip front", "Finish: With ribbed cuffs"].map((f) => f.replace("With", "with")))
  setup() // the key expired
  const c = await titleIdea(issue())
  assert.deepEqual([c.idea, c.by], ["Men's Jacket – Stand Collar Zip Front", "words"])
  assert.match(c.why, /couldn't write one/)
  assert.match(c.text.why, /couldn't write one/)
  setup({ title: "Men's Jacket – Stand Collar Zip Front", descriptionHtml: "<p>A jacket.</p>" })
  const d = await titleIdea(issue())
  assert.deepEqual([d.by, d.text, claude.asked.length, claude.askedText.length], ["none", null, 0, 0])
  setup({ descriptionHtml: '<p>A leather jacket.</p><img src="x.jpg">' }) // its own photo: writing it new would lose it
  const e = await titleIdea(issue())
  assert.deepEqual([e.text, e.own], [null, true])
  assert.deepEqual(ideaProblems("Women's Zip Jacket – Collar", { title: OLD, text: "", colours: [] }).hard, ["it must start with Men's"])
})

test("texts and URL: only the material words go, and what they leave behind is tidied up", () => {
  const t = textWithoutMaterials
  assert.equal(t("Men's faux leather look sherpa-lined jacket in black"), "Men's jacket in black")
  assert.equal(t("Women's knitted cardigan made of soft cotton and wool."), "Women's cardigan.")
  assert.equal(t("An acrylic jumper with a satin trim, in linen and cotton."), "A jumper.")
  assert.equal(t("Made from genuine leather, it lasts."), "It lasts.")
  assert.equal(t("Lace-up boots with a padded collar"), "Lace-up boots with a padded collar")
  assert.equal(slugOf("Men's Vintage Zip Jacket – Stand Collar & Café"), "mens-vintage-zip-jacket-stand-collar-cafe")
  const d = splitDescription(HTML)
  assert.deepEqual([d.features.length, d.own], [3, false])
  assert.equal(withoutMaterialText(d).features.length, 2) // "Lining: lining" says nothing
  assert.deepEqual(splitDescription("<p>A coat.</p><p><strong>Key features</strong></p><p>Collar: Stand</p>"), { description: "A coat.", features: ["Collar: Stand"], own: false })
  assert.deepEqual(textIdeaProblems(TEXT, { title: OLD, text: plain(HTML) }), { hard: [], soft: [] })
  assert.match(textIdeaProblems({ description: "A coat with a stand collar and pockets.", features: [] }, { title: OLD, text: plain(HTML) }).hard[0], /not on our product page: coat/)
})

test("one Approve: title, description, URL, Google text, photo texts and the size chart; read back, counted once", async () => {
  const db = setup()
  await saveAgreed([{ store: C, handle: URL_OLD, title: OLD, price_usd: 21.5 }])
  const r = await applyFix(issue(), TITLE_FIX, all())
  assert.equal(r.error, undefined)
  assert.equal(r.applied.left, undefined)
  assert.match(r.applied.what, /title, description, URL, Google search text and 2 photo texts/)
  const p = shop.product
  assert.deepEqual([p.title, p.handle, plain(p.descriptionHtml)], [GOOD, URL_NEW, plain(`${TEXT.description} ${TEXT.features.join(" ")}`)])
  assert.deepEqual(p.seo, { title: null, description: "Men's jacket with a stand collar. In black or brown." })
  assert.deepEqual(p.media.nodes.map((m) => m.alt), ["Men's jacket in black", "Men's jacket in brown", null])
  assert.equal(shop.writes.length, 1)
  assert.equal(shop.writes[0].redirectNewHandle, true)
  assert.deepEqual([Object.keys(shop.charts), shop.charts[URL_NEW].fields[0].value], [[URL_NEW], GOOD])
  assert.deepEqual([logged.length, logged[0].kind, logged[0].old_value, logged[0].new_value], [1, "title", OLD, GOOD])
  assert.doesNotMatch(logged[0].reason, /size/i) // "size" in the reason = a size label change elsewhere
  assert.deepEqual(store.asked, [`https://carterandcollins.com/products/${URL_OLD}`])
  assert.deepEqual(saved(db, "product-url-changes").items.map((x) => [x.product_id, x.from, x.to]), [["111", URL_OLD, URL_NEW]])
  assert.deepEqual(saved(db, "usadrop-agreed-prices").prices.map((x) => [x.handle, x.title, x.price_usd]), [[URL_OLD, OLD, 21.5], [URL_NEW, GOOD, 21.5]])

  // Put everything back
  const u = await undoFix(issue(), all({ applied: r.applied }))
  assert.equal(u.ok, true)
  assert.doesNotMatch(u.what, /Not /)
  assert.deepEqual([p.title, p.handle, p.descriptionHtml, p.seo.description, p.media.nodes[0].alt], [OLD, URL_OLD, HTML, "Men's faux leather look sherpa-lined jacket with a stand collar. In black or brown.", "Men's faux leather look sherpa-lined jacket in black"])
  assert.deepEqual([Object.keys(shop.charts), shop.charts[URL_OLD].fields[0].value], [[URL_OLD], OLD])
  assert.equal(logged.length, 2)
})

test("put back: what was changed by hand since stays, and it says so", async () => {
  setup()
  const r = await applyFix(issue(), TITLE_FIX, all())
  shop.product.title = "Changed by hand"
  const u = await undoFix(issue(), all({ applied: r.applied }))
  assert.match(u.what, /Not changed: title \(changed again since\)/)
  assert.deepEqual([shop.product.title, shop.product.handle], ["Changed by hand", URL_OLD])
  // Approved earlier on 23 Dec, when only the title changed
  setup({ title: GOOD, seo: { title: GOOD, description: null } })
  await undoFix(issue(), { status: "approved", at: "x", applied: { at: "x", what: "", undo: { title: { from: OLD, to: GOOD, seo: "Men's Faux Leather Jacket" } } } })
  assert.deepEqual([shop.product.title, shop.product.seo.title, shop.product.handle], [OLD, "Men's Faux Leather Jacket", URL_OLD])
})

test("the URL: never one of another product, never without its size chart", async () => {
  setup()
  shop.taken[URL_NEW] = "gid://shopify/Product/222"
  assert.match((await applyFix(issue(), TITLE_FIX, all())).error, /another product already has the URL/)
  assert.deepEqual([shop.writes.length, Object.keys(shop.charts)], [0, [URL_OLD]])
  setup()
  shop.chartsLocked = true // the chart can't be renamed: the old URL stays, the rest changes
  const r = await applyFix(issue(), TITLE_FIX, all())
  assert.deepEqual([shop.product.title, shop.product.handle, shop.writes[0].handle], [GOOD, URL_OLD, undefined])
  assert.equal(r.applied.left.length, 1)
  assert.match(r.applied.left[0], /^URL \(its size chart can't move along: reserved/)
  setup()
  shop.chartsSeen = false
  assert.match((await applyFix(issue(), TITLE_FIX, all())).applied.left[0], /can't see this store's size charts/)
  setup()
  shop.suffix = "-1" // Shopify gave another URL than asked: the chart follows the real one
  await applyFix(issue(), TITLE_FIX, all())
  assert.deepEqual([shop.product.handle, Object.keys(shop.charts)], [`${URL_NEW}-1`, [`${URL_NEW}-1`]])
  setup()
  shop.refuse = "Something is wrong" // nothing changed: the chart goes back to the old URL
  assert.match((await applyFix(issue(), TITLE_FIX, all())).error, /Something is wrong/)
  assert.deepEqual([Object.keys(shop.charts), shop.charts[URL_OLD].fields[0].value, logged.length], [[URL_OLD], OLD, 0])
})

test("a part that didn't change is named, never called done", async () => {
  setup()
  shop.photosFail = "Media is processing"
  store.status = 404
  const r = await applyFix(issue(), TITLE_FIX, all())
  assert.deepEqual(r.applied.left, ["2 photo texts (Media is processing)", "check of the old link (the store answers HTTP 404): open it once yourself"])
  assert.doesNotMatch(r.applied.what, /photo texts/)
  assert.equal(r.applied.undo.listing.photos, undefined)
})

test("Approve never writes a material, never goes over the feed limit and says so when Shopify didn't take it", async () => {
  setup()
  const go = (o) => applyFix(issue(), TITLE_FIX, all(o))
  assert.match((await go({ new_title: "Men's Leather Jacket" })).error, /still names a material: Leather/)
  assert.match((await go({ new_title: undefined })).error, /write the new title first/)
  assert.match((await go({ new_text: { ...TEXT, features: ["Lining: Sherpa"] } })).error, /description still names a material: sherpa/)
  assert.match((await go({ new_handle: "mens-leather-jacket" })).error, /URL still names a material: leather/)
  assert.match((await go({ new_handle: "Men's jacket" })).error, /small letters, numbers and dashes/)
  room.ok = false
  assert.match((await go()).error, /20% maximum/)
  assert.deepEqual([shop.writes.length, Object.keys(shop.charts)], [0, [URL_OLD]])
  room.ok = true; shop.ignore = true
  assert.match((await go()).applied.left.join(), /title \(Shopify still says/) // only the photo texts took it
  setup({ media: { nodes: [] } }); shop.ignore = true
  assert.match((await go()).error, /nothing changed in Shopify/)
  assert.equal(logged.length, 0)
  setup({ status: "DRAFT", seo: { title: "Men's Faux Leather Jacket", description: null } }) // a draft isn't in the feed; its own search title goes too
  const r = await go()
  assert.deepEqual([logged.length, shop.product.seo.title, store.asked.length], [0, GOOD, 0])
  await undoFix(issue(), all({ applied: r.applied }))
  assert.equal(shop.product.seo.title, "Men's Faux Leather Jacket")
  // Title clean already: only the rest changes, still one feed change
  setup({ title: "Men's Jacket" })
  const q = await go({ new_title: "Men's Jacket" })
  assert.deepEqual([shop.product.title, shop.product.handle, logged.length, logged[0].kind], ["Men's Jacket", URL_NEW, 1, "settings"])
  assert.doesNotMatch(q.applied.what, /title,/)
  setup({ title: "Men's Jacket", handle: "mens-jacket", descriptionHtml: "<p>A jacket.</p>", seo: null, media: { nodes: [] } })
  assert.match((await go({ new_title: undefined })).applied.what, /names no material/)
  assert.equal(shop.writes.length, 0)
})

test("old links: quotes made under the old URL are found under the new one", async () => {
  const changes = [{ store: C, product_id: "111", from: "a", to: "b", at: "1" }, { store: C, product_id: "111", from: "b", to: "a", at: "2" }, { store: C, product_id: "111", from: "a", to: "c", at: "3" }]
  assert.deepEqual([urlNow(changes, C, "A"), urlNow(changes.slice(0, 2), C, "a"), urlNow(changes, "Walsh & Farley", "a")], ["c", "a", "a"])
  const q = [{ store: C, product_name: "a", handle: "a", cog_usd: 12 }, { store: C, product_name: "x", handle: "x", cog_usd: 5 }]
  assert.deepEqual(withNewUrls(q, changes).map((x) => [x.handle, x.cog_usd]), [["a", 12], ["x", 5], ["c", 12]])
  assert.equal(withNewUrls(q, []), q)
})
