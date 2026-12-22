// Pages that reload by themselves keep what is on screen: no spinner, no cleared list, and a failed read changes nothing.
// The heavy ones skip the 3-minute tick (audit, 22 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

const src = (p) => readFileSync(new URL(`../src/${p}`, import.meta.url), "utf8")
const PAGES = {
  "components/product-actions/DraftedSpendPanel.tsx": "load",
  "components/product-actions/DraftingTab.tsx": "fetchProducts",
  "components/product-actions/TrendTab.tsx": "load",
  "app/insights/page.tsx": "load",
}

test("each page reloads silently on a change, not on every tick", () => {
  for (const [file, fn] of Object.entries(PAGES)) assert.ok(src(file).includes(`useLiveReload((reason) => (reason === "tick" ? undefined : ${fn}(true)))`), file)
})

test("a click on Refresh is never silent (the click event would count as silent = true)", () => {
  for (const [file, fn] of Object.entries(PAGES)) assert.ok(!src(file).includes(`onClick={${fn}}`) && !src(file).includes(`useEffect(${fn},`), file)
})

test("clearing the screen and showing a failed read happen only when it isn't silent", () => {
  for (const [file, clear, failed] of [
    ["components/product-actions/DraftingTab.tsx", "if (!silent) { setLoading(true); setError(null) }", "if (!silent) setError("],
    ["components/product-actions/TrendTab.tsx", "if (!silent) { setRows(null); setError(null) }", "if (!silent) setError("],
    ["app/insights/page.tsx", "if (!silent) { setProducts(null); setIns(null); setError(null); setOpen(null); setNames({}) }", "if (!silent && asked.current === mine) setError("],
  ]) {
    assert.ok(src(file).includes(clear), file)
    assert.ok(src(file).includes(failed), file)
  }
  assert.ok(src("components/product-actions/DraftedSpendPanel.tsx").includes("silent && old && !old.error && next.error ? old : next"))
})

test("Google's 'not checked' store is shown next to the other stores' list", () => {
  assert.ok(src("components/product-actions/DraftedSpendPanel.tsx").includes("Not checked: {res.note}"))
})
