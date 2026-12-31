// Amounts typed by hand on Cashflow, and the "!" of a store on Profit & Loss (31 Dec 2026). Amounts are made up.
import test from "node:test"
import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { readFileSync } from "node:fs"
import { load } from "./helpers/app.mjs"

const { typedAmount, amountText } = await load("src/lib/typed-amount.ts")
const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")

test("the Dutch and the English way of writing an amount, with and without cents", () => {
  const good = { "12.345,67": 12345.67, "12,345.67": 12345.67, "12.345": 12345, "12,345": 12345, "1.234.567,8": 1234567.8, "1,234,567": 1234567, "12345,67": 12345.67, "12345.67": 12345.67,
    "1234,5": 1234.5, "0,99": 0.99, "0": 0, "007": 7, "€ 1.250,00": 1250, "-12.345,67": -12345.67, "-5": -5 }
  for (const [t, n] of Object.entries(good)) assert.equal(typedAmount(t), n, t)
})
test("anything that can be read in two ways, or not at all, is not read", () => {
  for (const t of ["", "-", ".", "1.234.56", "12.34,567", "1234.567", "0.123", "1,234,56", "12.345.67", "1.2345", "1..2", "5-", "1.234,567,89", "abc", "1.234.567.8"]) assert.equal(typedAmount(t), null, t)
})
test("a saved amount in the box always reads back as itself", () => {
  for (const n of [12345.678, 0.125, 1234.5, -88.888, 0, 1e6]) assert.equal(typedAmount(amountText(n)), Math.round(n * 100) / 100)
})

// ── The box itself, without a browser: useState by hand, the component called again after every step ──
const React = createRequire(import.meta.url)("react")
const { AmountInput } = await load("src/components/cashflow/AmountInput.tsx")
const box = (start) => {
  const cells = [], out = { saved: [], closed: 0 }, props = { start, className: "", onSave: async (v) => { out.saved.push(v) }, onClose: () => { out.closed++ } }
  const inner = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED.ReactCurrentDispatcher
  const draw = () => {
    let i = 0
    const before = inner.current
    inner.current = { useState: (first) => { const k = i++; if (!(k in cells)) cells[k] = first; return [cells[k], (v) => { cells[k] = v }] } }
    try { return [].concat(AmountInput(props).props.children) } finally { inner.current = before }
  }
  return Object.assign(out, { type: (value) => draw()[0].props.onChange({ target: { value } }), leave: () => draw()[0].props.onBlur(), key: (key) => draw()[0].props.onKeyDown({ key }), value: () => draw()[0].props.value, text: () => draw()[1]?.props?.children || "" })
}
test("the box saves what was typed and closes", async () => {
  const b = box("88.5"); assert.equal(b.value(), "88.5")
  b.type("€12.345,67"); await b.leave()
  assert.deepEqual([b.saved, b.closed], [[12345.67], 1])
})
test("an amount that can't be read keeps the box open and says so, until it is typed again", async () => {
  const b = box(""); b.type("1.234.56"); await b.leave()
  assert.deepEqual([b.saved, b.closed, b.text(), b.value()], [[], 0, "Can't read this amount", "1.234.56"])
  b.type("1.234,56"); assert.equal(b.text(), ""); await b.key("Enter")
  assert.deepEqual([b.saved, b.closed], [[1234.56], 1])
})
test("Escape or an empty box closes without saving", async () => {
  const a = box("5"); a.type("9"); a.key("Escape"); const b = box("5"); b.type(""); await b.leave()
  assert.deepEqual([a.saved, a.closed, b.saved, b.closed], [[], 1, [], 1])
})

test("every amount box on Cashflow reads it this way, and a save that failed is said", () => {
  const page = src("app/cashflow/page.tsx"), simple = src("components/cashflow/SimpleBalance.tsx")
  for (const f of [page, simple]) { assert.doesNotMatch(f, /replace\(",", "\."\)/); assert.match(f, /<AmountInput /); assert.match(f, /typedAmount\(amount\)/) }
  assert.match(page, /if \(!r\.ok\) throw new Error\(\(await r\.json\(\)\.catch\(\(\) => null\)\)\?\.error[^\n]*\n\s+setManual/)
  assert.match(page, /setSaveError\(`/); assert.match(page, /\{saveError && <Notice tone="error">\{saveError\}<\/Notice>\}/)
})
test("Profit & Loss looks for open orders with the store's key, not with the name it shows", () => {
  const page = src("app/profit-loss/page.tsx")
  assert.doesNotMatch(page, /openOf\(label\)/) // "Maeve & Shelby" is saved as Helen Downey: its "!" never came
  assert.match(page, /row\(storeLabel\(s\.store\), s\.line, false, [^)]*, s\.store\)/)
  assert.match(page, /openOf\(store\) > 0 && <span/)
  assert.match(page, /noDataStores\.map\(storeLabel\)\.join/) // the line under the table named the old store
})
