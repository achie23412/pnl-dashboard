// The Product Importer opens with the saved list; an opened listing works from the whole one (owner, 2 Jan 2027: "go fix
// all"). The real component, drawn without a browser. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("next/link", ["default"])
stub("@/components/motion", ["SlidingTabs", "PickBox"])
stub("@/components/Section", ["More"])
stub("@/components/PillSelect", ["PillSelect"])
stub("@/components/ui", ["Badge", "Button", "Notice"])
stub("@/lib/live", ["useLiveReload"])
stub("@/lib/drop-quotes", ["dropQuotes"])
globalThis.window = { location: { search: "" } }
globalThis.confirm = () => true
const { ListingWorkflow } = await load("src/components/ListingWorkflow.tsx")
const { shortListing } = await load("src/lib/listing-short.ts")

const TEXT = "A warm coat for cold days."
const full = (id, o = {}) => ({ id, store: "Walsh & Farley", source_url: `https://a.com/products/p${id}`, status: "review", before: { title: `Source ${id}`, url: "https://a.com", description: TEXT, productType: "Coat", tags: [], images: ["https://a.com/1.jpg", "https://a.com/2.jpg"], options: [], variants: [], price: 40 }, after: { title: `Coat ${id}`, description: `Ours ${id}. ${TEXT}`, features: ["Warm"], fileNames: [] }, price: 49.95, error: null, notes: null, shopify_admin_url: null, published_at: null, created_at: "2026-12-30T10:00:00+00:00", updated_at: "2026-12-30T10:00:00+00:00", ...o })
let rows, sent, waits, reads, fail, live
const list = () => ({ jobs: rows.map(shortListing), publishedToday: {}, limit: 10, sync: { changed: 0, errors: [] } })
beforeEach(() => {
  rows = [full(1), full(2, { status: "rejected" })]; sent = []; waits = []; reads = []; fail = false
  Object.assign(app, {
    default: (p) => p.children, More: () => null, PillSelect: () => null, Badge: (p) => p.children, Notice: (p) => p.children, useLiveReload: (f) => { live = f }, dropQuotes: async () => ({ text: "" }),
    Button: (p) => ({ type: "button", props: p }), PickBox: (p) => ({ type: "pick", props: p }), SlidingTabs: (p) => p.tabs.map((t) => ({ type: "button", key: t.value, props: { onClick: () => p.onChange(t.value), children: `${t.label} ${t.count}` } })),
  })
  globalThis.fetch = async (url, init) => {
    const u = String(url)
    if (init?.method === "PATCH") {
      const b = JSON.parse(init.body); sent.push(b)
      const r = rows.find((x) => x.id === b.id)
      if (b.action === "save") Object.assign(r, { after: b.after, price: b.price, updated_at: "2026-12-30T11:00:00+00:00" })
      if (b.action === "approve") Object.assign(r, { status: "in_shopify", updated_at: "2026-12-30T12:00:00+00:00" })
      return Response.json(r)
    }
    if (!u.startsWith("/api/listing-workflow?")) return Response.json({})
    reads.push(u)
    if (u.includes("saved=1")) return Response.json({ ...list(), sync: null })
    if (u.includes("id=")) return fail ? Response.json({ error: "busy" }, { status: 500 }) : Response.json({ job: structuredClone(rows.find((x) => x.id === Number(/id=(\d+)/.exec(u)[1]))) })
    return new Promise((ok) => waits.push(() => ok(Response.json(list()))))
  }
})
const button = (ui, text) => ui.all((e) => e.type === "button" && e.text === text)[0]
const row = (ui, title) => ui.all((e) => e.type === "button" && e.text.startsWith(title) && "aria-expanded" in e.props)[0]
const openRow = async (ui, title) => { row(ui, title).props.onClick(); await ui.settle() }
const fields = (ui) => ui.all((e) => e.type === "textarea" && !e.props.placeholder).map((e) => e.props.value)

test("the list is there at once, but no button changes a listing until Shopify answered", async () => {
  const ui = mount(ListingWorkflow)
  await ui.settle()
  assert.match(ui.text(), /Coat 1/)
  assert.equal(button(ui, "Checking Shopify…").props.disabled, true)
  ui.all((e) => e.type === "pick")[0].props.onChange(); await ui.settle()
  for (const t of [/^Approve \(/, /^Reject \(/, /^Delete \(/]) assert.equal(ui.all((e) => e.type === "button" && t.test(e.text))[0].props.disabled, true, String(t))
  await openRow(ui, "Coat 1")
  assert.deepEqual(fields(ui), [`Ours 1. ${TEXT}`, "Warm"]) // it can be read already
  for (const t of ["Reject", "Approve", "Rewrite", "Delete"]) assert.equal(button(ui, t).props.disabled, true, t)
  waits[0](); await ui.settle()
  assert.match(ui.text(), /Shopify checked \d\d:\d\d: everything matches/)
  assert.equal(button(ui, "Reject").props.disabled, false)
})

test("an edit saves the whole text, also when the list was read again while typing", async () => {
  const ui = mount(ListingWorkflow)
  await ui.settle(); waits[0](); await ui.settle()
  await openRow(ui, "Coat 1")
  ui.all((e) => e.type === "input" && e.props.value === "Coat 1")[0].props.onChange({ target: { value: "Better coat" } }); await ui.settle()
  live("tick"); await ui.settle(); waits[1](); await ui.settle() // the same listing, read again
  assert.equal(ui.all((e) => e.type === "input" && e.props.value === "Better coat").length, 1)
  await ui.click("Save edits")
  assert.deepEqual(sent, [{ id: 1, action: "save", after: { title: "Better coat", description: `Ours 1. ${TEXT}`, features: ["Warm"], fileNames: [] }, price: 49.95 }])
  assert.ok(row(ui, "Better coat"))
})

test("the edit isn't saved: approving stops there and says why, and never goes on with the old text", async () => {
  const text = "A warm wool coat with a soft lining. It has two deep pockets. The collar keeps the wind out. It closes with buttons. It falls to the knee."
  Object.assign(rows[0], { google: null, after: { ...rows[0].after, title: "Women's Wool Coat With Soft Lining", description: text, features: ["Warm", "Soft", "Long"] } })
  const ui = mount(ListingWorkflow)
  await ui.settle(); waits[0](); await ui.settle()
  await openRow(ui, "Women's Wool Coat")
  ui.all((e) => e.type === "input" && /^Women's Wool/.test(e.props.value))[0].props.onChange({ target: { value: "Women's Wool Coat With Warm Lining" } }); await ui.settle()
  const was = globalThis.fetch
  globalThis.fetch = async (u, init) => { if (init?.method !== "PATCH") return was(u, init); sent.push(JSON.parse(init.body)); return Response.json({ error: "The server is busy" }, { status: 500 }) }
  assert.equal(button(ui, "Approve").props.disabled, false)
  button(ui, "Approve").props.onClick(); await ui.settle()
  assert.deepEqual(sent.map((b) => b.action), ["save"])
  assert.match(ui.text(), /The server is busy/)
})

test("the listing changed meanwhile: it is read again and the buttons wait for the new text", async () => {
  const ui = mount(ListingWorkflow)
  await ui.settle(); waits[0](); await ui.settle()
  await openRow(ui, "Coat 1")
  Object.assign(rows[0], { after: { ...rows[0].after, description: "Written again." }, updated_at: "2026-12-30T10:30:00+00:00" })
  fail = true
  live("tick"); await ui.settle(); waits[1](); await ui.settle()
  assert.match(ui.text(), /The newest text didn't load: busy/)
  assert.equal(button(ui, "Reject").props.disabled, true)
  fail = false
  await ui.click("Try again")
  assert.deepEqual(fields(ui), ["Written again.", "Warm"])
  assert.equal(button(ui, "Reject").props.disabled, false)
})

test("the text can't be read: no fields and no buttons for it", async () => {
  fail = true
  const ui = mount(ListingWorkflow)
  await ui.settle(); waits[0](); await ui.settle()
  await openRow(ui, "Coat 1")
  assert.match(ui.text(), /The text didn't load: busy/)
  assert.deepEqual([fields(ui), button(ui, "Approve"), button(ui, "Save edits")], [[], undefined, undefined])
})

test("a rejected listing has no Google label in the list; opened, it is complete", async () => {
  rows[1].google = null
  const ui = mount(ListingWorkflow)
  await ui.settle(); waits[0](); await ui.settle()
  await ui.click("Rejected 1")
  await openRow(ui, "Coat 2")
  assert.match(ui.text(), /GMC check before launch/)
  assert.ok(button(ui, "Back to check"))
})
