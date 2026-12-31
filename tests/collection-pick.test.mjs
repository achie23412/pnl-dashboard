// A new product goes into one gender and one category collection (onePerKind in src/lib/collection-pick.ts). Run: npm test
// Owner rule "1 gender + 1 category tag"; audit, 20 Dec 2026: Claude's reply could put a draft in two categories.
import { test } from "node:test"
import assert from "node:assert/strict"
import { onePerKind, genderFromTitle, fillPick, sortsByTag, colNote, colTodo } from "../src/lib/collection-pick.ts"

const women = { title: "Women", tags: ["women"] }
const men = { title: "Men", tags: ["men"] }
const coats = { title: "Women's Coats", tags: ["women-coats"] }
const knit = { title: "Women's Knitwear", tags: ["women-knitwear"] }
const sale = { title: "Sale" }

test("one gender and one category", () => {
  assert.deepEqual(onePerKind([women, coats, knit], "Women's Long Wool Coat"), [women, coats])
})

test("a second gender only for a unisex title", () => {
  assert.deepEqual(onePerKind([women, men, coats], "Long Wool Coat"), [women, coats])
  assert.deepEqual(onePerKind([women, men, coats], "Unisex Long Wool Coat"), [women, men, coats])
})

test("a category tag wins over a collection without one", () => {
  assert.deepEqual(onePerKind([sale, women, coats], "Women's Coat"), [women, coats])
})

test("no category tag: the first other pick", () => {
  assert.deepEqual(onePerKind([men, sale], "Men's Shirt"), [men, sale])
})

test("a gender collection without tags is known by its title", () => {
  const w = { title: "Women" }
  assert.deepEqual(onePerKind([w, coats, knit], "Women's Coat"), [w, coats])
})

// ── What Claude leaves out comes from the title (owner, 31 Dec 2026: "always already auto sort them in the right
// collections when importing"). The real category tags of the three Google stores
const tagged = (list) => ["women", "men", ...list.split(" ")].map((t) => ({ title: `[${t}]`, tags: [t] }))
const CC = tagged("men-coats men-hoodies men-shirts men-shoes men-sweaters men-sets men-trousers women-coats women-dresses women-shoes women-sweaters women-tops women-trousers women-sets")
const WF = tagged("men-coats-jackets men-hoodies men-shirts men-sweaters men-shoes men-trousers men-sets women-shoes women-coats-jackets women-dresses women-jumpsuits women-sweaters women-tops women-trousers women-skirts women-sets")
const SA = tagged("men-coats-jackets men-hoodies men-pants men-shirts men-shoes men-sweaters men-sets women-coats-jackets women-dresses women-jumpsuits women-pants women-shoes women-skirts women-sweaters women-tops women-sets")
const acc = tagged("men-accessories women-accessories").slice(2)
const tagsOf = (r) => r.picked.flatMap((o) => o.tags)
const byTitle = (store, title, productType = "") => fillPick(store, [], { title, productType })
const pick = (store, ...tags) => tags.map((t) => store.find((o) => o.tags[0] === t))

test("the gender from the title, never a guess", () => {
  for (const [title, want] of [["Men's Coat", "men"], ["Men\u2019s Coat", "men"], ["Mens Coat", "men"], ["Women's Coat", "women"], ["WOMENS COAT", "women"], ["Ladies Coat", "women"],
    ["Unisex Coat", null], ["Unisex Men's Coat", null], ["Men's and Women's Coat", null], ["Wool Coat", null], ["Menswear Coat", null]]) assert.equal(genderFromTitle(title), want, title)
})

test("without an answer from Claude: gender and category from the title, only tags the store has", () => {
  const rows = [ // title, Carter & Collins, Walsh & Farley, Susan & Allen
    ["Men's Single Breasted Mac Coat \u2013 Belted", "men-coats", "men-coats-jackets", "men-coats-jackets"],
    ["Women's Tweed Blazer", "women-coats", "women-coats-jackets", "women-coats-jackets"],
    ["Men's Quilted Gilet \u2013 Zip", "men-coats", "men-coats-jackets", "men-coats-jackets"],
    ["Men's Corduroy Shacket", "men-coats", "men-coats-jackets", "men-coats-jackets"],
    ["Men's Knitted Vest", "men-sweaters", "men-sweaters", "men-sweaters"],
    ["Men's Quarter-Zip Jumper", "men-sweaters", "men-sweaters", "men-sweaters"],
    ["Women's Cable Knit Cardigan", "women-sweaters", "women-sweaters", "women-sweaters"],
    ["Men's Fleece Sweatshirt", "men-hoodies", "men-hoodies", "men-hoodies"],
    ["Women's Wide Leg Trousers", "women-trousers", "women-trousers", "women-pants"],
    ["Men's Cargo Shorts", "men-trousers", "men-trousers", "men-pants"],
    ["Women's Belted Jumpsuit", "women-sets", "women-jumpsuits", "women-jumpsuits"],
    ["Men's Three Piece Suit", "men-sets", "men-sets", "men-sets"],
    ["Women's Floral Two Piece Trousers Set \u2013 Wide Leg", "women-sets", "women-sets", "women-sets"],
    ["Women's Satin Pyjama Set", "women-sets", "women-sets", "women-sets"],
    ["Women's Denim Shirt Dress", "women-dresses", "women-dresses", "women-dresses"],
    ["Men's Oxford Dress Shoes", "men-shoes", "men-shoes", "men-shoes"],
    ["Women's Suede Ankle Boots with Belt", "women-shoes", "women-shoes", "women-shoes"],
    ["Men's Linen Shirt", "men-shirts", "men-shirts", "men-shirts"],
    ["Men's Knitted Polo", "men-shirts", "men-shirts", "men-shirts"],
    ["Women's Linen Shirt", "women-tops", "women-tops", "women-tops"],
    ["Women's Ruffle Blouse", "women-tops", "women-tops", "women-tops"],
  ]
  for (const [title, ...want] of rows) [CC, WF, SA].forEach((store, i) => {
    const r = byTitle(store, title)
    assert.deepEqual([tagsOf(r), r.missing, r.why], [[want[i].split("-")[0], want[i]], [], null], title)
  })
  // the product type counts when the title doesn't say the kind
  assert.deepEqual(tagsOf(byTitle(WF, "Women's Aurelia", "Clothing > Dresses")), ["women", "women-dresses"])
})

test("no collection for it: said in plain words, never a near miss; used as soon as it exists", () => {
  for (const [title, kind] of [["Men's Leather Gloves \u2013 Touchscreen", "gloves"], ["Men's Canvas Crossbody Bag", "bags"], ["Men's Weekend Bag", "bags"], ["Women's Beanie Scarf and Gloves Set", "accessories"], ["Women's Wool Scarf", "scarves"], ["Men's Leather Belt", "belts"]]) {
    for (const store of [CC, WF, SA]) {
      const g = title.startsWith("Men") ? "men" : "women"
      const r = byTitle(store, title)
      assert.deepEqual([tagsOf(r), r.missing, r.why, r.needs], [[g], ["category"], `no collection for ${kind} in this store`, "accessories"], title)
      assert.deepEqual(tagsOf(byTitle([...store, ...acc], title)), [g, `${g}-accessories`], title)
    }
  }
  assert.equal(byTitle(CC, "Women's Pleated Skirt").why, "no collection for skirts in this store")
  const h = byTitle(WF, "Women's Zip Hoodie") // there is a men's one
  assert.deepEqual([h.why, h.needs, tagsOf(h)], ["no women's collection for hoodies in this store", "women's hoodies", ["women"]])
  for (const title of ["Women's Satin Dressing Gown", "Women's Bathing Suit", "Men's Swim Shorts", "Men's Boxer Shorts", "Women's Floral Set", "Men's Gift Set", "Women's Aurelia"]) assert.deepEqual(byTitle(WF, title).missing, ["category"], title)
})

test("swimwear, underwear and robe sets are no outfit for the Sets collection; high tops are shoes", () => {
  for (const title of ["Women's Bikini Set", "Women's Underwear Set", "Men's Boxer Shorts Set", "Women's Satin Robe Set"]) for (const store of [CC, WF, SA]) assert.deepEqual(byTitle(store, title).missing, ["category"], title)
  assert.equal(byTitle(WF, "Women's Bikini Set").why, "no collection for swimwear in this store")
  assert.deepEqual(tagsOf(byTitle(WF, "Women's Robe and Pyjama Set")), ["women", "women-sets"])
  assert.deepEqual(tagsOf(byTitle(WF, "Men's Hoodie and Shorts Set")), ["men", "men-sets"])
  assert.deepEqual(tagsOf(byTitle(WF, "Women's Canvas High Tops")), ["women", "women-shoes"])
})

test("a collection that needs a second tag is never filled in when the plain one exists", () => {
  const winter = { title: "Winter Coats", tags: ["women-coats", "winter"] }
  assert.deepEqual(tagsOf(byTitle([winter, ...CC], "Women's Wool Coat")), ["women", "women-coats"])
})

test("Claude's pick stays first; the table only fills what it left out", () => {
  const p = { title: "Women's Fleece Sweatshirt", productType: "" }
  assert.deepEqual(tagsOf(fillPick(WF, pick(WF, "women", "women-tops"), p)), ["women", "women-tops"])
  const coat = { title: "Women's Wool Coat", productType: "" }
  assert.deepEqual(tagsOf(fillPick(WF, pick(WF, "women"), coat)), ["women", "women-coats-jackets"])
  assert.deepEqual(tagsOf(fillPick(WF, pick(WF, "women-dresses"), coat)), ["women", "women-dresses"])
  // two categories in its reply: still one
  assert.deepEqual(tagsOf(fillPick(WF, pick(WF, "women-sweaters", "women", "women-tops"), coat)), ["women", "women-sweaters"])
})

test("a pick for the other gender than the title is replaced, or dropped", () => {
  assert.deepEqual(tagsOf(fillPick(WF, pick(WF, "women", "women-coats-jackets"), { title: "Men's Wool Coat", productType: "" })), ["men", "men-coats-jackets"])
  const r = fillPick(WF, pick(WF, "women", "women-tops"), { title: "Men's Leather Gloves", productType: "" })
  assert.deepEqual([tagsOf(r), r.missing], [["men"], ["category"]])
  // no gender in the title: the gender Claude picked decides, or the one of its category
  assert.deepEqual(tagsOf(fillPick(WF, pick(WF, "men", "women-coats-jackets"), { title: "Wool Coat", productType: "" })), ["men", "men-coats-jackets"])
  assert.deepEqual(tagsOf(fillPick(WF, pick(WF, "women-coats-jackets"), { title: "Wool Coat", productType: "" })), ["women", "women-coats-jackets"])
  const none = byTitle(WF, "Wool Coat")
  assert.deepEqual([tagsOf(none), none.missing, none.why], [[], ["gender", "category"], "the title doesn't say Men's or Women's"])
  const uni = fillPick(WF, pick(WF, "women", "men"), { title: "Unisex Wool Coat", productType: "" })
  assert.deepEqual([tagsOf(uni), uni.missing, uni.why], [["women", "men"], ["category"], "unisex, so no category is guessed"])
})

test("only gender and category collections, and never a second one next to what the product has", () => {
  const autumn = { title: "Autumn", tags: ["autumn"] }, store = [autumn, ...WF]
  const p = { title: "Women's Wool Coat", productType: "" }
  assert.deepEqual(tagsOf(fillPick(store, [autumn, ...pick(WF, "women")], p)), ["women", "women-coats-jackets"])
  assert.deepEqual(tagsOf(fillPick(store, [], p, ["autumn", "aw26"])), ["women", "women-coats-jackets"])
  // it already has a category (the draft's own tag): Claude's other one isn't added
  assert.deepEqual(tagsOf(fillPick(store, pick(WF, "women", "women-tops"), p, ["Women-Sweaters"])), ["women"])
  const r = fillPick(store, pick(WF, "women", "women-tops"), p, ["women", "women-tops"])
  assert.deepEqual([r.picked, r.missing], [[], []])
  assert.equal(sortsByTag(store), true)
  assert.equal(sortsByTag([{ title: "Women" }, { title: "Glasses", collectionId: "1" }, autumn]), false)
})

// ── What Product Launch says
test("a draft without its collection: by itself within the hour, or which collection the store doesn't have", () => {
  const auto = { gender: "in", category: "missing", in: ["Men"] }
  const glove = { ...auto, why: "no collection for gloves in this store", needs: "accessories", at: "2026-12-31T09:35:00Z" }
  const odd = { gender: "missing", category: "missing", in: [], why: "the title doesn't say Men's or Women's", needs: null, at: "2026-12-31T09:35:00Z" }
  assert.deepEqual([colNote(auto, 3).label, colNote(auto, 3).stuck], ["Collection within the hour", false])
  assert.match(colNote(auto, 3).tip, /^Not in its category collection in Shopify\. In now: Men\.\nIt is sorted by itself within the hour\./)
  assert.equal(colNote(auto, 15).label, "Collection within the hour")
  assert.match(colNote(auto, 16).tip, /sorted by itself 15 an hour/)
  assert.equal(colNote(auto, 16).label, "Collection by itself") // more than one run does: never "within the hour"
  assert.deepEqual([colNote(glove, 0).label, colNote(glove, 0).stuck], ["No accessories collection in this store", true])
  assert.match(colNote(glove, 0).tip, /No collection for gloves in this store \(looked at 31 Dec, 10:35\)/)
  assert.equal(colNote(odd, 0).label, "No collection fits")
  assert.equal(colTodo([auto], 1).text, "draft without its collection, sorted by itself within the hour")
  assert.equal(colTodo([auto, auto], 40).text, "drafts without their collection, sorted by themselves 15 an hour")
  assert.equal(colTodo([glove], 0).text, "draft has no accessories collection in this store")
  assert.equal(colTodo([glove, glove], 0).text, "drafts have no accessories collection in this store")
  assert.equal(colTodo([odd], 0).text, "draft fits no collection")
  assert.equal(colTodo([auto, glove, glove], 1).text, "drafts without their collection: 1 sorted within the hour, 2 have no accessories collection in this store")
  assert.match(colTodo([auto, glove, glove], 1).tip, /2: no collection for gloves in this store\./)
  assert.deepEqual([colTodo([auto], 1).stuck, colTodo([auto, glove], 1).stuck], [false, true])
})
