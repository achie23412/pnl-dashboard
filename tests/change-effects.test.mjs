// Our product changes per store for "Why each store did this" (src/lib/change-effects.ts). Run: npm test
// Cases follow the changes log of 18 Dec 2026 (owner's screenshot: 21 changes at 10:46 Amsterdam time).
import { test } from "node:test"
import assert from "node:assert/strict"
import { summarizeChanges, kindOf } from "../src/lib/change-effects.ts"
import { storeReasons, COGS_TARGET, convShift, whyShort } from "../src/lib/store-reasons.ts"

const tz = { "Walsh & Farley": "Europe/Dublin", "Susan & Allen": "America/New_York" }
const ch = (at, store, pid, kind, o, n, reason = "") => ({ at, store, product_id: pid, kind, old_value: o, new_value: n, reason })
const day = (date, pid, spend, clicks, conversions, store = "Walsh & Farley") => ({ date, store, pid, spend, clicks, conversions })

test("kinds: raise, cut, unknown price, draft, live, size format", () => {
  assert.equal(kindOf(ch("", "", "1", "price", "59.95", "64.95")), "raise")
  assert.equal(kindOf(ch("", "", "1", "price", "64.95", "59.95")), "lower")
  assert.equal(kindOf(ch("", "", "1", "price", null, "changed in Shopify 14:20 UTC")), "price")
  assert.equal(kindOf(ch("", "", "1", "draft", "active", "draft")), "draft")
  assert.equal(kindOf(ch("", "", "1", "publish", "draft", "active")), "live")
  assert.equal(kindOf(ch("", "", "1", "title", "XXL", "2XL", "Size labels to the store's one size format")), "sizes")
})

test("today's changes: counted on the store's own day, with the store's time", () => {
  const changes = [
    ch("2026-12-18T09:46:36Z", "Walsh & Farley", "1", "price", "59.95", "64.95"),
    ch("2026-12-18T09:46:36Z", "Walsh & Farley", "2", "price", "39.95", "44.95"),
    ch("2026-12-18T09:46:36Z", "Walsh & Farley", "3", "draft", "active", "draft"),
    ch("2026-12-18T09:46:36Z", "Walsh & Farley", "4", "title", "XXL", "2XL", "Size labels to the store's one size format"),
  ]
  const [s] = summarizeChanges({ from: "2026-12-18", to: "2026-12-18", baseDays: 7, changes, rows: [], tz })
  assert.equal(s.during.products, 4)
  assert.equal(s.during.lastTime, "09:46") // Dublin time
  assert.deepEqual(s.during.groups.map((g) => [g.kind, g.products]), [["raise", 2], ["draft", 1], ["sizes", 1]])
  assert.equal(s.during.groups[0].avgPct, 10.4) // +8.3% and +12.5%
  assert.equal(s.earlier, null)
})

test("a raise before the period: Google clicks and conversions 7 days before the change vs the period", () => {
  const changes = [ch("2026-12-14T10:00:00Z", "Walsh & Farley", "1", "price", "40", "50")]
  const rows = [
    day("2026-12-06", "1", 100, 100, 9), // 8 days before: outside the 7 days
    day("2026-12-07", "1", 10, 50, 2), day("2026-12-13", "1", 20, 50, 2), // in the 7 days before
    day("2026-12-14", "1", 99, 99, 9), // the change day itself: in neither
    day("2026-12-17", "1", 15, 40, 0),
  ]
  const [s] = summarizeChanges({ from: "2026-12-17", to: "2026-12-17", baseDays: 7, changes, rows, tz })
  assert.deepEqual(s.priced, { products: 1, before: { spend: 30, clicks: 100, conversions: 4 }, now: { spend: 15, clicks: 40, conversions: 0 } })
  assert.deepEqual(s.earlier.groups, [{ kind: "raise", products: 1, avgPct: 25 }])
})

test("a raised product drafted later isn't compared; drafted products show the spend after the draft day", () => {
  const changes = [
    ch("2026-12-12T10:00:00Z", "Walsh & Farley", "1", "price", "40", "50"),
    ch("2026-12-13T10:00:00Z", "Walsh & Farley", "1", "draft", "active", "draft"),
  ]
  const rows = [day("2026-12-10", "1", 21, 30, 0), day("2026-12-15", "1", 6, 5, 0)]
  const [s] = summarizeChanges({ from: "2026-12-17", to: "2026-12-17", baseDays: 7, changes, rows, tz })
  assert.equal(s.priced, null)
  assert.deepEqual(s.drafted, { products: 1, before: { spend: 21, clicks: 30, conversions: 0 }, after: { spend: 6, clicks: 5, conversions: 0 },
    items: [{ pid: "1", title: null, day: "2026-12-13", reason: "", before: { spend: 21, clicks: 30, conversions: 0 }, after: { spend: 6, clicks: 5, conversions: 0 } }] })
  // drafted later: its price raise isn't one of "our price changes" any more
  assert.equal(s.prices, null)
})

test("price changes: each product's latest raise or cut, newest first, with the rule and whether it was in the period", () => {
  const changes = [
    { ...ch("2026-12-14T09:00:00Z", "Carter & Collins", "7", "price", "29.95", "34.95", "Price Suggestions: COGS above 32%: to 30%"), title: "Women's Zebra Print Pajama Set" },
    { ...ch("2026-12-18T09:00:00Z", "Carter & Collins", "8", "price", "49.95", "44.95", "Price Suggestions: Under market price"), title: "Men's Velvet Look Blazer" },
  ]
  const [s] = summarizeChanges({ from: "2026-12-18", to: "2026-12-18", baseDays: 7, changes, rows: [], tz })
  assert.deepEqual(s.prices.map((p) => [p.pid, p.old, p.new, p.pct, p.during]), [["8", 49.95, 44.95, -10, true], ["7", 29.95, 34.95, 16.7, false]])
  assert.equal(s.prices[1].title, "Women's Zebra Print Pajama Set")
})

const base = {
  now: { days: 1, revenue: 0, orders: 0, spend: 77, sessions: null, adSpend: null, clicks: null, impressions: null },
  base: null, baseLabel: "the 7 days before", cogs: 0, refunds: 0, refundCount: 0, txnFee: 0, txnRate: 0.06, mbFee: 0, mbRate: 0.1,
  profit: -85, be: 1.79, cogsTarget: COGS_TARGET, notQuoted: 0, notBilled: 0, dayOpen: "10:13", products: null,
}

test("reason lines: today's changes, earlier changes and the raised products", () => {
  const r = storeReasons({
    ...base,
    changes: {
      store: "Walsh & Farley",
      during: { products: 12, groups: [{ kind: "raise", products: 9, avgPct: 11.2 }, { kind: "draft", products: 1, avgPct: null }, { kind: "sizes", products: 1, avgPct: null }], firstTime: "09:46", lastTime: "09:46" },
      earlier: { products: 40, groups: [{ kind: "raise", products: 30, avgPct: 9 }, { kind: "live", products: 10, avgPct: null }], },
      priced: { products: 30, before: { spend: 300, clicks: 600, conversions: 12 }, now: { spend: 40, clicks: 80, conversions: 0 } },
      drafted: null,
      live: { products: 10, now: { spend: 8, clicks: 10, conversions: 0 } },
      unchanged: null,
    },
  })
  const t = r.reasons.map((x) => x.text)
  assert.ok(t.includes("We changed 12 products on this day at 09:46: 9 price raises (avg +11%), 1 drafted, 1 size format. Only the hours after a change can show its effect."), t.join("\n"))
  assert.ok(t.includes("Our changes in the 7 days before: 30 price raises (avg +9%), 10 put live (40 products)."), t.join("\n"))
  const p = r.reasons.find((x) => x.text.startsWith("The 30 products with a new price"))
  assert.equal(p.text, "The 30 products with a new price: 0 conv. from 80 clicks today so far (0.0 per 100 clicks) vs 12 conv. from 600 clicks in the 7 days before the change (2.0 per 100 clicks); 1.6 were due at the old rate.")
  assert.equal(p.tone, "info") // 0 from 80 clicks where 1.6 were expected: too few clicks to call it
  assert.ok(t.includes("The 10 products put live: €8 Google spend and 0 conv. today so far."))
})

test("products we didn't change: the same day for them, and the red line only when the changed products fell more", () => {
  const changes = [ch("2026-12-14T10:00:00Z", "Walsh & Farley", "1", "price", "40", "50")]
  const rows = [
    day("2026-12-13", "1", 20, 500, 20), day("2026-12-17", "1", 15, 150, 0), // 6 expected, 0 came
    day("2026-12-12", "9", 50, 200, 6), day("2026-12-17", "9", 10, 40, 1), // product 9: no change of ours
  ]
  const [s] = summarizeChanges({ from: "2026-12-17", to: "2026-12-17", baseDays: 7, changes, rows, tz })
  assert.deepEqual(s.unchanged, { products: 1, before: { spend: 50, clicks: 200, conversions: 6 }, now: { spend: 10, clicks: 40, conversions: 1 } })
  const r = storeReasons({ ...base, dayOpen: null, changes: s })
  const p = r.reasons.find((x) => x.text.startsWith("The 1 product with a new price"))
  assert.match(p.text, /Products we didn't change: 2\.5 per 100 clicks vs 3\.0 per 100 clicks in the 7 days before\.$/)
  assert.equal(p.tone, "bad") // 0 from 150 clicks where 6 were expected, and the others held up (2.5 vs 3.0)
})

test("red only when clearly below the old rate, and not when every product dropped (live numbers, 17 Dec)", () => {
  // W&F: 2 conv. from 204 clicks vs 75.6 from 2054 before (7.5 expected) → clearly fewer
  assert.equal(convShift({ spend: 0, clicks: 2054, conversions: 75.59 }, { spend: 0, clicks: 204, conversions: 2 }), -1)
  // W&F unchanged: 0 from 129 clicks vs 6.5 from 1300 before (0.6 expected) → says nothing
  assert.equal(convShift({ spend: 0, clicks: 1300, conversions: 6.5 }, { spend: 0, clicks: 129, conversions: 0 }), 0)
  // S&A: 8 from 278 vs 52 from 1063 (13.6 expected): about a 6% chance by luck → not called
  assert.equal(convShift({ spend: 0, clicks: 1063, conversions: 52.05 }, { spend: 0, clicks: 278, conversions: 7.96 }), 0)
  // today so far: 0 from 61 clicks at 3.7 per 100 (2.3 expected) → too few clicks to say
  assert.equal(convShift({ spend: 0, clicks: 2063, conversions: 76.6 }, { spend: 0, clicks: 61, conversions: 0 }), 0)
  const both = { store: "W&F", during: null, earlier: null, drafted: null, live: null,
    priced: { products: 5, before: { spend: 0, clicks: 1000, conversions: 40 }, now: { spend: 0, clicks: 200, conversions: 1 } },
    unchanged: { products: 50, before: { spend: 0, clicks: 1000, conversions: 40 }, now: { spend: 0, clicks: 200, conversions: 1 } } }
  const r = storeReasons({ ...base, dayOpen: null, changes: both })
  assert.equal(r.reasons.find((x) => x.text.startsWith("The 5 products with a new price")).tone, "info") // every product dropped: the day
})

test("products we didn't change with no conversions at all: said in words", () => {
  const c = { store: "S&A", during: null, earlier: null, drafted: null, live: null,
    priced: { products: 3, before: { spend: 0, clicks: 100, conversions: 5 }, now: { spend: 0, clicks: 20, conversions: 1 } },
    unchanged: { products: 80, before: { spend: 0, clicks: 300, conversions: 0 }, now: { spend: 0, clicks: 22, conversions: 0 } } }
  const p = storeReasons({ ...base, changes: c }).reasons.find((x) => x.text.startsWith("The 3 products"))
  assert.match(p.text, /Products we didn't change: no conversions, now or in the 7 days before\.$/)
})

test("today not over: yesterday's full-day verdict on the products with a new price (W&F, 17 Dec 2026)", () => {
  const yesterday = { store: "Walsh & Farley", during: null, earlier: null, drafted: null, live: null,
    priced: { products: 116, before: { spend: 1110.18, clicks: 2054, conversions: 75.59 }, now: { spend: 183.56, clicks: 204, conversions: 2 } },
    unchanged: { products: 149, before: { spend: 300, clicks: 1300, conversions: 6.5 }, now: { spend: 40, clicks: 129, conversions: 0 } } }
  const r = storeReasons({ ...base, changes: null, prevDay: { label: "Yesterday, Thu 17 Dec", changes: yesterday } })
  const y = r.reasons.find((x) => x.text.startsWith("Yesterday, Thu 17 Dec, a full day."))
  assert.ok(y, r.reasons.map((x) => x.text).join("\n"))
  assert.equal(y.text, "Yesterday, Thu 17 Dec, a full day. The 116 products with a new price: 2 conv. from 204 clicks that day (1.0 per 100 clicks) vs 75.6 conv. from 2054 clicks in the 7 days before the change (3.7 per 100 clicks); 7.5 were due at the old rate; Google spend €184 vs €159 a day. Products we didn't change: 0.0 per 100 clicks vs 0.5 per 100 clicks in the 7 days before. Google can still add conversions to these recent clicks.")
  assert.equal(y.tone, "bad")
})

test("main lines: at most 4 short ones, the result first, then the biggest causes (W&F 17 Dec)", () => {
  const r = storeReasons({
    ...base, dayOpen: null, profit: -295, be: 1.87, cogs: 63, refunds: 47, refundCount: 1,
    now: { days: 1, revenue: 180, orders: 3, spend: 322, sessions: 385, adSpend: 307, clicks: 349, impressions: 34900 },
    base: { days: 7, revenue: 5860, orders: 98, spend: 2254, sessions: 3171, adSpend: 2149, clicks: 3705, impressions: 370500 },
    products: { spend: 307, count: 137, zeroSpend: 293, zeroCount: 135, top: [{ title: "Men's Relaxed Corduroy Trousers", spend: 25, clicks: 30, conversions: 0 }] },
  })
  const t = r.main.map((x) => x.text)
  assert.ok(t.length <= 4, t.join("\n"))
  assert.equal(t[0], "ROAS 0.56x (was 2.60x), needs 1.87x to break even")
  assert.ok(t.some((x) => x.startsWith("Fewer visitors bought: 0.78% vs 3.09%")), t.join("\n"))
  assert.ok(t.some((x) => x.startsWith("Clicks cost more: €0.88 vs €0.58")), t.join("\n"))
  assert.ok(t.includes("95% of Google spend on products with no sale"), t.join("\n"))
  assert.ok(r.reasons.length > t.length) // every fact stays under Details
})

test("product lines: best seller (ties named), most Google spend, drafted", () => {
  const r = storeReasons({
    ...base, dayOpen: "13:39",
    sold: [{ title: "Men's Quilted Puffer Jacket – Stand Collar, Full Zip", units: 1, revenue: 77 }, { title: "Men's Slim Stretch Cotton Trousers", units: 1, revenue: 65 }],
    products: { spend: 99, count: 40, zeroSpend: 97, zeroCount: 39, top: [{ title: "Men's Relaxed Corduroy Trousers – Wide Leg", spend: 25, clicks: 30, conversions: 0 }] },
    changes: {
      store: "Walsh & Farley",
      during: { products: 2, groups: [{ kind: "draft", products: 1, avgPct: null }, { kind: "raise", products: 1, avgPct: 10 }], firstTime: "09:03", lastTime: "09:03" },
      earlier: null, priced: null, live: null, unchanged: null,
      drafted: { products: 11, before: { spend: 154, clicks: 200, conversions: 0 }, after: { spend: 46, clicks: 40, conversions: 0 } },
    },
  })
  assert.deepEqual(r.products.map((x) => x.text), [
    "Best seller: Men's Quilted Puffer Jacket, 1 sold (€77), tied with 1 other",
    "Most spend: Men's Relaxed Corduroy Trousers €25, no sale in Google",
    "Today so far: 1 drafted, 1 price raise (avg +10%)",
    "Drafted 11 products in the 7 days before: they took €22 a day, no sale in their last week. Google still spent €46 on them after",
  ])
  assert.equal(r.products[3].tone, "bad")
})

// Owner, 18 Dec 2026, on C&C: "Drafted 10 products ... 3 sales in their last week ... why is this drafted then" + "take into
// account any product actions for example our bestseller got price raise since cog to high"
test("product lines: why each product was drafted, the ones that still sold, and our price changes (C&C, 18 Dec)", () => {
  const T = (spend, clicks, conversions) => ({ spend, clicks, conversions })
  const item = (pid, title, reason, before, after = T(0, 0, 0)) => ({ pid, title, day: "2026-12-15", reason, before, after })
  const r = storeReasons({
    ...base, dayOpen: "15:10", cur: "£",
    sold: [{ title: "Women's Orthopedic Knit Flats", units: 1, revenue: 42, ids: ["5"] }],
    products: { spend: 60, count: 30, zeroSpend: 58, zeroCount: 29, top: [{ pid: "6", title: "Men's Velvet Look Blazer – Slim Fit", spend: 13, clicks: 20, conversions: 0 }] },
    changes: {
      store: "Carter & Collins", during: null, earlier: null, priced: null, live: null, unchanged: null,
      prices: [
        { pid: "5", title: "Women's Orthopedic Knit Flats", day: "2026-12-16", old: 29.95, new: 34.95, pct: 16.7, reason: "Price Suggestions: COGS above 32%: to 30%", during: false },
        { pid: "9", title: "Coat", day: "2026-12-17", old: 59.95, new: 64.95, pct: 8.3, reason: "Price Suggestions: Match competitor price", during: false },
        { pid: "6", title: "Men's Velvet Look Blazer", day: "2026-12-18", old: 49.95, new: 44.95, pct: -10, reason: "Price Suggestions: Under market price", during: true },
      ],
      drafted: {
        products: 4, before: T(224, 300, 3), after: T(17, 20, 0),
        items: [
          item("1", "Men's Stand Collar Coat – Single Breasted", "Product Actions: Season over (Kevin)", T(60, 80, 2), T(12, 15, 0)),
          item("2", "Men's Waffle Knit Tracksuit", "Product Actions: Under 3 sales, ROAS too low", T(50, 70, 1)),
          item("3", "Women's Fair Isle Nordic Knit Sweater", "Product Actions: Owner: under 3 sales in 30 days, ROAS under 1.9", T(64, 90, 0), T(5, 5, 0)),
          item("4", "Men's Pleated Wide Leg Trousers", "Product Actions: Drafting SOP rule 1", T(50, 60, 0)),
        ],
      },
    },
  })
  assert.deepEqual(r.products.map((x) => x.text), [
    "Best seller: Women's Orthopedic Knit Flats, 1 sold (€42); price raised £29.95 → £34.95 on 16 Dec (COGS over 32%)",
    "Most spend: Men's Velvet Look Blazer €13, no sale in Google; price cut £49.95 → £44.95 today (under market price)",
    "Prices in the 7 days before and today: 2 raised (avg +13%: 1 COGS over 32%, 1 competitor's price), 1 cut (avg -10%: 1 under market price)",
    "Drafted 4 products in the 7 days before (2 under 3 sales + low ROAS, 1 season over, 1 drafting rule 1): they took €32 a day, 3 Google sales together in their last week. Google still spent €17 on them after (most: Men's Stand Collar Coat €12)",
    "Had sales before the draft: Men's Stand Collar Coat 2 sales, €60 spend (season over); Men's Waffle Knit Tracksuit 1 sale, €50 spend (under 3 sales + low ROAS)",
  ])
})

// Owner, 18 Dec 2026: "products should take into account the product actions we did also what we did day before ... give
// your take on it based on all data we have and things we changed or fixed"
test("the day before: each product's latest change with its reason", () => {
  const changes = [
    ch("2026-12-17T10:00:00Z", "Walsh & Farley", "1", "price", "40", "44", "Product Actions: COGS above 32% (Kevin)"),
    ch("2026-12-17T11:00:00Z", "Walsh & Farley", "1", "price", "44", "48", "Product Actions: COGS above 32% (Kevin)"),
    ch("2026-12-17T12:00:00Z", "Walsh & Farley", "2", "draft", "active", "draft", "Drafting SOP rule 4"),
    ch("2026-12-16T12:00:00Z", "Walsh & Farley", "3", "draft", "active", "draft", "Drafting SOP rule 1"),
  ]
  const [s] = summarizeChanges({ from: "2026-12-18", to: "2026-12-18", baseDays: 7, changes, rows: [], tz })
  assert.equal(s.dayBefore.day, "2026-12-17")
  assert.equal(s.dayBefore.products, 2)
  assert.deepEqual(s.dayBefore.groups.map((g) => [g.kind, g.products]), [["raise", 1], ["draft", 1]])
  assert.equal(s.dayBefore.items.length, 2) // product 1's two raises count once
  const r = storeReasons({ ...base, dayOpen: "10:00", changes: s })
  assert.ok(r.products.some((x) => x.text === "Day before (17 Dec): 1 price raise (avg +9%), 1 drafted (1 COGS over 32%, 1 drafting rule 4)"), r.products.map((x) => x.text).join("\n"))
})

test("our take: names our new prices only when the repriced products clearly fell and the rest held", () => {
  const T = (spend, clicks, conversions) => ({ spend, clicks, conversions })
  const now = { days: 1, revenue: 54, orders: 1, spend: 103, sessions: 114, adSpend: 103, clicks: 96, impressions: 6700 }
  const prev = { days: 7, revenue: 1260, orders: 30, spend: 773, sessions: 1130, adSpend: 773, clicks: 1000, impressions: 85000 }
  const changes = (priced, unchanged) => ({ store: "Carter & Collins", during: null, earlier: null, drafted: null, live: null, prices: null, priced, unchanged })
  // repriced: 0 from 60 clicks vs 10 from 100 before; the rest: same rate as before
  let r = storeReasons({ ...base, be: 1.06, now, base: prev, changes: changes({ products: 5, before: T(70, 100, 10), now: T(40, 60, 0) }, { products: 40, before: T(300, 400, 8), now: T(60, 80, 2) }) })
  assert.equal(r.take.tone, "bad")
  assert.match(r.take.text, /^Likely our new prices: the 5 repriced products converted 0\.0 vs 10\.0 per 100 clicks before/)
  // the rest fell the same way: the day, not our prices
  r = storeReasons({ ...base, be: 1.06, now, base: prev, changes: changes({ products: 5, before: T(70, 100, 10), now: T(40, 60, 0) }, { products: 40, before: T(300, 400, 40), now: T(60, 80, 0) }) })
  assert.match(r.take.text, /^Not our new prices: the products we didn't change moved the same way/)
  // nothing known about the products we didn't change: no "the rest held" claim
  r = storeReasons({ ...base, be: 1.06, now, base: prev, changes: changes({ products: 5, before: T(70, 100, 10), now: T(40, 60, 0) }, null) })
  assert.match(r.take.text, /^Likely our new prices/)
  assert.doesNotMatch(r.take.text, /held/)
  // no change of ours at all (log read): the biggest move in the result's direction
  r = storeReasons({ ...base, be: 1.06, now, base: prev, changes: null, changesKnown: true })
  assert.match(r.take.text, /^Not from a product change of ours \(none in the 7 days before\): fewer visitors bought \(CVR -67%\)/)
  assert.match(r.take.text, /only 1 order, too few to be sure\)\.$/)
  // log still loading: no claim about our changes
  r = storeReasons({ ...base, be: 1.06, now, base: prev, changes: null, changesKnown: false })
  assert.doesNotMatch(r.take.text, /product change of ours/)
})

test("reasons keep their capitals (COGS, not cOGS)", () => {
  assert.equal(whyShort("Price Suggestions: COGS under 28%: steps to 28-32%"), "COGS under 28%: steps to 28-32%")
  assert.equal(whyShort("Product Actions: No sales yet: straight to 28-32%"), "no sales yet: straight to 28-32%")
})

test("our take (review 18 Dec): cuts count, one sale from nothing isn't 'clearly more', the last full day when today is thin", () => {
  const T = (spend, clicks, conversions) => ({ spend, clicks, conversions })
  const now = { days: 1, revenue: 54, orders: 1, spend: 103, sessions: 114, adSpend: 103, clicks: 96, impressions: 6700 }
  const prev = { days: 7, revenue: 1260, orders: 30, spend: 773, sessions: 1130, adSpend: 773, clicks: 1000, impressions: 85000 }
  const P = (old, nw) => ({ pid: String(old) + nw, name: "x", old, new: nw, pct: ((nw - old) / old) * 100, at: "2026-12-17T10:00:00Z", reason: null })
  const empty = { store: "Carter & Collins", during: null, earlier: null, drafted: null, live: null, priced: null, unchanged: null }
  // only cuts, no Google numbers per product: the cuts are named, not "none"
  let r = storeReasons({ ...base, be: 1.06, now, base: prev, changes: { ...empty, prices: [P(50, 45), P(80, 72)] }, changesKnown: true })
  assert.match(r.take.text, /after our 2 price cuts \(avg -10%\)/)
  assert.match(r.take.text, /Google's numbers per product are missing/)
  // 0 from 15 clicks, then 1 from 3: no "worked"
  assert.equal(convShift(T(10, 15, 0), T(2, 3, 1)), 0)
  // today: 12 clicks, 0 sales (no clear change); the last full day: clearly fewer, and that day is named
  const priced = (before, nw) => ({ ...empty, prices: [P(40, 48)], priced: { products: 5, before, now: nw }, unchanged: { products: 40, before: T(300, 400, 8), now: T(60, 80, 2) } })
  r = storeReasons({ ...base, be: 1.06, now, base: prev, changes: priced(T(70, 100, 2), T(10, 12, 0)), prevDay: { label: "17 Dec", changes: priced(T(70, 100, 10), T(40, 60, 0)) } })
  assert.match(r.take.text, /^17 Dec: Likely our new prices: the 5 repriced products converted 0\.0 vs 10\.0/)
})

// Owner, 19 Dec 2026 ("feed & change is not working"): a "Fix listing" re-crawl is logged as kind settings with its own
// reason; the Daily Report counts it as an other change, and the inline prefix matches backcheck-rules' RECRAWL_REASON
test("fix listing re-crawl: other change, not a product setting", async () => {
  const { RECRAWL_REASON, isRecrawl } = await import("../src/lib/backcheck-rules.ts")
  const fix = ch("", "", "1", "settings", "2 pages unavailable in Google", "sent to Google again (re-crawl)", `${RECRAWL_REASON}Re-check product page with Google`)
  assert.equal(kindOf(fix), "other")
  assert.ok(isRecrawl(fix))
  const sizes = ch("", "", "1", "settings", "3 size(s): charge taxes on", "charge taxes off, continue selling", "Product settings: charge taxes off")
  assert.equal(kindOf(sizes), "settings")
  assert.ok(!isRecrawl(sizes))
})
