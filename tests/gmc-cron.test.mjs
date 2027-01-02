// The morning GMC run (/api/cron/gmc) with a fake Shopify and database: waiting feed changes that failed make it a failed
// run on Automations (owner, 2 Jan 2027: "go fix all"); changes that only wait for tomorrow's places don't.
// Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

const STORE = "Walsh & Farley"
const change = (id, product_id) => ({ id, store: STORE, product_id, kind: "draft", status: "queued", planned_for: "2026-12-01", created_at: `2026-12-01T10:0${id}:00Z`, reason: "x" })
// status: what each product is in Shopify, or "down" (Shopify refuses it). places: the feed changes allowed today
async function morning(status, { places = 100, sync = false, fail } = {}) {
  testEnv()
  delete process.env.GOOGLE_MERCHANT_SA_JSON
  globalThis.__cache?.clear()
  const shop = { ...status }
  const world = fakeWorld({
    keys: { sync_status: ["key"] }, fail,
    tables: {
      gmc_settings: [{ store: STORE, feed_products: places, feed_change_pct: 15, max_drafts_per_day: 50 }],
      feed_changes: Object.keys(status).map((id, i) => change(i + 1, id)),
      feed_snapshot: [], price_ladders: [], price_changes: [], sync_status: [],
    },
    hosts: {
      "myshopify.com": (url, body) => {
        const id = url.pathname.match(/products\/(\d+)\.json/)?.[1]
        if (!id) return json(url.pathname.endsWith("graphql.json") ? { data: {} } : { products: [] })
        if (shop[id] === "down") return json({ errors: "Forbidden" }, 403)
        if (body?.product?.status) shop[id] = body.product.status
        return json({ product: { id: Number(id), title: "Test Coat", status: shop[id], variants: [], options: [], images: [], body_html: "x" } })
      },
    },
  })
  const { GET } = await load("app/api/cron/gmc/route.ts")
  const req = new Request(`https://dash.test/api/cron/gmc${sync ? "?sync=only" : ""}`, { headers: { authorization: "Bearer test-cron" } })
  req.nextUrl = new URL(req.url)
  const body = await (await GET(req)).json()
  return { body, saved: (key) => world.tables.sync_status.find((r) => r.key === key), changes: world.tables.feed_changes }
}

test("one of the waiting changes failed = a failed run, with how many and where the reason is", async () => {
  const { body, saved } = await morning({ 11: "active", 12: "down" })
  assert.deepEqual(body.queue, { applied: 1, moved_to_tomorrow: 0, failed: 1 })
  const row = saved("cron:gmc")
  assert.deepEqual([row.ok, row.result.error], [false, "1 of 2 waiting feed changes failed. The reason is on GMC Health, tab Change log."])
  assert.ok(row.result.error.length <= 120, "the sidebar shows 120 characters")
})

test("the rest only moved to tomorrow = a good run", async () => {
  const { body, saved, changes } = await morning({ 11: "active", 12: "active", 13: "active" }, { places: 10 }) // 15% of 10 = 1 place a day
  assert.deepEqual(body.queue, { applied: 1, moved_to_tomorrow: 2, failed: 0 })
  assert.deepEqual([saved("cron:gmc").ok, saved("cron:gmc").result.error], [true, null])
  assert.equal(changes.filter((c) => c.status === "queued" && c.planned_for > "2026-12-01").length, 2)
})

test("the queue couldn't be read = a failed run too; the hourly check never touches the queue", async () => {
  let reads = 0 // feed_changes is read twice before the queue
  const bad = await morning({ 11: "active" }, { fail: (table, method) => (table === "feed_changes" && method === "GET" && ++reads > 2 ? "busy" : null) })
  assert.deepEqual([bad.saved("cron:gmc").ok, bad.saved("cron:gmc").result.error], [false, "queue: busy"])
  const hourly = await morning({ 11: "active", 12: "down" }, { sync: true })
  assert.ok(!("queue" in hourly.body))
  assert.deepEqual([hourly.saved("cron:gmc"), hourly.saved("cron:gmc-sync").ok, hourly.changes.map((c) => c.status)], [undefined, true, ["queued", "queued"]])
})

test("the run has the 300 seconds of the other long jobs, and a stopped run is still seen", async () => {
  const src = readFileSync(new URL("../src/app/api/cron/gmc/route.ts", import.meta.url), "utf8")
  assert.match(src, /^export const maxDuration = 300$/m)
  assert.match(readFileSync(new URL("../src/lib/cron-health.ts", import.meta.url), "utf8"), /STUCK_MS = 6 \* 60_000/) // longer than any run may take
})
