// Order of the checks around a price change, read from the source: these files talk to Shopify and the database, so they
// can't run here. The decisions themselves are tested in product-match, apply-queue and price-ladder-clock. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { fake, fakeDb } from "./fake-app.mjs"
import { CATALOG_PARTS, catalogNotComplete, noGoogleAdvice } from "../src/lib/catalog-save.ts"

fakeDb()
const kept = new Map()
fake("next/cache", { unstable_cache: (fn, key) => async (...a) => { const k = JSON.stringify([key, a]); if (!kept.has(k)) kept.set(k, structuredClone(await fn(...a))); return structuredClone(kept.get(k)) }, revalidateTag: () => {}, revalidatePath: () => {} })
const { GET } = await import("../src/app/api/price-suggestions/route.ts")

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8")
const between = (s, a, b) => { const i = s.indexOf(a), j = s.indexOf(b, i); assert.ok(i >= 0 && j > i, `${a} … ${b}`); return s.slice(i, j) }

// EXTRA ACTIONS-1: the wait was only checked after Shopify had the new price
test("Approve and apply checks the 7-day wait before it changes a price in Shopify", () => {
  const s = src("lib/apply-items.ts")
  const price = s.slice(s.indexOf("const who: Who = "))
  assert.ok(price.indexOf("await waitCheck(who") > 0 && price.indexOf("await waitCheck(who") < price.indexOf("await setPriceLogged("))
  const back = s.slice(s.indexOf("Sizes not right, so it stays a draft"))
  assert.ok(back.indexOf("await waitCheck(") > 0 && back.indexOf("await waitCheck(") < back.indexOf("await setPriceLogged("))
})

// ACTIONS-3 / PLATFORM-3 and ACTIONS-7: existing copy and today's price first, then the copy
test("a bestseller copy is only made after looking for an existing one and at today's price", () => {
  const dup = between(src("lib/apply-items.ts"), 'if (it.kind === "duplicate")', 'if (it.kind === "draft")')
  const made = dup.indexOf("await createBestsellerDuplicate(")
  for (const check of ["await copyMadeOn(", "!copyAddsMargin("]) assert.ok(dup.indexOf(check) > 0 && dup.indexOf(check) < made, check)
  assert.match(src("app/api/price-suggestions/route.ts"), /liveOf\(live\.get\(store\), ids, p\.product_name\)\?\.price \|\| resolvePrice\(p\)/)
})

// ACTIONS-12: the step the page showed, before a step is made
test("a ladder approval is compared with the ladder's next step first", () => {
  const l = between(src("lib/apply-items.ts"), 'if (it.kind === "ladder")', "const oldP")
  assert.ok(l.indexOf("stepAsked(") > 0 && l.indexOf("stepAsked(") < l.indexOf("await applyLadderStep("))
})

// EXTRA ACTIONS-2: a read without its error meant "no price changed this week"
test("price suggestions never read price changes or ladders without the error", () => {
  const s = src("app/api/price-suggestions/route.ts")
  assert.doesNotMatch(s, /from\("(price_changes|price_ladders|feed_changes)"\)\s*\.select/)
  assert.match(s, /\]\)\.catch\(notRead\)/)
})

// EXTRA PLATFORM-3 / MONEY-6 / COGS-1: advice made while Google's ad spend, the media buyer fee or the USAdrop start orders
// weren't read is not shown and not saved. Both routes use the same words from lib/catalog-save, and the real answer of
// price suggestions is checked with a catalog that has them.
test("no Google price advice, and nothing saved, without Google's ad spend, the fee or the USAdrop start orders", async () => {
  const c = src("app/api/product-catalog/route.ts")
  for (const part of ["spend", "fees", "usadrop"]) {
    assert.match(c, new RegExp(`errors\\.push\\(\`\\$\\{CATALOG_PARTS\\.${part}\\}: `), part)
    assert.equal(noGoogleAdvice({ errors: [`${CATALOG_PARTS[part]}: HTTP 500`] }), true, part)
    assert.equal(catalogNotComplete({ errors: [`${CATALOG_PARTS[part]}: HTTP 500`] }), true, part)
  }
  assert.equal(noGoogleAdvice({ errors: ["ShipGoods: timeout"] }), false)
  assert.equal(noGoogleAdvice({}), false)

  // COGS $30 on £59.95 is about 39%: a raise
  const product = { product_name: "Men's Wool Coat", store: "Carter & Collins", cogs_usd: 30, cogs_source: "usadrop", retail_price: "59.95", cog_pct: "", category: "", units_sold: 4, sales_revenue: 191.84, list_revenue: 239.8, ad_spend: 40, roas: 4.8, be_roas: 1.6, product_ids: ["11"] }
  const stores = ["Carter & Collins"].map((store) => ({ store, revenue: 191.84, ad_spend: 40, roas: 4.8, be_roas: 1.6 }))
  let errors = [], reads = 0
  globalThis.fetch = async (u) => {
    const url = String(u)
    if (url.includes("frankfurter")) return Response.json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } })
    if (url.includes("/api/product-catalog")) { reads++; return Response.json({ products: [product], stores, period: {}, incomplete_sales: [], errors }) }
    return new Response("{}", { status: 500 })
  }
  const ask = async () => (await GET({ nextUrl: new URL("http://dash.test/api/price-suggestions"), cookies: { get: () => undefined } })).json()
  for (const part of [CATALOG_PARTS.spend, CATALOG_PARTS.fees, CATALOG_PARTS.usadrop]) {
    errors = [`${part}: HTTP 500`]
    const before = reads
    const half = await ask()
    assert.deepEqual([half.suggestions, half.duplicates], [[], []], part)
    assert.ok(half.not_ready.includes("Carter & Collins") && half.not_ready.includes("Walsh & Farley"), part)
    await ask()
    assert.equal(reads - before, 2, `${part}: not saved, so the next load reads the catalog again`)
  }
  // Another part missing (our own products): shown, but not kept for 30 minutes either (PLATFORM-10)
  errors = [`${CATALOG_PARTS.own}: HTTP 500`]
  const before = reads
  await ask(); await ask()
  assert.equal(reads - before, 2)
  errors = []
  const full = await ask()
  assert.equal(full.suggestions[0]?.store, "Carter & Collins")
  assert.equal(full.suggestions[0].current_price, 59.95) // before the 20% discount, not 47.96 (ACTIONS-11)
  assert.deepEqual(full.not_ready, [])
  const saved = reads
  await ask()
  assert.equal(reads, saved, "a complete answer is saved")
})
