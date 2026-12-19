// Size chart labels: every letter size shows its market number (owner, 19 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { auLabel, chartLabel, ownMarketLabels, letterSize, sizeFixFor, standardSize, SIZE_ORDER } from "../src/lib/size-format.ts"
import { dropRepeatedColumns } from "../src/lib/chart-clean.ts"

test("XS has its number in every store, like the other sizes", () => {
  assert.equal(chartLabel("Carter & Collins", "XS"), "XS (UK 6/8)")
  assert.equal(chartLabel("Walsh & Farley", "xs"), "XS (UK 6/8)")
  assert.equal(chartLabel("Susan & Allen", "XS"), "XS (US 0-2)")
  assert.equal(chartLabel("Walsh & Farley", "S"), "S (UK 8/10)")
  for (const st of ["Carter & Collins", "Walsh & Farley", "Susan & Allen"]) for (const l of SIZE_ORDER) assert.match(chartLabel(st, l), /^\w+ \((UK|US) \d/)
})
test("a label that is already right stays the same; a chest size in the name becomes the store's number", () => {
  for (const l of ["XS (UK 6/8)", "2XL (UK 16/18)"]) assert.equal(chartLabel("Carter & Collins", l), l)
  assert.equal(chartLabel("Susan & Allen", "XS (US 0-2)"), "XS (US 0-2)")
  assert.equal(chartLabel("Susan & Allen", "2XS (US 00)"), "2XS (US 00)")
  assert.equal(chartLabel("Walsh & Farley", "S | 35 - 38"), "S (UK 8/10)")
  assert.equal(chartLabel("Walsh & Farley", "2XL / 48 - 52"), "2XL (UK 16/18)")
})
test("shoe, waist and double sizes are left alone", () => {
  for (const l of ["UK 6", "UK 6 / EU 39", "32", "36 Regular", "S/M", "39 (5)", "One Size", "1XL (US 18–20)"]) {
    assert.equal(letterSize(l), null, l)
    assert.equal(chartLabel("Carter & Collins", l), l)
  }
})
test("size buttons with a chest size or two countries' letters get the plain letter, through Product Actions", () => {
  const fix = (store, ...values) => sizeFixFor([{ name: "Size", values }], store)
  assert.deepEqual(fix("Walsh & Farley", "XS | 32 - 34", "S | 35 - 38", "2XL | 48 - 52").to, ["XS", "S", "2XL"])
  assert.deepEqual(fix("Susan & Allen", "S / UK XS", "M / UK S", "2XL / UK XL").to, ["S", "M", "2XL"])
  assert.deepEqual(fix("Carter & Collins", "S / UK XS", "M / UK S", "2XL / UK XL").to, ["XS", "S", "XL"])
  assert.equal(fix(undefined, "S / UK XS", "M / UK S"), null)
  const w = fix("Susan & Allen", "Small", "Medium", "Large", "X-Large", "1XL", "2XL", "3XL")
  assert.deepEqual(w.to, ["S", "M", "L", "XL", "1XL", "2XL", "3XL"]); assert.equal(w.reorder, false)
  // Not readable for sure: left alone
  assert.equal(fix("Susan & Allen", "XS", "S", "M", "L", "XL", "1X", "2X", "3X"), null)
  assert.equal(fix("Carter & Collins", "XS-S", "S", "M", "L", "XL"), null)
  assert.equal(fix("Susan & Allen", "34 Short", "36 Regular"), null)
})
test("the chart rules never rename a variant size on the product", () => {
  for (const l of ["7XL", "8XL"]) {
    assert.equal(standardSize(l), l)
    assert.equal(sizeFixFor([{ name: "Size", values: [l, "S"] }]), null)
  }
  assert.equal(sizeFixFor([{ name: "Size", values: ["XS", "S", "M", "L", "XL", "2XL"] }]), null)
  assert.equal(chartLabel("Walsh & Farley", "8XL"), "8XL (UK 28/30)")
  assert.equal(chartLabel("Walsh & Farley", "XS | 32 - 34"), "XS (UK 6/8)")
})
test("a product's own numbers keep their value, in the store's style", () => {
  const C = "Carter & Collins", S = "Susan & Allen"
  const T = [
    [C, "M (UK 12–14 / US 8–10)", "M (UK 12/14)"], [C, "XS (UK 4–6 / US 0–2)", "XS (UK 4/6)"], [C, "XL (UK 20 / US 16)", "XL (UK 20)"],
    [C, "XXL (UK 20–22 / US 16–18)", "2XL (UK 20/22)"], [C, "UK 6 / US 2 (S)", "S (UK 6)"], [C, "UK 6 / XS", "XS (UK 6)"],
    [C, "M (EU 48–50)", "M (UK 10/12)"], [C, "XS-S", "XS-S (UK 6/10)"],
    [S, "XS-S", "XS-S (US 0-6)"], [S, "M (US 6-8 / UK 10-12 / EU 38-40)", "M (US 6-8)"], [S, "US 4~6 / UK 8~10 (S)", "S (US 4-6)"],
    [S, "US 2 (S)", "S (US 2)"], [S, "Small (US 6)", "S (US 6)"], [S, "X-Large (US 16)", "XL (US 16)"], [S, "1XL (US 18–20)", "1XL (US 18-20)"],
    [S, "1X (US 16–18)", "1X (US 16-18)"], [S, "PS (US 6–8)", "PS (US 6-8)"], [S, "XXS (US 0–2)", "2XS (US 0-2)"], [S, "XS (US 00–0)", "XS (US 00-0)"],
    [S, "US 2 / AU 6 (XS)", "XS (US 2)"], [S, "S (UK 38)", "S (US 38)"], [S, "S / UK XS", "S (US 4-6)"],
  ]
  for (const [st, a, b] of T) { assert.equal(chartLabel(st, a), b, a); assert.equal(chartLabel(st, b), b, `${b} twice`) }
  // Shoes, waists and suits stay as they are
  for (const st of [C, S, "Walsh & Farley"]) for (const l of ["UK 5 / EU 38", "UK 5 / US 7", "US 7", "US Women 8 / Men 6", "32S/26W (slim)", "1W", "30", "36 Regular", "5 (US 7)"]) assert.equal(chartLabel(st, l), l)
})

test("a shoe chart shows the store's own size next to the one on the button, only in the chart", () => {
  const cols = ["Foot Length", "UK", "EU"]
  const one = (store, size, uk, c = cols) => ownMarketLabels(store, c, [[size, "24", uk, "38"]])[0][0]
  assert.equal(one("Carter & Collins", "7", "5"), "7 (UK 5)")
  assert.equal(one("Carter & Collins", "AU 7.5", "5.5"), "AU 7.5 (UK 5.5)")
  assert.equal(one("Walsh & Farley", "US 4.5", "3.5"), "US 4.5 (UK 3.5)")
  assert.equal(one("Carter & Collins", "39 (5)", "5"), "39 (UK 5)")
  assert.equal(one("Walsh & Farley", "6.5", "6.5"), "UK 6.5")
  // already right, a letter, no number in the UK column, no such column, another market's store: unchanged
  assert.equal(one("Carter & Collins", "UK 5", "5"), "UK 5")
  assert.equal(one("Carter & Collins", "M", "10"), "M")
  assert.equal(one("Carter & Collins", "7", "-"), "7")
  assert.equal(one("Carter & Collins", "7", "5", ["Foot Length", "US", "EU"]), "7")
  assert.equal(one("Helen Downey", "AU 7", "5"), "AU 7")
  // the Product Actions scan and a second save leave the new labels alone
  for (const l of ["7 (UK 5)", "AU 7.5 (UK 5.5)", "US 4.5 (UK 3.5)", "39 (UK 5)", "UK 6.5"]) assert.equal(chartLabel("Carter & Collins", l), l)
  assert.equal(sizeFixFor([{ name: "Size", values: ["5", "6", "7"] }]), null)
})

test("a letter size shows the competitor's own number for the market, and its column then goes", () => {
  const fold = (store, cols, rows) => { const r = rows.map((x) => [chartLabel(store, x[0]), ...x.slice(1)]); return dropRepeatedColumns(cols, ownMarketLabels(store, cols, r)) }
  const men = fold("Walsh & Farley", ["UK Size", "EU Size", "Chest"], [["S", "36–38", "46", "92"], ["M", "38-40", "48", "96"], ["XL", "44/46", "52", "104"]])
  assert.deepEqual(men.columns, ["EU Size", "Chest"])
  assert.deepEqual(men.rows.map((r) => r[0]), ["S (UK 36/38)", "M (UK 38/40)", "XL (UK 44/46)"])
  const coat = fold("Carter & Collins", ["UK", "Bust"], [["S", "8–10", "96"], ["M", "12–14", "100"]])
  assert.deepEqual(coat, { columns: ["Bust"], rows: [["S (UK 8/10)", "96"], ["M (UK 12/14)", "100"]], dropped: ["UK"] })
  const us = fold("Susan & Allen", ["US", "Bust"], [["S", "4", "96"], ["M", "6", "100"]])
  assert.deepEqual(us.rows, [["S (US 4)", "96"], ["M (US 6)", "100"]])
  // another market's column, or a row without a number: our standard numbers, nothing dropped
  assert.deepEqual(fold("Carter & Collins", ["US", "Bust"], [["S", "4", "96"], ["M", "6", "100"]]).rows[1], ["M (UK 10/12)", "6", "100"])
  assert.deepEqual(fold("Carter & Collins", ["UK", "Bust"], [["S", "8", "96"], ["M", "-", "100"]]).dropped, [])
  // a later check leaves these labels alone
  for (const l of ["S (UK 36/38)", "M (UK 12)"]) { assert.equal(chartLabel("Walsh & Farley", l), l); assert.ok(letterSize(l)) }
})

test("Helen Downey's women's chart rows get the AU number, men's stay the letter", () => {
  const one = (t, s) => auLabel(t, chartLabel("Helen Downey", s))
  assert.equal(one("Women’s Floral Midi Dress", "S"), "S (AU 8)")
  assert.equal(one("Women's Floral Midi Dress", "3XL"), "3XL (AU 18)")
  assert.equal(one("Men's Polo", "S"), "S")
  assert.equal(one("Women's Suede Loafers", "AU 7"), "AU 7")
  // a second save and the Product Actions scan leave it alone
  assert.equal(one("Women's Floral Midi Dress", "S (AU 8)"), "S (AU 8)")
  assert.equal(chartLabel("Helen Downey", "S (AU 8)"), "S (AU 8)")
})
