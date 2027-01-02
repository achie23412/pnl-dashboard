// Fulfillment Risks shows only what still goes through ShipGoods, and its products are the to-do's own list (owner, 2 Jan
// 2027: "go fix all"). The real page, the real to-do rules and the real /api/supply-chain; ShipGoods' answers are made up.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("react", ["useState", "useEffect", "useMemo", "useCallback", "useRef", "Fragment"]) // this page also uses Fragment
stub("@/components/ui", ["Panel", "Badge", "Button", "Notice", "Loading", "EmptyState", "TH", "TD", "ROW_BORDER"])
stub("@/components/Section", ["More"])
stub("@/components/PageShell", ["PageShell"])
stub("@/components/FixBanner", ["FixBanner"])
stub("@/components/OrderRefundBadge", ["OrderRefundBadge"])
stub("@/lib/live", ["useLiveReload"])
stub("@/lib/shipgoods", ["fetchOrders", "fetchProducts", "fetchSummary", "resolveStore"])
stub("@/lib/usadrop-switch", ["loadUsadropSwitch", "isUsadropOrderNo"])
stub("next/cache", ["revalidateTag", "unstable_cache"])

const LUME = "LUMEGLASSES", WF = "Walsh & Farley", CC = "Carter & Collins"
const order = (store, n, status = "trace_added", o = {}) => ({ order_id: `${store}${n}`, order_number: String(n), store, status, problem: status, amount: 5, currency: "USD", created_at: "2026-12-20T10:00:00Z", updated_at: "2026-12-20T10:00:00Z", age_hours: 60, quote_pending: false, trackings: [], ...o })
const stock = (name, variant, n, risk = n <= 5 ? "high" : "medium") => ({ name, variant, stock: n, unit_price: 3, countries: [], updated_at: "2026-12-30T10:00:00Z", risk, reasons: [`${n} left`] })
const PRODUCTS = [stock("Semi ", "Black", -2), stock("Semi", "Red", 5), stock("Monster", "Black", 0), stock("Malibu", "Blue", 6), stock("Old Coat", "M", 0), stock("Not Sold", "Black", 0)]
const SOLD = [{ store: LUME, title: "semi" }, { store: LUME, title: "Monster" }, { store: LUME, title: "Malibu" }, { store: WF, title: "Old Coat" }]
let orders, products, sold, tiles, title, reload
const kids = (p) => p.children ?? null
beforeEach(() => {
  orders = [order(LUME, 21130, "address_error"), order(LUME, 21131, "waiting_process"), order(LUME, 21132), order(LUME, 21133, "trace_added", { quote_pending: true }), order(WF, 1100), order(CC, 1000), order("Blinky", 5, "waiting_process")]
  products = PRODUCTS
  sold = () => Response.json({ products: SOLD })
  Object.assign(app, {
    Panel: (p) => [p.title, p.children], Badge: kids, Notice: kids, Loading: kids, More: kids, FixBanner: () => null, OrderRefundBadge: () => null, EmptyState: (p) => [p.title, p.children],
    Button: ({ children, ...p }) => ({ type: "button", props: { ...p, children } }),
    PageShell: (p) => { title = p.title; tiles = Object.fromEntries(p.stats.map((t) => [t.label, t.value])); return p.children },
    useLiveReload: (f) => { reload = f }, unstable_cache: (f) => f, revalidateTag() {},
  })
  globalThis.window = { location: { search: "" } }
  globalThis.fetch = async (u) => (String(u).includes("supply-chain") ? Response.json({ summary: { balance_usd: -10 }, orders, products_at_risk: products }) : String(u).includes("supplier-data") ? sold() : Response.json({ open: [], closed: [] }))
})
const open = async () => {
  const ui = mount((await load("src/app/fulfillment-risks/page.tsx")).default)
  await ui.settle()
  const body = (n) => (ui.all((e) => e.type === "tbody")[n]?.text || "")
  return Object.assign(ui, { stores: () => body(0), rows: () => ui.all((e) => e.type === "tr").map((e) => e.text) })
}

test("only Lumé, said in the title, and where USAdrop's orders are", async () => {
  const ui = await open()
  assert.equal(title, "Fulfillment Risks") // = the name in the menu (STYLE.md)
  assert.match(ui.text(), /Only Lumé still ships through ShipGoods\. Problems with USAdrop orders are on Supplier Chats\./)
  assert.match(ui.stores(), /^Lumé42/)
  assert.doesNotMatch(ui.stores(), /Walsh|Carter|Blinky|Healthy/)
  assert.deepEqual([tiles["Address errors"], tiles["Waiting to be processed"], tiles["Waiting for quote"], tiles["Issue rate (last 30 days)"]], ["1", "1", "1", "50.0%"])
})

test("a Google store is there while an old ShipGoods order has a problem, not for an order USAdrop ships", async () => {
  orders.push(order(WF, 1101, "address_error"), order(CC, 1200, "address_error", { usadrop: true }))
  const ui = await open()
  assert.match(ui.stores(), /Walsh & Farley21/) // 2 orders, 1 with a problem
  assert.doesNotMatch(ui.stores(), /Carter|Blinky/)
  assert.equal(tiles["Address errors"], "2")
})

test("the products are the to-do's: sold in 30 days and 5 or less in stock, and the same number", async () => {
  const ui = await open()
  const rows = ui.rows().filter((t) => /left/.test(t)).map((t) => t.replace(/ ?(Black|Red|Blue|M)[-\d].*/, ""))
  assert.deepEqual(rows, ["Semi", "Semi", "Monster"])
  assert.equal(tiles["Glasses models to restock"], "2")
  const { buildIssueTodos } = await load("src/lib/issue-todos.ts")
  const todo = buildIssueTodos({ supplyChain: { orders: [], products_at_risk: products }, supplier: { invoices: [], products: SOLD.map((p) => ({ ...p, variant_title: "", cogs_pct: null, cogs_alert: null, price_alert: null, total_qty: 1 })) } }).find((t) => t.href === "/fulfillment-risks")
  assert.equal(todo.title, "Lumé: restock 2 glasses models at ShipGoods")
})

test("what sold can't be read: said, never 'nothing to restock'; a good read later shows the list", async () => {
  for (const [answer, why] of [[() => Response.json({ error: "ShipGoods HTTP 429" }, { status: 500 }), "ShipGoods HTTP 429"], [() => new Response("<html>", { status: 504 }), "HTTP 504"], [() => Response.json({ products: [{ store: WF, title: "x" }] }), "no Lumé products in the answer"]]) {
    sold = answer
    const ui = await open()
    assert.equal(tiles["Glasses models to restock"], "—")
    assert.ok(ui.text().includes(`Glasses to restock can't be shown: what sold in the last 30 days couldn't be read (${why}).`), ui.text())
    assert.doesNotMatch(ui.text(), /No glasses to restock/)
    sold = () => Response.json({ products: SOLD })
    await reload()
    await ui.settle()
    assert.equal(tiles["Glasses models to restock"], "2")
    assert.doesNotMatch(ui.text(), /couldn't be read/)
  }
})

test("everything that sells has more than 5: that is said", async () => {
  products = [stock("Semi", "Black", 6), stock("Not Sold", "Black", 0)]
  const ui = await open()
  assert.equal(tiles["Glasses models to restock"], "0")
  assert.match(ui.text(), /No glasses to restock/)
})

test("/api/supply-chain: the same answer as before, only an order that USAdrop ships is marked", async () => {
  const raw = (no, status) => ({ order_id: String(no), external_order_no: String(no), shop_admin_id: 1, status, currency: "USD", created_at: "2026-12-20 10:00:00", updated_at: "2026-12-20 10:00:00", amounts: { product_total: 1 }, trackings: [], quote_pending: false })
  Object.assign(app, { fetchOrders: async () => [raw(1100, "address_error"), raw(1200, "address_error"), raw(1201, "waiting_process")], fetchProducts: async () => [], fetchSummary: async () => ({}), resolveStore: () => WF, loadUsadropSwitch: async () => ({}), isUsadropOrderNo: (_s, _w, n) => Number(n) >= 1133 })
  const { GET } = await load("src/app/api/supply-chain/route.ts")
  const a = await (await GET(new Request("https://dash.test/api/supply-chain"))).json()
  assert.deepEqual(a.orders.map((o) => [o.order_number, o.usadrop]).sort(), [["1100", undefined], ["1200", true]])
  assert.deepEqual([a.summary.total_orders, a.summary.address_errors, a.summary.stores[WF].issues], [2, 2, 2])
})
