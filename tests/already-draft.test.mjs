// Product Actions "Draft" for a product that is off the store already (owner, 23 Dec 2026: "1 not applied: Not live in
// Shopify (status: draft)", "go fix"): done, no feed change, not one of today's drafts, and it leaves the list. Fake
// Shopify and database. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

const STORE = "Walsh & Farley"
const setup = (status, queued = []) => {
  testEnv()
  globalThis.__cache?.clear()
  const shop = { ...status }, wrote = []
  const world = fakeWorld({
    tables: {
      gmc_settings: [{ store: STORE, feed_products: 100, feed_change_pct: 15, max_drafts_per_day: 50 }],
      feed_changes: queued,
      feed_snapshot: Object.keys(status).map((id) => ({ store: STORE, product_id: id, title: "Test Coat", status: "active" })),
      price_ladders: [], price_changes: [],
    },
    hosts: {
      "myshopify.com": (url, body, method) => {
        const id = url.pathname.match(/products\/(\d+)\.json/)?.[1]
        if (!id) return json(url.pathname.endsWith("graphql.json") ? { data: {} } : { products: [] })
        if (shop[id] === "gone") return json({ errors: "Not Found" }, 404)
        if (shop[id] === "down") return json({ errors: "Forbidden" }, 403)
        if (body?.product?.status) { shop[id] = body.product.status; wrote.push(id) }
        return json({ product: { id: Number(id), title: "Test Coat", status: shop[id], variants: [], options: [], images: [], body_html: "x" } })
      },
    },
  })
  return { shop, wrote, world }
}
const draft = async (...ids) => (await load("lib/gmc-health.ts")).requestChanges(ids.map((id) => ({ store: STORE, product_id: id, title: "Test Coat", kind: "draft", reason: "test" })), "owner")

test("already a draft, archived or deleted = done; nothing is written to Shopify or counted in the feed", async () => {
  const { wrote, world } = setup({ 11: "draft", 12: "archived", 13: "gone" })
  const r = await draft("11", "12", "13")
  assert.deepEqual(r.map((x) => [x.status, x.error]), [["already", "Already a draft in Shopify"], ["already", "Already archived in Shopify"], ["already", "Already deleted in Shopify"]])
  // Only what the hourly check always saves: that it was changed in Shopify itself
  assert.deepEqual([wrote, world.tables.feed_changes.filter((x) => x.created_by === "owner" || x.status === "failed")], [[], []])
  assert.ok(!world.tables.feed_snapshot.some((x) => x.product_id === "13"))
  assert.equal(world.tables.feed_snapshot.find((x) => x.product_id === "11").status, "draft") // the list sees it at once
})

test("a live product is still drafted and counted; one Shopify won't show is still an error", async () => {
  const { shop, world } = setup({ 11: "active", 12: "down" })
  const [a, b] = await draft("11", "12")
  assert.deepEqual([a.status, shop[11]], ["applied", "draft"])
  assert.equal(b.status, "failed")
  assert.deepEqual(world.tables.feed_changes.map((x) => [x.product_id, x.status]), [["11", "applied"], ["12", "failed"]])
})

test("a queued draft that isn't needed any more is closed, not failed", async () => {
  const { world } = setup({ 11: "draft" }, [{ id: 1, store: STORE, product_id: "11", kind: "draft", status: "queued", planned_for: "2026-12-01", created_at: "2026-12-01", reason: "x" }])
  const r = await (await load("lib/gmc-health.ts")).processQueue()
  assert.deepEqual([r.applied, r.failed, world.tables.feed_changes[0].status], [0, 0, "cancelled"])
})

test("the row leaves the list: every number Shopify knows is off, the others are deleted", async () => {
  const { alertState } = await load("lib/product-alerts.ts")
  const row = (ids, id = "Walsh & Farley|Test Coat|r12") => ({ id, store: STORE, product: "Test Coat", product_ids: ids, rule: "Drafting SOP rule 4", label: "Draft", issue: "ROAS since live under 1", severity: "critical", why: [], fix: "", apply: { kind: "draft", rule: "r4" } })
  const facts = { [`${STORE}|11`]: { status: "draft", since: null }, [`${STORE}|12`]: { status: "active", since: null } }
  const state = (ids, f = facts) => alertState(row(ids), new Set(), f).state
  assert.equal(state(["11", "10"]), "done") // 10 was deleted
  assert.equal(state(["11", "12"]), "open") // one is still live
  assert.equal(state(["10"]), "done")
  assert.equal(state(["10"], {}), "open") // nothing loaded yet is not "deleted"
})
