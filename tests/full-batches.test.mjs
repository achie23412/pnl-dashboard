// Always full batches on Product Actions (owner, 23 Dec 2026: "if we have room leftover it still shows things we can
// improve till we hit max, based on the ranking those are then for the next batch ... product launching 1 product counts
// as 1 change"). The planner, the product type fix and the feed counter, with a fake Shopify and database. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

const { planToday, batchNeeded, batchTier, fillsRoom, batchPlaces, roomNow, productTypeAlerts, priceAlerts, onePerProduct, actionOf } = await load("lib/product-alerts.ts")
const { typeFromTitle, typeFix, draftType } = await load("lib/product-type.ts")
const { checkChange } = await load("lib/backcheck-rules.ts")
const WF = "Walsh & Farley", CC = "Carter & Collins", SA = "Susan & Allen"
const sign = () => "€"
const types = (n, store = WF, at = 0) => productTypeAlerts(Array.from({ length: n }, (_, i) => ({ id: 100 + at + i, store, title: `Coat ${at + i}`, adminUrl: "#", issues: [], typeFix: { from: "", to: "Coat" } })))
const price = (name, from, to, o = {}) => ({ product_name: name, store: WF, product_ids: [name], current_price: from, suggested_price: to, change_pct: Math.round(((to - from) / from) * 1000) / 10, rule: "r", rule_id: "price_ending", reason: "why", priority: "normal", cooldown_until: null, metrics: { roas: 2, be_roas: 1.6, units_sold: 1, ad_spend: 10, margin_pct: 60 }, ...o })
const room = (left, o = {}) => ({ [WF]: { left, used: 50 - left, limit: 50, draftsLeft: 50, pct: 15, hard: 66, hardLeft: 16 + left, ...o } })
const ranked = (list) => [...list].sort((a, b) => batchTier(a) - batchTier(b))
const today = (plan, list) => list.filter((a) => plan.get(a.id) === "today")

test("Maeve & Shelby drafts get the store's own plain type, never the competitor's", () => {
  const MS = "Helen Downey"
  const cases = [
    ["Women's Corset Maxi Dress – Square Neck", "", "Dress"], ["Women's Platform Thong Sandals – Toe Post", "#AF-0576 Cherie", "Sandals"], ["Men's Pleated Wide Leg Pants – Button Tab", "Trousers", "Pants"],
    ["Women's Linen Two-Piece Set – Wide Leg", "Dresses", "Two-Piece Set"], ["Women's Tailored Suit – Belted", "", "Suit"], ["Men's Linen T-Shirt – Crew Neck", "Tops", "T-Shirt"], ["Men's Something New – Zip", "Home", ""], ["Men's Something New – Zip", "Coat", "Coat"],
  ]
  for (const [title, before, want] of cases) assert.equal(draftType(title, before, MS), want, title)
  assert.equal(typeFix({ title: "Women's Maxi Dress – V Neck", productType: "" }, MS), null) // no advice on live products
})

test("the type comes from our own title: the word before the dash, in the store's wording", () => {
  const cases = [
    ["Men's Relaxed Straight Leg Cargo Pants – Multi Pocket", WF, "Cargo Trousers"], ["Men's Cargo Pants – Multi Pocket", SA, "Cargo Pants"],
    ["Women's Casual Low Top Sneakers – Lace Up", CC, "Trainers"], ["Women's Low Top Trainers – Lace Up", SA, "Sneakers"],
    ["Men's Hoodie and Jogger Tracksuit Set – Zip", WF, "Tracksuit"], ["Women's Western Fringe Button Up Shirt – Suede Look", SA, "Shirt"],
    ["Men's Fleece Quarter Zip Pullover – Stand Collar", CC, "Quarter-Zip"], ["Women's Long Quilted Puffer Coat with Hood – Zip", WF, "Coat"],
    ["Women's Glitter Low Block Heel Sandals – Open Toe", CC, "Sandals"], ["Women's Floral Print Puff Sleeve Mini Dress – Square Neck", SA, "Mini Dress"],
    ["Men's Three Piece Wedding Suit – Slim Fit", CC, "Suit"], ["Men's Half Zip Sweatshirt – Fleece", WF, "Sweatshirt"], ["Men's Herringbone Waistcoat – Slim", CC, "Waistcoat"],
  ]
  for (const [title, store, want] of cases) assert.equal(typeFromTitle(title, store), want, title)
})

test("no clear word, another store or a type of our own = no fix, never a guess", () => {
  assert.equal(typeFromTitle("Men's Corduroy Trucker Jacket Sherpa Lined – Button", WF), null)
  assert.equal(typeFromTitle("Women's Floral Two Piece Pants Set – Wide Leg", SA), null)
  assert.equal(typeFromTitle("Men's Mac Coat – Belted", "LUMEGLASSES"), null)
  assert.equal(typeFix({ title: "Men's Leather Ankle Boots – Zip", productType: "Boots" }, WF), null) // ours already, only less exact
  // It names the product already, or says it more exactly than we would: not worth a feed change
  for (const [title, productType, store] of [["Women's Lace Wedding Dress", "Wedding Dress", WF], ["Men's Fleece Lined Suede Effect Winter Coat", "Winter Coats", WF], ["Men's Formal Derby Shoes", "Derby Shoes", WF], ["Men's Wool Blend Crew Neck Jumper", "Jumpers", WF],
    ["Women's Floral Quilted Jacket", "AW – Womens – Jackets", WF], ["Women's Side Zip Ankle Boots", "Women's Boots", CC], ["Men's Merino Wool V Neck Sweater Vest", "Sweater Vests", CC], ["Men's Suede Penny Loafers", "Loafer", WF], ["Men's Knitted Jumper", "Apparel > Tops > Sweaters", CC]])
    assert.equal(typeFix({ title: `${title} – Test`, productType }, store), null, `${title}: ${productType}`)
  for (const [title, productType, store, to] of [["Men's Hoodie and Jogger Tracksuit Set", "Men's Trousers", WF, "Tracksuit"], ["Men's Straight Leg Cotton Jeans", "Men's Trousers", CC, "Jeans"], ["Women's Boho Blouse", "casualwear", CC, "Blouse"], ["Men's Single Breasted Overcoat", "Coats & Jackets", WF, "Coat"]])
    assert.deepEqual(typeFix({ title: `${title} – Test`, productType }, store), { from: productType, to })
  for (const productType of ["Dresses", "dress", "Midi Dress"]) assert.equal(typeFix({ title: "Women's Lace Maxi Dress – V Neck", productType }, SA), null)
  assert.deepEqual(typeFix({ title: "Men's Leather Moccasin Loafers – Slip On", productType: "Home" }, WF), { from: "Home", to: "Loafers" })
  assert.deepEqual(typeFix({ title: "Men's Mac Coat – Belted", productType: " " }, WF), { from: "", to: "Coat" })
})

test("a new draft gets the right type at once, so its launch needs no fix later", () => {
  assert.equal(draftType("Men's Mac Coat – Belted", "", WF), "Coat")
  assert.equal(draftType("Men's Mac Coat – Belted", "AW - Mens - Coats", WF), "Coat")
  assert.equal(draftType("Men's Mac Coat – Belted", "Jacket", WF), "Jacket")
  assert.equal(draftType("Two Tone Something", "Home", WF), "Home")
  assert.equal(draftType("Semi Glasses", "Eyewear", "LUMEGLASSES"), "Eyewear")
})

test("room left over = small improvements till the max; the rest is the next batch, in rank order", () => {
  const needed = priceAlerts([price("a", 40, 44.95, { rule_id: "cogs_target", priority: "high" }), price("b", 90, 84.95, { rule_id: "no_sales", priority: "high" })], sign)
  const endings = priceAlerts([price("c", 60.45, 59.95), price("d", 86.95, 84.95)], sign)
  const list = ranked([...types(20), ...endings, ...needed])
  assert.deepEqual(list.slice(0, 4).map((a) => a.product), ["a", "b", "c", "d"]) // needed first, then price endings, then types
  assert.ok(list.every(batchNeeded) && !needed.some(fillsRoom) && endings.every(fillsRoom))
  const plan = planToday(list, room(10))
  assert.deepEqual(today(plan, list), list.slice(0, 10))
  assert.ok(list.slice(10).every((a) => plan.get(a.id) === "tomorrow"))
  assert.deepEqual(batchPlaces(today(plan, list), 10, 0, () => false), { fixes: 10, launches: 0, free: 0 })
})

test("never past the 15%: improvements don't use the space up to the 20%, needed fixes push them out", () => {
  const list = ranked([...types(5), ...priceAlerts([price("c", 60.45, 59.95)], sign)])
  assert.equal(today(planToday(list, room(0)), list).length, 0)
  const needed = priceAlerts(Array.from({ length: 4 }, (_, i) => price(`n${i}`, 40, 44.95, { rule_id: "cogs_target", priority: "high" })), sign)
  const both = ranked([...list, ...needed])
  assert.deepEqual(today(planToday(both, room(4)), both).map((a) => a.product), ["n0", "n1", "n2", "n3"])
})

test("a store without a feed limit (Lumé) or not known yet gets no filling; a market guess never fills", () => {
  const list = types(3)
  assert.equal(today(planToday(list, {}), list).length, 0)
  const guess = priceAlerts([price("g", 60, 54.95, { store: "LUMEGLASSES", rule_id: "over_market" })], sign)[0]
  assert.equal(batchNeeded(guess), false)
})

test("places stay free for new products that can still go live today, but a needed fix goes first", () => {
  const list = types(20)
  const plan = planToday(list, room(12), undefined, { keep: { [WF]: 10 } })
  assert.equal(today(plan, list).length, 2)
  assert.deepEqual(batchPlaces(today(plan, list), 12, 10, () => false), { fixes: 2, launches: 10, free: 0 })
  const needed = priceAlerts(Array.from({ length: 12 }, (_, i) => price(`n${i}`, 40, 44.95, { rule_id: "cogs_target", priority: "high" })), sign)
  assert.equal(today(planToday(needed, room(12), undefined, { keep: { [WF]: 10 } }), needed).length, 12)
})

test("a product that changed today already takes no extra place", () => {
  const list = types(6)
  const changed = (a) => ["100", "101"].includes(a.product_ids[0])
  const plan = planToday(list, room(3), undefined, { changed })
  assert.deepEqual(today(plan, list).map((a) => a.product_ids[0]), ["100", "101", "102", "103", "104"])
  assert.deepEqual(batchPlaces(today(plan, list), 3, 0, changed), { fixes: 3, launches: 0, free: 0 })
})

test("the room follows today's newest changes before it is read again, one per product", () => {
  const changed = (n) => ({ [WF]: [...Array(n)].flatMap((_, i) => [{ product_id: `${i}` }, { product_id: `${i}` }]) })
  const r = roomNow(room(20), changed(35))[WF]
  assert.deepEqual([r.used, r.left, r.hardLeft], [35, 15, 31])
  assert.equal(roomNow(room(20), changed(10))[WF].left, 20) // Shopify's own count is higher: that one counts
  assert.equal(roomNow(room(20), changed(80))[WF].left, 0)
})

test("one fix per product: the bigger one first, the product type waits", () => {
  const t = types(1), p = priceAlerts([price("Coat 0", 60.45, 59.95, { product_ids: ["100"] })], sign)
  assert.deepEqual(onePerProduct([...t, ...p]).keep.map(actionOf), ["lower"])
})

test("back-check: the type must really be in Shopify", () => {
  const c = { store: WF, product_id: "1", title: "Coat", kind: "settings", new_value: "Coat", reason: "Product type: missing, set from the title", applied_at: null }
  const live = (productType) => ({ id: "1", title: "Coat", status: "ACTIVE", onlineStoreUrl: "x", descriptionHtml: "x", productType, options: [], variants: { nodes: [] } })
  assert.equal(checkChange(c, live("Coat")).ok, true)
  assert.deepEqual([checkChange(c, live("Home")).ok, checkChange(c, live("Home")).notThere], [false, true])
  assert.equal(checkChange({ ...c, reason: "Taxes off" }, live("Home")).ok, true) // other settings: as before
})

// ---- Shopify and the counter ----
const TITLE = "Men's Single Breasted Mac Coat – Belted"
function shop({ type = "", title = TITLE, status = "active", rules = [], changes = [], published = [], sticks = true, products = 100 } = {}) {
  testEnv(); globalThis.__cache?.clear()
  const p = { type, puts: [] }
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date())
  const world = fakeWorld({
    tables: {
      gmc_settings: [{ store: WF, feed_products: products, feed_change_pct: 15, max_drafts_per_day: 50 }], sync_status: [],
      feed_snapshot: [{ store: WF, product_id: "11", title, status, price_sig: "", image: null }],
      feed_changes: changes.map((c, i) => ({ id: i + 1, store: WF, planned_for: day, status: "applied", created_by: "owner", ...c })),
    },
    hosts: {
      "myshopify.com": (url, body, init) => {
        if (url.pathname.endsWith("graphql.json")) return json({ data: { product: { title, status: status.toUpperCase(), productType: p.type, collections: { nodes: [{ title: "Men's Coats", ruleSet: { rules: rules.map((column) => ({ column })) } }] } } } })
        if (/products\.json/.test(url.pathname)) return json({ products: url.searchParams.get("published_at_min") ? published.map((id) => ({ id, title: `P${id}`, published_at: new Date().toISOString() })) : [] })
        if (init.method === "PUT") { p.puts.push(body.product); if (sticks) p.type = body.product.product_type }
        return json({ product: { id: 11, title, status, product_type: p.type, variants: [], options: [], images: [], body_html: "x", published_at: "2026-12-01" } })
      },
    },
  })
  return { p, world, rows: () => world.tables.feed_changes }
}
const apply = async () => (await load("lib/apply-items.ts")).applyOne({ origin: "https://dash.test", auth: {} }, { id: "ptype|x", store: WF, product: TITLE, product_ids: ["11"], kind: "product_type", product_type: "Coat", old_type: "" })

test("approve a product type: only the type changes, read back, 1 feed change", async () => {
  const { p, rows } = shop({ type: "Home" })
  const r = await apply()
  assert.deepEqual([r.ok, r.msg], [true, "Product type Home → Coat"])
  assert.deepEqual(p.puts, [{ id: 11, product_type: "Coat" }])
  assert.deepEqual(rows().map((x) => [x.product_id, x.kind, x.old_value, x.new_value, x.status]), [["11", "settings", "Home", "Coat", "applied"]])
})

test("nothing is changed when it isn't right any more, or a collection looks at the type", async () => {
  for (const [o, why] of [[{ type: "Jacket" }, /is Jacket now/], [{ title: "Men's Hoodie – Zip" }, /title is different/], [{ status: "draft" }, /is draft in Shopify/], [{ rules: ["TAG", "TYPE"] }, /collection "Men's Coats"/]]) {
    const { p, rows } = shop(o)
    const r = await apply()
    assert.equal(r.ok, false); assert.match(r.msg, why)
    assert.deepEqual([p.puts, rows()], [[], []])
  }
  const done = shop({ type: "Coat" })
  assert.equal((await apply()).ok, true)
  assert.deepEqual([done.p.puts, done.rows()], [[], []])
})

test("the 15% full = it waits; Shopify doesn't keep the type = failed and not counted", async () => {
  const full = shop({ changes: Array.from({ length: 15 }, (_, i) => ({ product_id: `${500 + i}`, kind: "price" })) })
  assert.match((await apply()).msg, /15% feed target is used/)
  assert.deepEqual(full.p.puts, [])
  const lost = shop({ sticks: false })
  assert.match((await apply()).msg, /Read back from Shopify/)
  assert.equal(lost.rows()[0].status, "failed")
})

test("launching 1 product counts as 1 change: also logged twice, repriced after, or put live in Shopify itself", async () => {
  const ten = Array.from({ length: 10 }, (_, i) => 700 + i)
  shop({
    published: [...ten, 799], // Shopify itself says these went live today; 799 not through the dashboard
    changes: [...ten.map((id) => ({ product_id: `${id}`, kind: "publish" })), { product_id: "700", kind: "publish" }, { product_id: "701", kind: "price" }, { product_id: "11", kind: "price" }],
  })
  const r = (await (await load("lib/gmc-health.ts")).feedRoomToday())[WF]
  assert.deepEqual([r.used, r.left, r.limit], [12, 3, 15]) // 10 launches + 1 in Shopify + 1 price change
})
