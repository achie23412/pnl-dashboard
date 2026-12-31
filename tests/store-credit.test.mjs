// Store Credit makes a real one-time code in Shopify (owner, 28 Dec 2026). Made-up data, a small Shopify in memory.
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const shop = {}
const COMBI = (order, product) => ({ orderDiscounts: order, productDiscounts: product, shippingDiscounts: true })
const auto = (title, cls, combinesWith) => ({ title, status: "ACTIVE", discountClasses: [cls], combinesWith })
const TIERS = (product) => ["2 items 10%", "3 items 15%", "4+ items 20%"].map((t) => auto(`Buy more, save more ${t}`, "ORDER", COMBI(false, product)))
const KACHING = auto("Kaching Bundles", "PRODUCT", COMBI(true, false))

// Answers like Shopify; shop.fail = (query) => Error or null
async function gql(store, query, v) {
  shop.asked.push({ store, query, v })
  const bad = shop.fail(query)
  if (bad) throw bad
  if (query.includes("discountNodes(")) return { discountNodes: { nodes: [...shop.running, {}].map((discount) => ({ discount })) } }
  if (query.includes("collections(")) return { collections: { nodes: shop.collections } }
  if (query.includes("discountCodeBasicCreate(")) {
    const d = v.d
    if (shop.refuse) return { discountCodeBasicCreate: { codeDiscountNode: null, userErrors: [{ message: shop.refuse }] } }
    shop.codes[d.code] = {
      id: `gid://${d.code}`, input: d, codeDiscount: {
        status: "ACTIVE", usageLimit: d.usageLimit, asyncUsageCount: 0, endsAt: d.endsAt, combinesWith: d.combinesWith, discountClasses: [d.customerGets.items.all ? "ORDER" : "PRODUCT"],
        customerGets: { value: { amount: { amount: d.customerGets.value.discountAmount.amount, currencyCode: shop.currency } } }, ...shop.different,
      },
    }
    if (shop.lost) throw new Error("The operation was aborted due to timeout")
    return { discountCodeBasicCreate: { codeDiscountNode: { id: "x" }, userErrors: [] } }
  }
  if (query.includes("discountCodeDeactivate(") || query.includes("discountCodeActivate(")) {
    const on = query.includes("discountCodeActivate("), c = Object.values(shop.codes).find((x) => x.id === v.id)
    c.codeDiscount.status = on ? "ACTIVE" : "EXPIRED"
    return { [on ? "discountCodeActivate" : "discountCodeDeactivate"]: { codeDiscountNode: { id: v.id }, userErrors: [] } }
  }
  if (v.code) return { codeDiscountNodeByCode: shop.codes[v.code] ?? null }
  return Object.fromEntries([...query.matchAll(/(c\d+): codeDiscountNodeByCode\(code: "([^"]+)"\)/g)].map(([, k, code]) => [k, shop.codes[code] ?? null]))
}
const who = { role: "cs" }
let order, disputes, inShopify
fake("@/lib/variant-images", { gql })
fake("@/lib/auth-role", { getRole: async () => who.role })
fake("@/lib/case-run", { casesNow: async () => null })
fake("@/lib/refund-link", { findOrder: async () => { if (order instanceof Error) throw order; return order } })
fake("@/lib/refund-control", { approvalFor: () => "not_needed", openDisputes: async () => disputes, openDisputesByNumber: async () => disputes, refundedInShopify: async () => { if (inShopify instanceof Error) throw inShopify; return inShopify } })
fake("@/lib/whop", { whopAccounts: () => [] })

const { makeCode, setCode, checkUsedCredits, codeKind, notStacking, combinesFor, newCode } = await import("../src/lib/store-credit.ts")
const { isOurCode } = await import("../src/lib/cs-log.ts")
const route = await import("../src/app/api/cs-log/route.ts")

let db
const W = "Walsh & Farley"
beforeEach(() => {
  Object.assign(shop, { asked: [], codes: {}, running: TIERS(true), collections: [{ id: "g/men-shoes", title: "Men's Shoes" }, { id: "g/men", title: "Men" }, { id: "g/women", title: "Women" }], currency: "EUR", fail: () => null, refuse: null, lost: false, different: {} })
  who.role = "cs"
  order = { id: "9", name: "#1042", total: 32, currency: "EUR", email: "test@example.test", items: [] }
  disputes = []
  inShopify = { total: 0, pending: 0 }
  db = fakeDb({ cs_store_credits: [], cs_refunds: [] })
  let id = 0
  db.defaults = { cs_store_credits: () => ({ id: ++id }) }
})
const body = (o = {}) => ({ store: W, issue_date: "2026-12-28", order_number: "1042", amount: "19.20", currency: "EUR", percentage: "60", reason: "size_too_small", reason_note: "Fits too small at the chest", logged_by: "Test", ...o })
const call = async (method, q, b) => {
  const r = await route[method](new Request(`http://x/api/cs-log?kind=credit${q}`, { method, ...(b ? { body: JSON.stringify(b) } : {}) }))
  return { status: r.status, ...(await r.json()) }
}
const live = () => Object.values(shop.codes).filter((c) => c.codeDiscount.status === "ACTIVE")
const input = () => Object.values(shop.codes)[0].input

test("the kind of code follows the running discount", () => {
  assert.equal(codeKind([KACHING]), "order") // Lumé
  assert.equal(codeKind(TIERS(true)), "product") // Google stores, product discounts on
  assert.equal(codeKind(TIERS(false)), "product") // not on yet: never the order kind, the steps would have to stack on each other
  assert.equal(codeKind([]), "order")
  assert.deepEqual(notStacking([KACHING], "order"), [])
  assert.deepEqual(notStacking(TIERS(true), "product"), [])
  assert.equal(notStacking(TIERS(false), "product").length, 3)
})

test("a code: CREDIT- and 8 letters without look-alikes, never the same", () => {
  const some = Array.from({ length: 300 }, newCode)
  assert.equal(new Set(some).size, 300)
  for (const c of some) { assert.ok(isOurCode(c), c); assert.doesNotMatch(c.slice(7), /[01OIL]/) }
  for (const c of ["CREDIT", "SAVE10", "", null, "xCREDIT-2222-2222", "CREDIT-2222-22222"]) assert.equal(isOurCode(c), false)
})

test("combines with the discount that runs by itself, never with a second credit code", () => {
  assert.deepEqual(combinesFor(TIERS(true)), COMBI(true, false)) // Google stores: a credit is a product code
  assert.deepEqual(combinesFor(TIERS(false)), COMBI(true, false))
  assert.deepEqual(combinesFor([KACHING]), COMBI(false, true)) // Lumé: a credit is an order code
  assert.deepEqual(combinesFor([]), COMBI(false, false))
  assert.deepEqual(combinesFor([KACHING, ...TIERS(true)]), COMBI(true, true))
})

test("the code works once, never expires, takes the amount off the order once and combines", async () => {
  const r = await call("POST", "", body())
  assert.equal(r.status, 200)
  assert.ok(isOurCode(r.row.code))
  assert.deepEqual(r.blocked, [])
  const d = input()
  assert.equal(d.code, r.row.code)
  assert.equal(d.usageLimit, 1)
  assert.equal(d.endsAt, null)
  assert.ok(Date.parse(d.startsAt) < Date.now())
  assert.deepEqual(d.context, { all: "ALL" })
  assert.equal(d.appliesOncePerCustomer, true)
  assert.deepEqual(d.combinesWith, { orderDiscounts: true, productDiscounts: false, shippingDiscounts: true })
  assert.deepEqual(d.customerGets.value, { discountAmount: { amount: "19.20", appliesOnEachItem: false } })
  assert.deepEqual(d.customerGets.items, { collections: { add: ["g/men", "g/women"] } })
  assert.equal(db.tables.cs_store_credits[0].code, r.row.code)
  assert.equal(db.tables.cs_store_credits[0].order_number, "#1042")
})

test("Lumé: an order code on everything, in dollars", async () => {
  shop.running = [KACHING]; shop.currency = "USD"; order.currency = "USD"
  const r = await call("POST", "", body({ store: "LUMEGLASSES" }))
  assert.deepEqual(input().customerGets.items, { all: true })
  assert.deepEqual(input().combinesWith, { orderDiscounts: false, productDiscounts: true, shippingDiscounts: true })
  assert.equal(r.row.currency, "USD")
  assert.deepEqual(r.blocked, [])
})

test("the bundle discount doesn't allow it yet: the code is made and the page says so", async () => {
  shop.running = TIERS(false)
  const r = await call("POST", "", body())
  assert.equal(r.status, 200)
  assert.equal(r.blocked.length, 3)
})

test("no permission in Shopify: plain words, nothing made or saved", async () => {
  shop.fail = () => new Error('Shopify 200: [{"message":"Access denied for discountNodes field. Required access: `read_discounts` access scope."}]')
  const r = await call("POST", "", body())
  assert.equal(r.status, 502)
  assert.match(r.error, /may not make discount codes in Walsh & Farley yet.*write_discounts/)
  assert.equal(db.tables.cs_store_credits.length, 0)
})

test("Shopify refuses, or has no Men or Women collection: nothing saved", async () => {
  shop.refuse = "Value must be less"
  assert.match((await call("POST", "", body())).error, /Value must be less/)
  shop.refuse = null; shop.collections = shop.collections.slice(0, 2)
  assert.match((await call("POST", "", body())).error, /no collection "Men" or "Women"/)
  assert.equal(db.tables.cs_store_credits.length, 0)
  assert.equal(live().length, 0)
})

test("no answer after making it: read back, so the code isn't lost or made twice", async () => {
  shop.lost = true
  const r = await call("POST", "", body())
  assert.equal(r.status, 200)
  assert.equal(Object.keys(shop.codes).length, 1)
  shop.fail = (q) => (q.includes("ByCode") ? new Error("down") : null); shop.lost = false
  assert.match((await call("POST", "", body({ extra_credit: true, amount: "1" }))).error, /Could not check code CREDIT-/)
})

test("made differently than asked: switched off, not given out", async () => {
  for (const different of [{ usageLimit: null }, { status: "SCHEDULED" }, { endsAt: "2027-01-01" }, { discountClasses: ["ORDER"] }, { combinesWith: COMBI(false, false) }, { combinesWith: COMBI(true, true) }, { combinesWith: { ...COMBI(true, false), shippingDiscounts: false } }, { customerGets: { value: { amount: { amount: "192.0", currencyCode: "EUR" } } } }, { customerGets: { value: { amount: { amount: "19.2", currencyCode: "USD" } } } }]) {
    shop.different = different; shop.codes = {}
    const r = await call("POST", "", body())
    assert.equal(r.status, 502, JSON.stringify(different))
    assert.equal(live().length, 0)
  }
  assert.equal(db.tables.cs_store_credits.length, 0)
})

test("the row can't be saved: the code is switched off again", async () => {
  db.fail = (t, a) => (t === "cs_store_credits" && a === "insert" ? "disk full" : null)
  const r = await call("POST", "", body())
  assert.equal(r.status, 500)
  assert.equal(Object.keys(shop.codes).length, 1)
  assert.equal(live().length, 0)
  shop.codes = {}
  shop.fail = (q) => { if (q.includes("Deactivate(")) return new Error("down"); return null }
  assert.match((await call("POST", "", body())).error, /still live in Shopify/)
})

test("the order is checked: number, not found, no answer", async () => {
  assert.match((await call("POST", "", body({ order_number: "" }))).error, /order number/)
  assert.match((await call("POST", "", body({ amount: "0" }))).error, /amount/)
  order = null
  assert.match((await call("POST", "", body())).error, /isn't in Walsh & Farley/)
  order = new Error("Shopify didn't answer")
  assert.equal((await call("POST", "", body())).status, 503)
  assert.equal(shop.asked.length, 0)
})

test("one code per order: a second one asks first, an expired one doesn't count", async () => {
  const first = await call("POST", "", body({ amount: "10" }))
  const again = await call("POST", "", body({ amount: "10" }))
  assert.equal(again.status, 409)
  assert.equal(again.code, "duplicate")
  assert.match(again.error, new RegExp(first.row.code))
  assert.equal((await call("POST", "", body({ amount: "10", extra_credit: true }))).status, 200)
  for (const r of db.tables.cs_store_credits) r.status = "expired"
  assert.equal((await call("POST", "", body({ amount: "32" }))).status, 200)
})

test("never above what the customer paid, refunds counted, except by the Owner", async () => {
  assert.equal((await call("POST", "", body({ amount: "32.02" }))).status, 400)
  db.tables.cs_refunds = [{ store: W, order_number: "#1042", amount: 20, approval_status: "not_needed" }, { store: W, order_number: "#1042", amount: 20, approval_status: "rejected" }]
  const r = await call("POST", "", body())
  assert.match(r.error, /at most EUR 12\.00.*Only the Owner/)
  assert.equal(shop.asked.length, 0)
  assert.equal((await call("POST", "", body({ amount: "12" }))).status, 200)
  who.role = "owner"
  assert.equal((await call("POST", "", body({ extra_credit: true }))).status, 200)
})

test("a refund that only Shopify knows counts too: the higher of the two, never both added up", async () => {
  inShopify = { total: 15, pending: 5 }
  const r = await call("POST", "", body())
  assert.equal(r.status, 400)
  assert.match(r.error, /at most EUR 12\.00.*Shopify already refunded €20\.00.*Only the Owner/)
  db.tables.cs_refunds = [{ store: W, order_number: "#1042", amount: 20, approval_status: "not_needed" }] // the same refund, logged
  assert.doesNotMatch((await call("POST", "", body())).error, /Shopify already/)
  assert.equal(shop.asked.length, 0)
  assert.equal((await call("POST", "", body({ amount: "12" }))).status, 200)
  who.role = "owner"
  assert.equal((await call("POST", "", body({ extra_credit: true }))).status, 200)
})

test("Shopify doesn't say what it refunded (no answer, login refused): nothing is made, also not for the Owner", async () => {
  who.role = "owner"
  for (const x of [null, new Error("token 401")]) {
    inShopify = x
    const r = await call("POST", "", body())
    assert.equal(r.status, 503)
    assert.match(r.error, /Could not check what Shopify already refunded on order #1042\. Nothing is saved/)
  }
  assert.equal(shop.asked.length, 0)
  assert.equal(db.tables.cs_store_credits.length, 0)
})

test("what the order already got can't be read: nothing is made", async () => {
  for (const table of ["cs_store_credits", "cs_refunds"]) {
    db.fail = (t, a) => (t === table && a === "select" ? "down" : null)
    assert.equal((await call("POST", "", body())).status, 500)
  }
  assert.equal(shop.asked.length, 0)
})

test("a bank dispute: no code; not checked = a question", async () => {
  disputes = [{ status: "NEEDS_RESPONSE", type: "CHARGEBACK" }]
  assert.match((await call("POST", "", body())).error, /open bank dispute/)
  disputes = null
  const r = await call("POST", "", body())
  assert.equal(r.code, "dispute_unknown")
  assert.equal(shop.asked.length, 0)
  assert.equal((await call("POST", "", body({ dispute_checked: true }))).status, 200)
})

test("a code typed in by hand is only written down, now and later", async () => {
  order = null
  const r = await call("POST", "", body({ code: "GIFT-1234" }))
  assert.equal(r.status, 200)
  assert.equal(r.row.code, "GIFT-1234")
  assert.equal(r.blocked, undefined)
  await call("PATCH", "&id=1", { status: "expired" })
  who.role = "owner"
  assert.equal((await call("DELETE", "&id=1")).ok, true)
  assert.equal(shop.asked.length, 0)
})

test("Expired switches the code off, Not used yet on again, Used leaves it", async () => {
  await call("POST", "", body())
  const n = shop.asked.length
  await call("PATCH", "&id=1", { status: "used" })
  assert.equal(shop.asked.length, n)
  assert.equal((await call("PATCH", "&id=1", { status: "expired" })).row[0]?.status ?? db.tables.cs_store_credits[0].status, "expired")
  assert.equal(live().length, 0)
  await call("PATCH", "&id=1", { status: "issued" })
  assert.equal(live().length, 1)
  shop.fail = () => new Error("down")
  assert.match((await call("PATCH", "&id=1", { status: "expired" })).error, /Nothing is changed/)
  assert.equal(db.tables.cs_store_credits[0].status, "issued")
})

test("deleting a credit switches its code off first; only the Owner", async () => {
  await call("POST", "", body())
  assert.equal((await call("DELETE", "&id=1")).status, 403)
  who.role = "owner"
  shop.fail = () => new Error("down")
  assert.match((await call("DELETE", "&id=1")).error, /Not deleted/)
  assert.equal(db.tables.cs_store_credits.length, 1)
  shop.fail = () => null
  assert.equal((await call("DELETE", "&id=1")).ok, true)
  assert.equal(live().length, 0)
  assert.equal(db.tables.cs_store_credits.length, 0)
})

test("a code that is gone in Shopify counts as off, and can't be switched on", async () => {
  await setCode(W, "CREDIT-2222-3333", false)
  await assert.rejects(setCode(W, "CREDIT-2222-3333", true), /no longer in Shopify/)
})

test("used at the checkout = Used by itself; one store down doesn't stop the others", async () => {
  const row = (id, store, code, status = "issued") => ({ id, store, code, status })
  const [a, b, c] = ["CREDIT-2222-3333", "CREDIT-4444-5555", "CREDIT-6666-7777"]
  db.tables.cs_store_credits = [row(1, W, a), row(2, W, b), row(3, "LUMEGLASSES", c), row(4, W, "GIFT-1"), row(5, W, null), row(6, W, "CREDIT-8888-9999", "expired")]
  shop.codes = { [a]: { codeDiscount: { asyncUsageCount: 1 } }, [b]: { codeDiscount: { asyncUsageCount: 0 } }, [c]: { codeDiscount: { asyncUsageCount: 1 } } }
  shop.fail = () => (shop.asked.at(-1).store === "LUMEGLASSES" ? new Error("down") : null)
  const r = await checkUsedCredits()
  assert.deepEqual([r.checked, r.used, r.errors.length], [2, 1, 1])
  assert.deepEqual(db.tables.cs_store_credits.map((x) => x.status), ["used", "issued", "issued", "issued", "issued", "expired"])
  assert.doesNotMatch(shop.asked.map((x) => x.query).join(), /GIFT|8888/)
})

test("makeCode never gives out a code it couldn't read back", async () => {
  shop.fail = (q) => (q.includes("ByCode") ? new Error("down") : null)
  await assert.rejects(makeCode(W, { amount: 5, currency: "EUR", order: "#1" }), /Could not check code/)
})
