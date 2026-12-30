// Which products may be picked and put live by themselves (src/lib/launch-fit.ts). Run: npm test
// Owner, 22 Dec 2026: "based on what do you pick these exact products. make that bulletproof"
import { test } from "node:test"
import assert from "node:assert/strict"
import { mainNoun, kindFor, seasonFit, unclearSet, seasonWord, seasonWindow, priceFit, SEASON_FALL } from "../src/lib/launch-fit.ts"
import { SEASON_FALL as DRAFT_FALL } from "../src/lib/product-alerts.ts"
import { SEASON_SCHEDULE, SEASON_SCHEDULE_SH } from "../src/lib/season-schedule.ts"

const today = "2026-12-22"
// Ireland, December 2026 (Seasons page data)
const k = (terms, size, status, growth, next) => ({ terms, size, status, growth, next })
const KINDS = [
  k(["jumper", "turtleneck"], 175, "at_peak", -0.52, 1.04),
  k(["trousers"], 13, "evergreen", -0.06, 0.95),
  k(["ankle boots"], 30, "phase_out", -0.29, 1.1),
  k(["boots"], 183, "at_peak", -0.39, 0.94),
  k(["velvet dress"], 5, "phase_out", -0.7, 0.71),
  k(["midi dress"], 30, "off_season", 0.46, 0.5),
  k(["wedding guest dress"], 23, "list_now", 0.7, 0.8),
  k(["leather jacket"], 31, "phase_out", -0.16, 1.2),
]
const fit = (title, day = today, dates = SEASON_SCHEDULE) => seasonFit({ title, kinds: KINDS, dates, today: day })

test("the type is the product itself, not the first clothing word in a list", () => {
  assert.equal(mainNoun("Women's Floral Midi Dress and Cropped Jacket Set – Wedding Guest").type, "Dresses")
  assert.equal(mainNoun("Women's Floral Midi Dress Set with Cropped Jacket – V Neck").type, "Dresses")
  assert.equal(mainNoun("Men's Oversized Tracksuit Set – Pullover Hoodie Wide Leg Joggers").type, "Activewear")
  assert.equal(mainNoun("Women's Belted Leather Trench Jacket").type, "Coats & Jackets")
  assert.equal(mainNoun("Belted Shirt Dress").type, "Dresses")
})

test("short sleeve is no shorts, flat front no flats", () => {
  assert.equal(mainNoun("Men's Short Sleeve Shirt").type, "Tops")
  assert.equal(mainNoun("Men's Flat Front Chinos").type, "Trousers")
  assert.equal(seasonWord("Men's Short Sleeve Shirt"), null)
  assert.equal(seasonWord("Men's Vintage Wash Cargo Shorts"), "summer")
})

test("linen trousers are held in December and open 5 weeks before the summer list date", () => {
  const f = fit("Men's Linen Trousers – Relaxed Fit Tapered Leg")
  assert.equal(f.hold, true)
  assert.match(f.tag, /from 25 Feb/)
  assert.equal(fit("Men's Linen Trousers", "2027-02-24").hold, true)
  assert.equal(fit("Men's Linen Trousers", "2027-02-25").hold, false)
  assert.equal(fit("Men's Linen Trousers", "2027-07-31").hold, false)
  assert.equal(fit("Men's Linen Trousers", "2027-08-01").hold, true)
})

test("a puffer jacket is open in December, across New Year, and held in spring", () => {
  assert.equal(seasonWindow("winter", SEASON_SCHEDULE, today).open, true)
  assert.equal(seasonWindow("winter", SEASON_SCHEDULE, "2027-01-15").open, true)
  assert.equal(seasonWindow("winter", SEASON_SCHEDULE, "2027-02-01").open, false)
  assert.deepEqual(seasonWindow("winter", SEASON_SCHEDULE, "2026-09-09"), { open: false, opens: "2026-09-10" })
})

test("Australia has summer now", () => {
  assert.equal(fit("Men's Linen Trousers", today, SEASON_SCHEDULE_SH).hold, false)
  assert.equal(fit("Men's Hooded Puffer Jacket", today, SEASON_SCHEDULE_SH).hold, true)
})

test("a jumper is not held: searches halve after Christmas, to a normal month", () => {
  const f = fit("Men's Cashmere Turtleneck Sweater – Long Sleeve")
  assert.equal(f.hold, false)
  assert.equal(f.mult, 0.7)
})

test("season over: 30%+ down and under a normal month", () => {
  const f = fit("Women's Velvet Dress – Long Sleeve")
  assert.equal(f.hold, true)
  assert.equal(f.tag, "Season over")
})

test("off-season by searches never holds a product", () => {
  assert.equal(fit("Women's Floral Midi Dress").hold, false)
})

test("the most exact search term wins", () => {
  assert.equal(kindFor("Women's Midi Dress – Wedding Guest", KINDS).term, "wedding guest dress")
  assert.equal(kindFor("Men's Lace Up Ankle Boots", KINDS).term, "ankle boots")
  assert.equal(fit("Women's Floral Midi Dress Set with Jacket – Wedding Guest").mult, 1.6)
})

test("no search data: nothing is guessed", () => {
  assert.equal(fit("Men's Waffle Knit Quarter Zip Hoodie"), null)
  assert.equal(seasonFit({ title: "Women's Velvet Dress", kinds: null, dates: SEASON_SCHEDULE, today }), null)
})

test("price: held over 2x the highest price that sold, needs 30 sales", () => {
  const sold = [{ price: 103, units: 4 }, { price: 45, units: 60 }]
  assert.deepEqual(priceFit(354.95, sold), { hold: true, top: 103 })
  assert.equal(priceFit(64.95, sold).hold, false)
  assert.equal(priceFit(206, sold).hold, false)
  assert.equal(priceFit(354.95, [{ price: 103, units: 4 }]), null)
  assert.equal(priceFit(null, sold), null)
})

test("the same 30% line as the drafting rule", () => assert.equal(SEASON_FALL, DRAFT_FALL))

test("a plural search term matches its product: dresses is a dress (audit, 22 Dec 2026)", () => {
  assert.equal(mainNoun("Women's Midi Dresses").type, "Dresses")
  const maxi = [k(["maxi dresses"], 40, "phase_out", -0.6, 0.6)]
  assert.equal(kindFor("Women's Floral Maxi Dress", maxi)?.term, "maxi dresses")
  assert.equal(seasonFit({ title: "Women's Floral Maxi Dress", kinds: maxi, dates: SEASON_SCHEDULE, today }).tag, "Season over")
})

test("booties and wedges are shoes, a sundress is a dress; a wedge sole is no wedge", () => {
  assert.equal(mainNoun("Women's Suede Booties").type, "Shoes")
  assert.equal(mainNoun("Women's Platform Wedges").type, "Shoes")
  assert.equal(mainNoun("Floral Sundress").type, "Dresses")
  assert.equal(mainNoun("Knitted Dress Wedge Print").type, "Dresses")
})

test("fur-free is not a winter word, fur is", () => {
  assert.equal(seasonWord("Fur-Free Cotton Shirt"), null)
  assert.equal(seasonWord("Fur Free Cotton Shirt"), null)
  assert.equal(seasonWord("Women's Faux Fur Collar Coat"), "winter")
})

test("a set that doesn't say what it is is unclear; one that does, or no set at all, is not (owner, 30 Dec 2026)", () => {
  for (const t of ["Floral Embroidered Mesh Two Piece Set", "Women's Knitted Co-ord", "Lace 2-Piece Outfit"]) assert.equal(unclearSet(t), true, t)
  for (const t of ["Floral Mesh Two Piece Set – Off Shoulder Top Maxi Skirt", "Men's Tracksuit Set", "Waistcoat Two Piece Set", "Loungewear Set", "Men's Wool Waistcoat", "Gold Necklace"]) assert.equal(unclearSet(t), false, t)
})
