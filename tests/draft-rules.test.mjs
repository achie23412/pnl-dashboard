// Draft rules on Product Actions (buildAlerts / seasonOver in src/lib/product-alerts.ts). Run: npm test
// Owner, 18 Dec 2026: drafts wait 7 days after a price change, "phase out" only counts at a 30%+ search fall, and the
// "under 3 sales + ROAS under 1.9" draft is gone (a product with a sale gets a price change or duplicate, Kevin).
import { test } from "node:test"
import assert from "node:assert/strict"
import { buildAlerts, seasonOver, actionOf } from "../src/lib/product-alerts.ts"

const STORE = "Carter & Collins"
const stores = [{ store: STORE, revenue: 0, ad_spend: 0, roas: null, be_roas: null, product_level_spend: true, spend_threshold: 25.15, currency: "GBP" }]
const wp = (name, pid, units, rev, spend, clicks = 50) => ({ product_name: name, store: STORE, units_sold: units, sales_revenue: rev, ad_spend: spend, ad_clicks: clicks, roas: spend > 0 ? rev / spend : null, be_roas: null, cogs_usd: null, product_ids: [pid] })
const run = (list, extra = {}, life = list) => buildAlerts({ d30: list, d14: list, d7: [], prev7: [], stores, life, now: "2026-12-18T10:00:00Z", ...extra })
const codes = (alerts) => alerts.map((a) => a.id.split("|").pop())
const coat = wp("Men's Stand Collar Coat", "11506157125959", 6, 360, 195.2, 389)
const ukCoats = (growth, status = "phase_out") => ({ season: () => ({ category: "Coats & Jackets", status, growth }) })

test("season: phase out only counts with a 30%+ fall; off-season always; at peak needs 30%+", () => {
  assert.equal(seasonOver({ category: "Coats & Jackets", status: "phase_out", growth: -0.2 }), null)
  assert.match(seasonOver({ category: "Coats & Jackets", status: "phase_out", growth: -0.35 }), /season ending/)
  assert.match(seasonOver({ category: "Skirts", status: "off_season", growth: 0.1 }), /off-season/)
  assert.equal(seasonOver({ category: "Knitwear", status: "at_peak", growth: -0.29 }), null)
  assert.match(seasonOver({ category: "Knitwear", status: "at_peak", growth: -0.3 }), /past its peak/)
  assert.equal(seasonOver({ category: "Hoodies", status: "push_budget", growth: -0.56 }), null)
})

test("1-2 sales under ROAS 1.9: price change or duplicate, not a draft (Waffle Knit Tracksuit, Lace Up Boots)", () => {
  const waffle = wp("Men's Waffle Knit Tracksuit", "11506258116935", 1, 55, 29.1, 35)
  const boots = wp("Men's Lace Up Ankle Boots", "11507713442119", 2, 110, 58.1, 97)
  const a = run([waffle, boots])
  assert.deepEqual(codes(a), ["r8", "r8"])
  assert.ok(a.every((x) => actionOf(x) === "watch"))
})

test("UK coats in December (phase out, -20%): the Stand Collar Coat is repriced, not drafted", () => {
  assert.deepEqual(codes(run([coat], ukCoats(-0.2))), ["r8"])
  assert.deepEqual(codes(run([coat], ukCoats(-0.35))), ["r13"])
})

test("season-over draft waits 7 days after a price change, then drafts", () => {
  const priceChanges = [{ store: STORE, product_id: "11506157125959", at: "2026-12-14T09:00:00Z", kind: "price", old_value: "59.95", new_value: "65.95" }]
  const held = run([coat], { ...ukCoats(-0.35), priceChanges })
  assert.deepEqual(codes(held), ["wait"])
  assert.equal(actionOf(held[0]), "watch")
  assert.match(held[0].why.join(" "), /until 21 Dec/)
  assert.deepEqual(codes(run([coat], { ...ukCoats(-0.35), priceChanges, now: "2026-12-21T10:00:00Z" })), ["r13"])
  // same price before and after (a variant or compare-at fix) isn't a price test
  const same = [{ ...priceChanges[0], old_value: "65.95", new_value: "65.95" }]
  assert.deepEqual(codes(run([coat], { ...ukCoats(-0.35), priceChanges: same })), ["r13"])
})

test("SOP hard rules still draft right after a price change", () => {
  const sweater = wp("Men's Fisherman Rib Knit Sweater", "11506138218823", 0, 0, 26.6, 21)
  const priceChanges = [{ store: STORE, product_id: "11506138218823", at: "2026-12-16T09:00:00Z", kind: "price", old_value: "39.95", new_value: "44.95" }]
  assert.deepEqual(codes(run([sweater], { priceChanges })), ["r1"])
})

test("sold before but not in 30 days, ROAS since live under 1 on €50+: SOP rule 4 drafts", () => {
  const now30 = wp("Women's Satin Blouse", "1", 0, 0, 20)
  const life = [wp("Women's Satin Blouse", "1", 1, 30, 60)]
  const a = run([now30], {}, life)
  assert.deepEqual(codes(a), ["r12"])
  assert.equal(a[0].rule, "Drafting SOP rule 4")
  assert.equal(actionOf(a[0]), "draft")
})

test("sells in the 30 days but ROAS since live under 1 on €50+: SOP rule 4 drafts too (owner, 18 Dec 2026)", () => {
  const now30 = wp("Women's Long Hooded Puffer Coat", "9", 1, 85, 100)
  const life = [wp("Women's Long Hooded Puffer Coat", "9", 1, 85, 120)]
  const a = run([now30], {}, life)
  assert.deepEqual(codes(a), ["r12"])
  assert.equal(a[0].issue, "Loses money on ads since live (ROAS under 1)")
  assert.equal(actionOf(a[0]), "draft")
  // ROAS since live 1+ but 30-day under 1.9: the coach rule (price / duplicate), not a draft
  const b = run([wp("Women's Long Hooded Puffer Coat", "9", 1, 85, 60)], {}, [wp("Women's Long Hooded Puffer Coat", "9", 2, 130, 110)])
  assert.deepEqual(codes(b), ["r8"])
})

// "Back live" for products the old ROAS 1.9 rules drafted while they still sell (owner, 18 Dec 2026)
import { backLiveAlerts } from "../src/lib/product-alerts.ts"
const sign = () => "£"
const ch = (pid, at, kind, reason, by = "Product Actions (approved)", product = "P") => ({ at, store: STORE, product, product_id: pid, kind, reason, by })

test("back live: sellers drafted by the old 1.9 rules, not hand drafts, SOP drafts or still-season-over", () => {
  const d30 = [
    wp("Women's Zip-Up Jacket", "1", 2, 110, 71.3),          // owner's under-3-sales rule
    wp("Women's Fair Isle Sweater", "2", 1, 40, 28),        // Kevin's 9 Dec coach rule
    wp("Men's Stand Collar Coat", "3", 6, 360, 195.2),      // season over, Seasons page no longer backs it
    wp("Men's Fisherman Sweater", "4", 0, 0, 26.6),         // SOP rule 1
    wp("Women's Velvet Dress", "5", 1, 45, 44.1),           // drafted by hand in Shopify
    wp("Men's Waffle Tracksuit", "6", 1, 55, 29.1),         // drafted, then live again
    wp("Men's Cargo Jeans", "7", 0, 0, 30),                 // under-3 draft, but no sale in 30 days now
  ]
  const changes = [
    ch("1", "2026-12-14T15:32:00Z", "draft", "Product Actions: Owner: under 3 sales in 30 days, ROAS under 1.9"),
    ch("2", "2026-12-13T21:17:00Z", "draft", "Product Actions: Coach rule"),
    ch("3", "2026-12-15T08:20:00Z", "draft", "Product Actions: Season over (Kevin)"),
    ch("4", "2026-12-11T16:07:00Z", "draft", "Product Actions: Drafting SOP rule 1"),
    ch("5", "2026-12-14T10:00:00Z", "draft", "Changed in Shopify (found by the hourly check)", "Shopify (outside dashboard)"),
    ch("6", "2026-12-18T09:46:00Z", "draft", "Product Actions: Under 3 sales, ROAS too low"),
    ch("6", "2026-12-18T12:00:00Z", "publish", "Product Actions: back live (drafted while selling)"),
    ch("7", "2026-12-16T09:00:00Z", "draft", "Product Actions: Under 3 sales, ROAS too low"),
  ]
  const season = () => ({ category: "Coats & Jackets", status: "phase_out", growth: -0.2 })
  const a = backLiveAlerts(changes, d30, [], sign, { season })
  assert.deepEqual(a.map((x) => x.product_ids[0]).sort(), ["1", "2", "3"])
  assert.ok(a.every((x) => actionOf(x) === "republish" && x.apply.kind === "republish"))
  // still season over (-35%): the coat stays a draft; today's rules would draft #1: no back live for it
  const b = backLiveAlerts(changes, d30, [], sign, { season: () => ({ category: "Coats & Jackets", status: "phase_out", growth: -0.35 }), draftNow: new Set([`${STORE}|1`]) })
  assert.deepEqual(b.map((x) => x.product_ids[0]), ["2"])
})

test("back live uses the 30% COGS price when there is one (not while it waits 7 days)", () => {
  const d30 = [wp("Women's Zip-Up Jacket", "1", 2, 110, 71.3)]
  const changes = [ch("1", "2026-12-14T15:32:00Z", "draft", "Product Actions: Owner: under 3 sales in 30 days, ROAS under 1.9")]
  const sug = { product_name: "Women's Zip-Up Jacket", store: STORE, current_price: 54.95, suggested_price: 64.95, change_pct: 18, rule: "COGS 30%", rule_id: "cogs_target", reason: "", priority: "normal", cooldown_until: null, metrics: { roas: 1.5, be_roas: null, units_sold: 2, ad_spend: 71, margin_pct: null } }
  const [a] = backLiveAlerts(changes, d30, [sug], sign, { now: "2026-12-18T10:00:00Z" })
  assert.deepEqual([a.apply.old_price, a.apply.new_price], [54.95, 64.95])
  const [w] = backLiveAlerts(changes, d30, [{ ...sug, cooldown_until: "2026-12-20T00:00:00Z" }], sign, { now: "2026-12-18T10:00:00Z" })
  assert.equal(w.apply.new_price, undefined)
})

test("a Done mark on a price change covers that price only: the next raise shows again (W&F, 18 Dec 2026)", async () => {
  const { alertDoneKey, markedDone } = await import("../src/lib/product-alerts.ts")
  const raise = (p) => ({ id: "price-up|Walsh & Farley|Men's Slim Cargo Trousers", store: "Walsh & Farley", product_ids: ["1"], apply: { kind: "price", new_price: p } })
  const old = new Set([alertDoneKey(raise(43.95))])
  assert.equal(markedDone(raise(43.95), old), true)
  assert.equal(markedDone(raise(59.95), old), false)
  // marks from before 18 Dec had no price in them: they no longer hide a price change
  assert.equal(markedDone(raise(59.95), new Set(["alert:price-up|Walsh & Farley|Men's Slim Cargo Trousers:done"])), false)
  // other alerts keep their old key
  const draft = { id: "r1|Walsh & Farley|1|r1", store: "Walsh & Farley", product_ids: ["1"], apply: { kind: "draft" } }
  assert.equal(alertDoneKey(draft), "alert:r1|Walsh & Farley|1|r1:done")
})

// All products says the same as To do, and the review texts are true (audit, 22 Dec 2026)
import { productStatuses } from "../src/lib/product-alerts.ts"

test("a seller whose season is over is Draft in All products too", () => {
  const input = { d30: [coat], d14: [coat], d7: [], prev7: [], stores, life: [coat], now: "2026-12-18T10:00:00Z", ...ukCoats(-0.35) }
  assert.equal(productStatuses(input, buildAlerts(input)).get(`${STORE}|${coat.product_name}`).verdict, "draft")
})

test("sold before, 0 sales in 30 days: the text says so, never 'ROAS is 1.9 or higher'", () => {
  const life = [wp("Men's Rib Sweater", "8", 4, 330, 220)] // ROAS 1.5 since live, so no hard rule
  const check = (spend30, spend14, spend7, prev7) => {
    const w = (spend) => [{ ...wp("Men's Rib Sweater", "8", 0, 0, spend, 400), roas: 0 }] // cheap clicks: rule 5 stays out
    return buildAlerts({ d30: w(spend30), d14: w(spend14), d7: w(spend7), prev7: w(prev7), stores, life, now: "2026-12-18T10:00:00Z" })
  }
  for (const [rule, a] of [["r10", check(80, 30, 15, 15)], ["r7", check(150, 110, 60, 50)]]) {
    assert.deepEqual(codes(a), [rule])
    assert.equal(actionOf(a[0]), "watch") // same action as before: only the words changed
    const text = [a[0].issue, ...a[0].why, a[0].fix].join(" ")
    assert.match(text, /Sold before \(4 since live\), 0 sales in the last 30 days on £(80\.00|150) ad spend/)
    assert.doesNotMatch(text, /ROAS is 1\.9 or higher|don't draft it|Keep it live \(/)
  }
  // a product that does sell keeps its text
  const s = wp("Men's Rib Sweater", "8", 3, 160, 80, 400), none = { ...wp("Men's Rib Sweater", "8", 0, 0, 10), roas: 0 }
  const sells = buildAlerts({ d30: [s], d14: [none], d7: [none], prev7: [none], stores, life, now: "2026-12-18T10:00:00Z" })
  assert.match(sells[0].fix, /Kevin keeps 1\.9\+ ROAS products live/)
})
