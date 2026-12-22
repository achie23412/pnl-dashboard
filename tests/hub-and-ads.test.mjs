// The coach's Main Hub picture never goes out on backup exchange rates and counts CVR only over stores with visits that
// day; a Meta ad account that isn't in euros is an error; a stopped store isn't asked for visits; and no fee settings is
// named, never "no fee" (audit, 22 Dec 2026). Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { load, fakeWorld, testEnv, json, DOMAIN } from "./_fake-world.mjs"

const day = (n) => new Date(Date.now() - n * 86400000).toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" })
const rates = (url) => json({ rates: url.pathname.endsWith("latest") ? { USD: 1, GBP: 1, AUD: 1 } : { [day(5)]: { USD: 1, GBP: 1, AUD: 1 } } })
const hubTables = () => ({
  daily_revenue: [{ date: day(1), store: "Walsh & Farley", revenue: 100, orders: 2 }, { date: day(1), store: "Carter & Collins", revenue: 100, orders: 6 }],
  daily_spend: [], daily_cogs: [], refunds: [],
  daily_sessions: [{ date: day(1), store: "Walsh & Farley", sessions: 100 }], // Carter & Collins' visits aren't in yet
})

test("coach hub: CVR per day leaves out the orders of a store without visits that day", async () => {
  testEnv()
  fakeWorld({ tables: hubTables(), hosts: { "frankfurter.dev": rates } })
  const { buildHub } = await load("lib/coach-hub.ts")
  const hub = await buildHub()
  assert.equal(hub.days[0].date, day(1))
  assert.equal(hub.days[0].orders, 8)
  assert.equal(hub.days[0].cvr, 2)
})

test("coach hub: no ECB rates = no picture", async () => {
  testEnv()
  fakeWorld({ tables: hubTables(), hosts: { "frankfurter.dev": () => json({}, 500) } })
  const { buildHub } = await load("lib/coach-hub.ts")
  await assert.rejects(buildHub(), /Exchange rates not available/)
})

test("Meta: an ad account that isn't in euros is an error the caller can recognise", async () => {
  const { WINDSOR_ACCOUNT_MAP } = await load("lib/constants.ts")
  const name = Object.keys(WINDSOR_ACCOUNT_MAP).find((n) => WINDSOR_ACCOUNT_MAP[n].channel === "Meta")
  testEnv({ META_ACCESS_TOKEN: "x", META_AD_ACCOUNTS: `act_1=${name}` })
  const meta = await load("lib/meta-direct.ts")
  const ask = (currency) => fakeWorld({ hosts: { "graph.facebook.com": (url) => json(url.pathname.endsWith("insights") ? { data: [] } : { timezone_name: "Europe/Amsterdam", ...(url.searchParams.get("fields").includes("currency") ? { currency } : {}) }) } })
  for (const read of [meta.fetchMetaSpendDirect, meta.fetchMetaPerformanceDirect]) {
    ask("USD")
    await assert.rejects(read(day(3), day(1)), (e) => meta.isNotEur(e) && /runs in USD, not in euros/.test(e.message))
    ask("EUR")
    assert.ok(Array.isArray(await read(day(3), day(1))))
  }
  assert.equal(meta.isNotEur(new Error("Meta 500")), false)
  delete process.env.META_ACCESS_TOKEN
})

test("visits: a stopped store isn't asked from its stop date, before it still is", async () => {
  testEnv()
  const { fetchShopifySessions } = await load("lib/shopify-sessions.ts")
  const asked = async (from, to) => {
    const seen = []
    fakeWorld({ hosts: { "myshopify.com": (url) => { seen.push(url.hostname.split(".")[0]); return json({ data: { shopifyqlQuery: { tableData: { rows: [] }, parseErrors: [] } } }) } } })
    const { errors } = await fetchShopifySessions(from, to)
    assert.deepEqual(errors, [])
    return seen
  }
  const now = await asked("2026-12-20", "2026-12-22")
  assert.ok(!now.includes(DOMAIN.Blinky))
  assert.ok(now.includes(DOMAIN.LUMEGLASSES))
  assert.ok((await asked("2026-11-20", "2026-12-22")).includes(DOMAIN.Blinky))
})

test("fee settings not read: Real Results and To do say so, and backup rates are named", async () => {
  testEnv()
  const { NextRequest } = await import("next/server.js")
  const { GET } = await load("app/api/real-results/route.ts")
  const ask = async () => (await GET(new NextRequest("http://x.test/api/real-results?month=2026-11"))).json()
  fakeWorld({ fail: (t) => (t === "store_settings" ? "database busy" : null), hosts: { "frankfurter.dev": rates } })
  const failed = await ask()
  assert.equal(failed.auto, null)
  assert.match(failed.autoError, /Media buyer fee settings: database busy/)

  fakeWorld({ hosts: { "frankfurter.dev": () => json({}, 500) } })
  const backup = await ask()
  assert.ok(backup.auto)
  assert.match(backup.autoError, /backup rates/)

  // To do asks 20 other places too, so its code is read here instead
  const todos = readFileSync(new URL("../src/app/api/todos/route.ts", import.meta.url), "utf8")
  assert.match(todos, /loadFeeSettings\(\)\.catch\(\(\) => \{ missing\.push\(/)
  assert.match(todos, /^ {4}missing,/m)
})
