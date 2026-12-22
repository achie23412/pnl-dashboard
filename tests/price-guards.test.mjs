// Order of the checks around a price change, read from the source: these files talk to Shopify and the database, so they
// can't run here. The decisions themselves are tested in product-match, apply-queue and price-ladder-clock. Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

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

// EXTRA PLATFORM-3: advice made while Google's ad spend wasn't read is not shown and not saved. Same words in both files
test("no Google price advice without Google's ad spend", () => {
  assert.match(src("app/api/product-catalog/route.ts"), /errors\.push\(`Google product spend: /)
  const s = src("app/api/price-suggestions/route.ts")
  assert.match(s, /startsWith\("Google product spend"\)/)
  assert.match(s, /noSpend \? GOOGLE_STORES : \[\]/)
  assert.ok(s.indexOf("noSpend ? GOOGLE_STORES") < s.indexOf("if (skip.size) throw new Incomplete(out)"))
})
