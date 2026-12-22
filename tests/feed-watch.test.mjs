// The hourly Shopify check after an app changed a whole store at once: the dashboard's own changes are looked up in parts,
// because a database address with 1,000+ product ids is refused, and that stopped the check for good (audit, 22 Dec 2026).
// Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

test("1,200 products changed at once: all found, the dashboard's own one is not counted twice", async () => {
  testEnv()
  const STORE = "Carter & Collins", now = new Date().toISOString()
  const id = (i) => String(11506157120000 + i)
  const world = fakeWorld({
    tables: {
      feed_snapshot: Array.from({ length: 1200 }, (_, i) => ({ store: STORE, product_id: id(i), status: "active", title: `Coat ${i}`, price_sig: "49.95", image: null, status_changed_at: null })),
      feed_changes: [{ id: 1, store: STORE, product_id: id(1100), kind: "title", status: "applied", new_value: "Coat 1100 new", applied_at: now, created_at: now }],
    },
    keys: { sync_status: ["key"], feed_snapshot: ["store", "product_id"] },
    hosts: { "myshopify.com": (url) => {
      const from = Number(url.searchParams.get("since_id")) || 0
      const all = Array.from({ length: 1200 }, (_, i) => ({ id: Number(id(i)), title: `Coat ${i} new`, status: "active", updated_at: now, variants: [{ price: "49.95" }], image: null }))
      return json({ products: all.filter((p) => p.id > from).slice(0, 250) })
    } },
  })
  const database = globalThis.fetch
  globalThis.fetch = (u, init) => (String(u.url ?? u).length > 16_000 ? json({ message: "URI too long" }, 414) : database(u, init))
  const { watchStore } = await load("lib/feed-watch.ts")
  const r = await watchStore(STORE)
  assert.equal(r.changes, 1199)
  assert.equal(world.tables.feed_changes.length, 1200)
  assert.equal(world.tables.feed_snapshot.find((x) => x.product_id === id(5)).title, "Coat 5 new")
})
