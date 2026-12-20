// Dots on the Home chart: what we changed per store per day, counted (src/lib/chart-events.ts). Run: npm test
import { test } from "node:test"
import assert from "node:assert/strict"
import { chartEvents, eventsByDay, ladderOnly, euro } from "../src/lib/chart-events.ts"

const tz = { "Walsh & Farley": "Europe/Dublin", "Susan & Allen": "America/New_York", "Carter & Collins": "Europe/London", LUMEGLASSES: "America/New_York" }
const feed = (at, store, pid, kind, o, n, reason = "") => ({ at, store, product_id: pid, kind, old_value: o, new_value: n, reason })
const price = (at, store, product, o, n) => ({ at, store, product, old_price: o, new_price: n })
const run = (x) => chartEvents({ from: "2026-12-14", to: "2026-12-20", tz, ...x })

test("feed changes: counted per store per day, not listed", () => {
  const ev = run({ feed: [
    ...Array.from({ length: 12 }, (_, i) => feed("2026-12-18T09:46:00Z", "Walsh & Farley", `p${i}`, "price", "59.95", "64.95")),
    ...Array.from({ length: 10 }, (_, i) => feed("2026-12-18T15:00:00Z", "Susan & Allen", `s${i}`, "publish", "draft", "active")),
  ] })
  assert.deepEqual(ev, [
    { day: "2026-12-18", store: "Susan & Allen", kind: "live", text: "10 products put live" },
    { day: "2026-12-18", store: "Walsh & Farley", kind: "price", text: "12 prices raised" },
  ])
})

test("prices: one product changed twice in a day counts once, first old against last new", () => {
  const ev = run({ feed: [
    feed("2026-12-16T08:00:00Z", "Walsh & Farley", "1", "price", "39.95", "44.95"),
    feed("2026-12-16T12:00:00Z", "Walsh & Farley", "1", "price", "44.95", "49.95"),
    feed("2026-12-16T12:00:00Z", "Walsh & Farley", "2", "price", "64.95", "59.95"),
    feed("2026-12-16T12:00:00Z", "Walsh & Farley", "3", "price", null, "changed in Shopify 14:20 UTC (before the hourly check started)"),
    feed("2026-12-16T12:00:00Z", "Walsh & Farley", "4", "price", "29.95,34.95", "29.95,29.95"), // alignment: no price change
  ] })
  assert.equal(ev.length, 1)
  assert.equal(ev[0].text, "3 prices changed (1 up, 1 down)")
  assert.equal(run({ feed: [feed("2026-12-16T12:00:00Z", "Walsh & Farley", "2", "price", "64.95", "59.95")] })[0].text, "1 price lowered")
})

test("the store's own day: 23:30 in New York is the next UTC day", () => {
  const ev = run({ feed: [feed("2026-12-19T04:30:00Z", "Susan & Allen", "1", "publish", "draft", "active")] })
  assert.equal(ev[0].day, "2026-12-18")
  // outside the range: nothing
  assert.deepEqual(run({ feed: [feed("2026-12-13T12:00:00Z", "Susan & Allen", "1", "publish", "draft", "active")] }), [])
})

test("drafts, deletes and other listing changes; a re-crawl is no change", () => {
  const ev = run({ feed: [
    feed("2026-12-17T10:00:00Z", "Carter & Collins", "1", "draft", "active", "draft"),
    feed("2026-12-17T10:00:00Z", "Carter & Collins", "2", "draft", "active", "deleted"),
    feed("2026-12-17T10:00:00Z", "Carter & Collins", "3", "title", "XXL", "2XL", "Size labels to the store's one size format"),
    feed("2026-12-17T10:00:00Z", "Carter & Collins", "4", "title", "Old", "New", "GMC SEO title"),
    feed("2026-12-17T10:00:00Z", "Carter & Collins", "4", "image", "a.jpg", "b.jpg"),
    feed("2026-12-17T10:00:00Z", "Carter & Collins", "5", "settings", null, null, "Fix listing: ask Google to read it again"),
  ] })
  assert.deepEqual(ev.map((e) => [e.kind, e.text]), [
    ["draft", "2 products taken offline (1 deleted)"],
    ["listing", "2 listing changes (titles, size labels, photos)"],
  ])
})

test("other stores: price_changes plus ladder steps that have no row of their own", () => {
  const prices = [price("2026-12-15T14:00:00Z", "LUMEGLASSES", "Semi", 24.95, 29.95)]
  const ladder = [
    price("2026-12-15T14:00:03Z", "LUMEGLASSES", "Semi", 24.95, 29.95), // the same step: counted once
    price("2026-12-15T15:00:00Z", "LUMEGLASSES", "Malibu", 19.95, 24.95), // its price_changes row is missing
  ]
  assert.equal(ladderOnly(prices, ladder).length, 1)
  const ev = run({ prices, ladder })
  assert.deepEqual(ev, [{ day: "2026-12-15", store: "LUMEGLASSES", kind: "price", text: "2 prices raised" }])
})

test("Google budget: against the day right before, only when both days are saved", () => {
  const b = (store, campaign, day, budget) => ({ store, campaign, day, budget })
  const ev = run({ budgets: [
    b("Carter & Collins", "PMax", "2026-12-13", 40), b("Carter & Collins", "PMax", "2026-12-14", 48), // day before the range is read too
    b("Carter & Collins", "PMax", "2026-12-15", 48),
    b("Carter & Collins", "PMax", "2026-12-17", 57.5), // 16th missing: no dot
    b("Walsh & Farley", "PMax", "2026-12-18", 50), b("Walsh & Farley", "Test", "2026-12-18", 20),
    b("Walsh & Farley", "PMax", "2026-12-19", 60), b("Walsh & Farley", "Test", "2026-12-19", 20.3), // 30 cents: rounding
  ] })
  assert.deepEqual(ev.map((e) => [e.day, e.store, e.text]), [
    ["2026-12-14", "Carter & Collins", "Google budget €40 → €48"],
    ["2026-12-19", "Walsh & Farley", "Google budget €50 → €60 (PMax)"],
  ])
  assert.equal(euro(57.5), "€57.50")
  assert.equal(euro(48), "€48")
})

test("supplier switch on its own day; events sorted by day, store, kind; filter by store", () => {
  const ev = run({
    switches: [{ store: "Walsh & Farley", day: "2026-12-16", order: "#1133" }, { store: "Carter & Collins", day: "2026-12-02", order: "#1064" }],
    feed: [feed("2026-12-16T10:00:00Z", "Walsh & Farley", "1", "publish", "draft", "active"), feed("2026-12-16T10:00:00Z", "Carter & Collins", "1", "publish", "draft", "active")],
  })
  assert.deepEqual(ev.map((e) => `${e.store}: ${e.text}`), [
    "Carter & Collins: 1 product put live",
    "Walsh & Farley: supplier switched to USAdrop (from #1133)",
    "Walsh & Farley: 1 product put live",
  ])
  assert.equal(eventsByDay(ev, "Overall").get("2026-12-16").length, 3)
  assert.equal(eventsByDay(ev, "Walsh & Farley").get("2026-12-16").length, 2)
  assert.equal(eventsByDay(ev, "Susan & Allen").size, 0)
})
