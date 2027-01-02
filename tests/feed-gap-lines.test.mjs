// "N of M live products are not in Google" on Product Launch: one line per store, the products on a click, and what isn't
// known is said (owner, 2 Jan 2027: "go fix all"). The real component, drawn without a browser. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("@/components/Section", ["FoldLine"])
stub("@/components/ui", ["Notice"])
stub("@/lib/live", ["useLiveReload"])
const { FeedGapLines } = await load("src/components/FeedGapLines.tsx")

const item = (id, days_live, o = {}) => ({ id, title: `Coat ${id}`, url: `https://x.test/products/${id}`, published_at: null, days_live, ...o })
const gap = (store, missing, missing_3d, o = {}) => ({ store, live: 430, in_feed: 430 - missing, missing, missing_3d, items: [], read_at: new Date().toISOString(), ...o })
let answer, reload
beforeEach(() => {
  Object.assign(app, { Notice: (p) => p.children, FoldLine: (p) => [{ type: "fold", props: { children: p.title } }, { type: "rows", props: { children: p.children } }], useLiveReload: (f) => { reload = f } })
  globalThis.fetch = async (u) => { assert.equal(u, "/api/gmc-health?part=feed-gap"); return Response.json(answer, { status: answer.error ? 500 : 200 }) }
})
const open = async () => { const ui = mount(FeedGapLines); await ui.settle(); return { ui, lines: () => ui.all((e) => e.type === "fold").map((e) => e.text), text: () => ui.text() } }

test("one line per store that misses products, by its own name, with the products and their days", async () => {
  answer = { feed_gap: [gap("Carter & Collins", 2, 1, { items: [item("a", 40), item("b", 1), item("c", 0), item("d", null, { url: null })] }), gap("Helen Downey", 1, 1), gap("Susan & Allen", 0, 0), gap("Walsh & Farley", 6, 0)], unknown: [] }
  const p = await open()
  assert.deepEqual(p.lines(), ["Carter & Collins: 2 of 430 live products are not in Google", "Maeve & Shelby: 1 of 430 live products are not in Google"])
  assert.match(p.text(), /Coat a ↗40 days liveCoat b ↗1 day liveCoat c ↗less than a day liveCoat ddays live not known/)
  assert.deepEqual(p.ui.all((e) => e.type === "a").map((e) => e.props.href), ["a", "b", "c"].map((x) => `https://x.test/products/${x}`))
})

test("an older answer says its time; nothing missing = no block at all", async () => {
  answer = { feed_gap: [gap("Walsh & Farley", 124, 120, { read_at: "2026-12-30T09:05:00.000Z" })], unknown: [] }
  assert.deepEqual((await open()).lines(), ["Walsh & Farley: 124 of 430 live products are not in Google (checked 30 Dec, 10:05)"])
  answer = { feed_gap: [gap("Walsh & Farley", 0, 0)], unknown: [] }
  assert.equal((await open()).text(), "")
})

test("not known is said, and a failed read keeps what was there", async () => {
  answer = { feed_gap: null, unknown: ["Helen Downey"] }
  assert.equal((await open()).text(), "Maeve & Shelby: not known yet which live products are in Google")
  answer = { error: "busy" }
  assert.match((await open()).text(), /^Couldn't load which live products are in Google: busy\. The page tries again\.$/)
  answer = { feed_gap: [gap("Walsh & Farley", 5, 5)], unknown: [] }
  const p = await open()
  answer = { error: "busy" }
  await reload(); await p.ui.settle()
  assert.deepEqual(p.lines(), ["Walsh & Farley: 5 of 430 live products are not in Google"])
})
