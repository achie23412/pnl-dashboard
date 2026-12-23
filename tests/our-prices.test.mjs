// Our price now next to the price USAdrop's quote gives, on Ready for Quotation (src/lib/price-now.ts, our-prices.ts).
// Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json, DOMAIN } from "./_fake-world.mjs"

testEnv()
const { judgePrice } = await load("lib/price-now.ts")
const { ourPricesNow } = await load("lib/our-prices.ts")
const one = (p) => ({ min: p, max: p })

test("exactly the quote price is right, also when a cheap item can't reach 28-32%", () => {
  assert.deepEqual([judgePrice(one(69.95), 69.95, 20.8)?.label, judgePrice(one(69.95), 69.95, 20.8)?.pct], ["right", 29.7])
  assert.equal(judgePrice(one(29.95), 29.95, 8.21)?.tone, "green") // 27.4%
})

test("over 32% COGS is too low, under 28% too high, in between another price is fine", () => {
  assert.deepEqual([judgePrice(one(94.95), 184.95, 56.1)?.tone, judgePrice(one(94.95), 184.95, 56.1)?.label, judgePrice(one(94.95), 184.95, 56.1)?.pct], ["red", "too low", 59.1])
  assert.equal(judgePrice(one(79.95), 69.95, 21.1)?.label, "too high")
  assert.equal(judgePrice(one(69.95), 64.95, 20.2)?.label, "fine")
  assert.equal(judgePrice(one(68.5), 64.95, 20.2)?.label, "wrong ending")
})

test("sizes with different prices are said; no price or no quote gives no verdict", () => {
  assert.equal(judgePrice({ min: 64.95, max: 69.95 }, 64.95, 20.2)?.label, "sizes differ")
  assert.equal(judgePrice(one(0), 64.95, 20.2), null)
  assert.equal(judgePrice(one(64.95), 64.95, 0), null)
})

const SA = "Susan & Allen", CC = "Carter & Collins"
const url = (n) => `https://shop.example.com/products/${n}`
const q = (store, n) => ({ id: `${store}|${url(n)}` })
const job = (id, store, n, o = {}) => ({ id, store, source_url: url(n), status: "published", shopify_product_id: `gid://shopify/Product/${id}`, ...o })
const node = (status, min, max = min, cmp = null) => ({ status, variants: { nodes: [{ price: String(min), compareAtPrice: cmp }] }, priceRangeV2: { minVariantPrice: { amount: String(min) }, maxVariantPrice: { amount: String(max) } } })
const shopify = (products, down = []) => (u, body) => {
  const store = Object.keys(DOMAIN).find((s) => u.hostname.startsWith(DOMAIN[s]))
  if (down.includes(store)) return json({ errors: "Unavailable Shop" }, 402)
  return json({ data: { nodes: body.variables.ids.map((i) => products[i.split("/").pop()] ?? null) } })
}

test("the price comes from Shopify: live, draft, gone, archived, no product yet", async () => {
  fakeWorld({
    tables: { listing_jobs: [job(1, SA, "a"), job(2, SA, "b", { status: "in_shopify" }), job(3, SA, "c"), job(4, SA, "d", { status: "approved", shopify_product_id: null }), job(5, SA, "f", { status: "rejected" })] },
    hosts: { "myshopify.com": shopify({ 1: node("ACTIVE", 94.95, 94.95, "189.95"), 2: node("DRAFT", 64.95, 69.95), 5: node("ARCHIVED", 69.95) }) },
  })
  const { products, ...r } = await ourPricesNow([q(SA, "a"), q(SA, "b"), q(SA, "c"), q(SA, "d"), q(SA, "e"), q(SA, "f")])
  // Only products with a price now; draft = a draft from Product Launch
  assert.deepEqual(Object.values(products).map((p) => [p.job_id, p.product_id, p.draft]), [[1, "1", false], [2, "2", true]])
  assert.deepEqual(r, { errors: [], prices: {
    [q(SA, "a").id]: { price: { min: 94.95, max: 94.95, compare_at: 189.95, status: "live" } },
    [q(SA, "b").id]: { price: { min: 64.95, max: 69.95, compare_at: null, status: "draft" } },
    [q(SA, "c").id]: { note: "Not in Shopify any more" },
    [q(SA, "d").id]: { note: "No product yet" },
    [q(SA, "e").id]: { note: "No product yet" },
    [q(SA, "f").id]: { note: "Archived in Shopify" },
  } })
})

test("listed twice: the product still in the store counts, not the newer rejected one", async () => {
  fakeWorld({ tables: { listing_jobs: [job(1, SA, "a"), job(9, SA, "a", { status: "rejected" })] }, hosts: { "myshopify.com": shopify({ 1: node("ACTIVE", 49.95), 9: node("ARCHIVED", 10) }) } })
  assert.equal((await ourPricesNow([q(SA, "a")])).prices[q(SA, "a").id].price.min, 49.95)
})

test("a store that doesn't answer is said and has no price; the other store still has its prices", async () => {
  fakeWorld({ tables: { listing_jobs: [job(1, SA, "a"), job(2, CC, "a")] }, hosts: { "myshopify.com": shopify({ 1: node("ACTIVE", 49.95), 2: node("ACTIVE", 39.95) }, [CC]) } })
  const r = await ourPricesNow([q(SA, "a"), q(CC, "a")])
  assert.equal(r.prices[q(SA, "a").id].price.min, 49.95)
  assert.deepEqual(r.prices[q(CC, "a").id], { note: "Not read", unread: true })
  assert.match(r.errors.join(), /^Carter & Collins: Shopify 402/)
})

test("listings that can't be read are an error, not a list of 'no product yet'", async () => {
  fakeWorld({ tables: { listing_jobs: [] }, fail: (t) => (t === "listing_jobs" ? "database down" : null) })
  await assert.rejects(ourPricesNow([q(SA, "a")]), /database down/)
})
