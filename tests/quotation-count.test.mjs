// The number in the menu for Ready for Quotation is the one on the page's "To quote" tab, from one small answer, and a
// price typed with a comma keeps it (31 Dec 2026). The real page, route and live-quote-rows.ts; the database, the stores
// and USAdrop's prices are fake.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { app, stub, load, fakeDb } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("@/components/ui", ["Panel", "Badge", "Button", "Notice", "Loading", "EmptyState", "TH", "TD", "ROW_BORDER"])
stub("@/components/PillSelect", ["PillSelect", "FilterBar"])
stub("@/components/motion", ["SlidingTabs", "PickLine"])
stub("@/components/Section", ["More", "FoldLine"])
stub("@/components/icons", ["LineIcon"])
stub("@/components/PageShell", ["PageShell"])
stub("@/components/ResearchFlow", ["ResearchFlow"])
stub("@/components/HeroCard", ["HeroCard"])
stub("@/lib/live", ["useLiveReload", "isUserEditing"])
stub("@/lib/auth-role", ["getRole"])
stub("@/lib/supabase", ["getServiceClient"])
stub("@/lib/listing-workflow", ["WORKFLOW_STORES"])
stub("next/cache", ["revalidateTag", "unstable_cache"])
stub("@/lib/pnl-refresh", ["kickPnl"])
stub("@/lib/draft-kick", ["kickDraftPrices"])
stub("@/lib/usadrop-prices", ["loadUsadropPrices", "clearUsadropPrices", "selectUsadropPrices"])
stub("@/lib/google-product-metrics", ["googleProductMetrics"])
stub("@/lib/our-prices", ["ourPricesNow"])
stub("@/lib/case-run", ["casesNow"])
stub("@/lib/case-costs", ["quotationAlert", "latestUrgent"])
stub("@/lib/usadrop-quote-sheet", ["importSheetQuotes", "applyQuoteAnswers", "checkSheetAccess", "cleanQuoteSheet", "QUOTE_SHEET_URL", "STORE_COUNTRY"])
stub("@/lib/deleted-quotes", ["dropDeletedQuotes"])
stub("@/lib/usadrop-api", ["syncUsadropOrders", "lastUsadropOrderSync", "usadropLoginSet"])

const WF = "Walsh & Farley", KEY = "quote-live-list"
const comp = (n) => `https://shop.test/products/${n}`
const quote = (n, o = {}) => ({ id: `${WF}|${comp(n)}`, store: WF, source_url: comp(n), title: n, image: null, variants: [], added_at: "2026-12-30", status: "waiting", ...o })
const kids = (p) => p.children ?? null
let db, feed, prices, shopCalls, sent
beforeEach(() => {
  shopCalls = 0; sent = []
  feed = { "walshandfarley.com": ["a", "b", "l1", "priced"] }
  prices = { rows: [{ store: WF, product_id: "priced", price_usd: 10, updated_by: "invoice" }] }
  db = fakeDb({
    sync_status: [{ key: "product-quotations", result: { items: [quote("l1"), quote("new"), quote("gone", { deleted_at: "2026-12-30" }), quote("done", { status: "quoted", unit_usd: 9 })] } }],
    listing_jobs: [{ id: 1, store: WF, source_url: comp("l1"), shopify_product_id: "l1", status: "published" }],
  })
  Object.assign(app, {
    Panel: kids, Badge: kids, Notice: kids, Loading: kids, EmptyState: (p) => p.title, FilterBar: (p) => [p.right, p.children], PillSelect: () => null, PickLine: () => null, More: kids, FoldLine: kids, LineIcon: () => null,
    Button: ({ children, ...p }) => ({ type: "button", props: { ...p, children } }), PageShell: kids, ResearchFlow: () => null, HeroCard: () => null, useLiveReload: () => {}, isUserEditing: () => false,
    SlidingTabs: ({ tabs }) => tabs.map((t) => ({ type: "tab", props: { id: t.value, count: t.count } })),
    getRole: async () => "owner", getServiceClient: () => db, revalidateTag() {}, loadUsadropPrices: async () => prices, googleProductMetrics: async () => ({ rows: [], errors: [] }),
    ourPricesNow: async () => ({ prices: {}, errors: [] }), lastUsadropOrderSync: async () => null, usadropLoginSet: () => false,
  })
  // The page asks the real route; the stores answer from `feed`
  globalThis.fetch = async (u) => {
    const url = new URL(u, "https://dash.test")
    if (url.pathname === "/api/quotations") return ask(url.search)
    if (url.pathname === "/products.json") {
      shopCalls++
      const list = feed[url.hostname]
      return list === null ? new Response("busy", { status: 503 }) : Response.json({ products: (list || []).map((id) => ({ id, title: id, handle: id, images: [], variants: [{ title: "M", price: "50", compare_at_price: null }] })) })
    }
    return Response.json({ date: "2026-12-31", rates: { EUR: 0.9, GBP: 0.8, AUD: 1.5 } })
  }
  globalThis.window = { location: { search: "" }, dispatchEvent: (e) => { sent.push([e.type, e.detail]) } }
})
const ask = async (search) => (await load("src/app/api/quotations/route.ts")).GET({ nextUrl: new URL(`https://dash.test/api/quotations${search}`) })
const count = async () => { const r = await ask("?count=1"); return { status: r.status, ...(await r.json()) } }
const saved = () => db.tables.sync_status.find((r) => r.key === KEY)

test("the menu's number is the page's: live products without a price, then new listings", async () => {
  const ui = mount((await load("src/app/quotations/page.tsx")).default)
  await ui.settle()
  const tab = ui.all((e) => e.type === "tab" && e.props.id === "quote")[0].props.count
  assert.equal(tab, 4) // a, b, l1 (once, not also as a new listing) and new
  assert.deepEqual(sent.at(-1), ["quotations-count", 4]) // while the page is open
  shopCalls = 0
  assert.deepEqual(await count(), { status: 200, to_quote: 4 })
  assert.equal(shopCalls, 0) // the menu never reads the stores
})

test("a listing that is answered or deleted leaves the menu's number at once", async () => {
  await ask("?live=1")
  const items = db.tables.sync_status[0].result.items
  items.find((q) => q.title === "new").status = "quoted"
  assert.equal((await count()).to_quote, 3)
  items.find((q) => q.title === "l1").status = "quoted" // the listing of a live product: one quote for both
  assert.equal((await count()).to_quote, 2)
  const answer = (id, quoted_at) => ({ store: WF, id, in_stock: true, unit_usd: 9, quoted_at })
  db.tables.sync_status.push({ key: "live-quotations", result: { items: [answer("a", "2099-01-01T00:00:00Z"), answer("b", "2026-01-01T00:00:00Z")] } })
  assert.equal((await count()).to_quote, 1) // b's old answer has no price any more: still to quote, as on the page
})

test("a listing deleted after the saved list: its live product still needs a quote", async () => {
  await ask("?live=1")
  db.tables.sync_status[0].result.items.find((q) => q.title === "l1").deleted_at = "2026-12-31"
  assert.equal((await count()).to_quote, 4)
})

// Owner, 2 Jan 2027 ("go fix all"): products you drafted leave USAdrop's list
test("a product that was live and is a draft again is not asked: page, Excel and menu; its answered price stays", async () => {
  const items = db.tables.sync_status[0].result.items
  items.push(quote("drafted"), quote("old"), quote("both"), quote("byhand"), quote("answered", { status: "quoted", unit_usd: 12 }))
  const job = (id, n, o = {}) => ({ id, store: WF, source_url: `${comp(n)}?variant=1`, shopify_product_id: `x${id}`, status: "in_shopify", published_at: null, notes: null, ...o })
  db.tables.listing_jobs.push(
    job(2, "new"), // a new draft that was never live: still asked
    job(3, "drafted", { published_at: "2026-12-10T09:00:00Z" }),
    job(4, "old", { notes: "Back to draft in Shopify. (sync)" }), // from before the date was kept
    job(5, "both", { published_at: "2026-12-10T09:00:00Z" }), job(6, "both", { status: "approved" }), // listed again: still asked
    job(7, "answered", { published_at: "2026-12-10T09:00:00Z" }),
  )
  const ui = mount((await load("src/app/quotations/page.tsx")).default)
  await ui.settle()
  assert.equal(ui.all((e) => e.type === "tab" && e.props.id === "quote")[0].props.count, 6) // a, b, l1 + new, both, byhand
  assert.equal((await count()).to_quote, 6)
  for (const role of ["owner", "supplier"]) {
    app.getRole = async () => role
    const j = await (await ask("")).json()
    assert.deepEqual(j.items.map((i) => i.title).sort(), ["answered", "both", "byhand", "done", "l1", "new"])
    assert.equal(j.waiting, 4)
  }
  assert.equal(items.length, 9) // nothing is removed from what is saved
  // Live again: the live product is asked, its old question doesn't come twice
  feed["walshandfarley.com"].push("x3")
  Object.assign(db.tables.listing_jobs.find((j) => j.id === 3), { status: "published" })
  await ask("?live=1")
  assert.equal((await count()).to_quote, 7)
})

test("the listings can't be read: an error on the page and in the count, never another number", async () => {
  await ask("?live=1")
  db.fail = (q) => (q.table === "listing_jobs" ? "timeout" : null)
  for (const search of ["?count=1", ""]) {
    const r = await ask(search)
    assert.deepEqual([r.status, (await r.json()).error], [500, "Which products are a draft again couldn't be read: listing_jobs: timeout"])
  }
})

test("no saved list yet: the new listings that wait, as before", async () => {
  assert.deepEqual(await count(), { status: 200, to_quote: 2 })
})

test("only what the count needs is saved", async () => {
  await ask("?live=1")
  assert.deepEqual(saved().result.rows, [["a", null], ["b", null], ["l1", `${WF}|${comp("l1")}`]].map(([id, listing_quote], i) => ({ store: WF, id, status: "needs_quote", rank: i + 1, listing_quote })))
})

test("a store, the prices or the listings not read: the last good list stays", async () => {
  await ask("?live=1")
  const good = structuredClone(saved())
  const bad = async (what) => { await ask("?live=1"); assert.deepEqual(saved(), good, what) }
  feed["carterandcollins.com"] = null
  await bad("a store")
  feed["carterandcollins.com"] = []
  prices = { rows: [], error: "timeout" }
  await bad("the prices")
  prices = { rows: [] }
  db.fail = (q) => (q.table === "listing_jobs" ? "timeout" : null)
  await bad("the listings")
})

test("the saved list can't be read: an error, so the menu keeps its number", async () => {
  db.fail = (q) => (q.cols === "result,ran_at" ? "timeout" : null)
  const r = await count()
  assert.equal(r.status, 500)
  assert.match(r.error, /saved list of live products: timeout/)
})

test("the menu asks for the count only and listens to the open page", () => {
  const nav = readFileSync(new URL("../src/components/NavBar.tsx", import.meta.url), "utf8")
  assert.ok(nav.includes('fetch("/api/quotations?count=1")') && nav.includes("if (j && quoteCountAt.current <= started) setQuoteBadge(Number(j.to_quote) || 0)"))
  assert.ok(!nav.includes('fetch("/api/quotations")'))
  assert.ok(nav.includes('window.addEventListener("quotations-count", on)'))
})

test("a price typed with a comma keeps it, letter by letter", async () => {
  const ui = mount((await load("src/app/quotations/page.tsx")).default)
  await ui.settle()
  const type = async (field, text) => { for (const c of text) await ui.type(field, `${ui.value(field) || ""}${c}`) }
  await type("per item", "9,95")
  assert.equal(ui.value("per item"), "9.95")
  const { typedPrice } = await load("src/lib/tidy-number.ts")
  assert.deepEqual(["20,9", "20.9", "$ 12", "1,299.50"].map(typedPrice), ["20.9", "20.9", "12", "1.299.50"]) // the last one isn't a number: refused, never 1.29
  // The boxes for the other countries (behind More)
  await ui.click("More")
  await type("–", "8,5")
  assert.equal(ui.value("–"), "8.5")
})
