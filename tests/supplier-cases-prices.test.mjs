// Supplier Cases when the supplier prices can't be read: the page says so instead of "0 overcharged" or "No supplier
// cases" (31 Dec 2026). The real page; its two answers are made up.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("@/components/ui", ["Panel", "Badge", "Button", "Notice", "Loading", "EmptyState", "TH", "TD", "ROW_BORDER"])
stub("@/components/PillSelect", ["PillSelect", "FilterBar"])
stub("@/components/FilterSelect", ["FilterSelect", "EMPTY_FILTER", "passes"])
stub("@/components/Section", ["More"])
stub("@/components/PageShell", ["PageShell"])
stub("@/lib/live", ["useLiveReload"])
const kids = (p) => p.children ?? null
const PRODUCT = { title: "Wrap Dress", store: "Lumé", cogs_pct: 20, price_alert: "above quote", total_qty: 4, avg_cost: 9, sale_price: 50, quote_price: 8 }
let orders, prices, tiles, reload
beforeEach(() => {
  orders = []
  prices = () => Response.json({ products: [PRODUCT] })
  Object.assign(app, {
    Panel: kids, Badge: kids, Notice: kids, Loading: kids, FilterBar: kids, More: kids, PillSelect: () => null, FilterSelect: () => null, passes: () => true, EMPTY_FILTER: () => ({}),
    Button: ({ children, ...p }) => ({ type: "button", props: { ...p, children } }), EmptyState: (p) => [p.title, p.children],
    PageShell: (p) => { tiles = Object.fromEntries(p.stats.map((t) => [t.label, t.value])); return p.children },
    useLiveReload: (f) => { reload = f },
  })
  globalThis.window = { location: { search: "" } }
  globalThis.fetch = async (u) => (String(u).includes("supply-chain") ? Response.json({ summary: { address_errors: 0, waiting_process: 0, quote_pending: 0, stores: {} }, orders }) : prices())
})
const open = async () => { const ui = mount((await load("src/app/supplier-cases/page.tsx")).default); await ui.settle(); return ui }

test("prices read: the overcharged product is there, no warning", async () => {
  const ui = await open()
  assert.equal(tiles["Overcharged products"], "1")
  assert.doesNotMatch(ui.text(), /couldn't be read/)
})

test("prices not read: said on the page, never 0 and never 'No supplier cases'", async () => {
  for (const [answer, why] of [
    [() => Response.json({ error: "ShipGoods HTTP 429" }, { status: 500 }), "ShipGoods HTTP 429"],
    [() => new Response("<html>timeout</html>", { status: 504 }), "HTTP 504"],
    [() => Response.json({}), "no products in the answer"],
  ]) {
    prices = answer
    const ui = await open()
    assert.equal(tiles["Overcharged products"], "—")
    assert.ok(ui.text().includes(`Prices couldn't be read, overcharged products are missing: ${why}`), ui.text())
    assert.doesNotMatch(ui.text(), /No supplier cases/)
  }
})

test("the other cases still show, and a good read later clears the warning", async () => {
  orders = [{ store: "Lumé", status: "address_error", age_hours: 1 }]
  prices = () => new Response("", { status: 502 })
  const ui = await open()
  assert.equal(tiles["Open cases"], "1")
  prices = () => Response.json({ products: [] })
  await reload()
  await ui.settle()
  assert.equal(tiles["Overcharged products"], "0")
  assert.doesNotMatch(ui.text(), /couldn't be read/)
})

test("a live reload without the prices keeps the list that is there", async () => {
  const ui = await open()
  prices = () => new Response("", { status: 502 })
  await reload()
  await ui.settle()
  assert.equal(tiles["Overcharged products"], "1")
  assert.doesNotMatch(ui.text(), /couldn't be read/)
})
