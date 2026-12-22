// Google Ads accounts one by one: a refused account is named and never hides or stops the others, an account that isn't in
// euros is never counted, and a channel that couldn't be read isn't "no ads" (audit, 22 Dec 2026). Fake data only.
// Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { NextRequest } from "next/server.js"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const HD = "5145197445", CC = "4500572056"
const NAMES = { "Carter & Collins": CC, "Walsh & Farley": "8598830443", "Susan & Allen": "7876383349", "Helen Downey": HD }
// accounts: { id: status | currency }; every other account spends 10 euros at noon yesterday
const google = (accounts = {}, seen = []) => (url, body) => {
  if (url.hostname.startsWith("oauth2")) return json({ access_token: "x", expires_in: 3000 })
  const id = url.pathname.match(/customers\/(\d+)/)[1]
  seen.push(id)
  const a = accounts[id]
  if (typeof a === "number") return json({ error: { message: `refused ${id}` } }, a)
  const customer = { timeZone: "Europe/Amsterdam", currencyCode: a || "EUR" }
  const row = { customer, segments: { date: day(1), hour: 12 }, metrics: { costMicros: "10000000", clicks: "4", impressions: "100" } }
  return json([{ results: [row] }])
}
const windsor = (rows) => (url) => {
  const c = url.searchParams.get("connector")
  const out = typeof rows === "function" ? rows(c) : rows
  return out === "down" ? json({ error: "no" }, 400) : json({ data: c === "google_ads" ? out : [] })
}
const setup = (accounts, w = [], seen) => {
  testEnv({ GOOGLE_ADS_CLIENT_ID: "x", GOOGLE_ADS_CLIENT_SECRET: "x", GOOGLE_ADS_REFRESH_TOKEN: "x", GOOGLE_ADS_DEVELOPER_TOKEN: "x" })
  globalThis.__cache?.clear()
  return fakeWorld({ keys: { daily_spend: ["date", "channel", "account"], sync_status: ["key"] }, hosts: { "googleapis.com": google(accounts, seen), "windsor.ai": windsor(w) } })
}

test("a refused account is named and the other stores' spend is kept", async () => {
  setup({ [HD]: 403 })
  const { fetchGoogleAdsSpendDirect } = await load("lib/google-ads-direct.ts")
  const failed = []
  const rows = await fetchGoogleAdsSpendDirect(day(2), day(0), failed)
  assert.deepEqual(rows.map((r) => r.account).sort(), ["Carter & Collins", "Susan & Allen", "Walsh & Farley"])
  assert.equal(failed.length, 1)
  assert.equal(failed[0].account, "Helen Downey")
  assert.match(failed[0].error, /403.*refused/)
  await assert.rejects(fetchGoogleAdsSpendDirect(day(2), day(0)), /403/, "a caller without the list still gets the error")
})

test("every account refused is an error, not an empty day", async () => {
  setup(Object.fromEntries(Object.values(NAMES).map((id) => [id, 403])))
  const { fetchGoogleAdsSpendDirect } = await load("lib/google-ads-direct.ts")
  await assert.rejects(fetchGoogleAdsSpendDirect(day(2), day(0), []), /403/)
})

test("an account in another currency isn't read as euros, and not filled from Windsor", async () => {
  setup({ [HD]: "AUD", [CC]: 500 }, ["Helen Downey", "Carter & Collins", "Susan & Allen"].map((n) => ({ date: day(1), hour: 12, account_name: n, account_time_zone: "Europe/Amsterdam", spend: 7 })))
  const { fetchGoogleAdsSpend } = await load("lib/windsor.ts")
  const notes = []
  const rows = await fetchGoogleAdsSpend(day(2), day(0), notes)
  const by = Object.fromEntries(rows.map((r) => [r.account, r.spend]))
  assert.deepEqual(by, { "Walsh & Farley": 10, "Susan & Allen": 10, "Carter & Collins": 7 })
  assert.match(notes.join("; "), /Helen Downey: this ad account runs in AUD/)
  assert.match(notes.join("; "), /Carter & Collins: Google Ads API 500/)
})

test("live sync: a refused account makes the run not OK, the rest is saved", async () => {
  const w = setup({ [HD]: 403 })
  const { POST } = await load("app/api/live-sync/route.ts")
  const j = await (await POST(new NextRequest("https://dash.test/api/live-sync?what=google", { method: "POST", headers: { authorization: "Bearer test-cron" } }))).json()
  assert.equal(j.ok, false)
  assert.match(j.notes.join(), /Helen Downey/)
  assert.equal(w.tables.daily_spend.length, 3)
})

const adResults = async (q = "") => {
  const { GET } = await load("app/api/ad-performance/route.ts")
  return (await GET(new Request(`https://dash.test/api/ad-performance?from=${day(1)}&to=${day(1)}${q}`))).json()
}

test("ad results: a channel that couldn't be read is named and read again later, not stored as 'no ads'", async () => {
  let down = true
  const seen = []
  setup(Object.fromEntries(Object.values(NAMES).map((id) => [id, 403])), () => (down ? "down" : [{ date: day(1), account_name: "Carter & Collins", spend: 7, clicks: 2, impressions: 50 }]), seen)
  const first = await adResults()
  assert.deepEqual(first.errors.sort(), ["Google", "Meta", "TikTok"])
  assert.deepEqual(first.rows, [])
  const reads = seen.length
  await adResults()
  assert.equal(seen.length, reads, "a failure is remembered for some minutes: no new Google reads")
  down = false
  // 5 minutes later: only the short memory of the failure is gone
  for (const k of [...globalThis.__cache.keys()]) if (k.startsWith("ad-perf-try")) globalThis.__cache.delete(k)
  const later = await adResults()
  assert.deepEqual(later.errors, [])
  assert.equal(later.rows[0].spend, 7)
})

test("ad results: one refused store is named, the others show", async () => {
  setup({ [HD]: 403 })
  const j = await adResults()
  assert.deepEqual(j.errors, ["Google (Helen Downey)"])
  assert.equal(j.rows.length, 3)
})

test("Windsor is never asked the same question again within 69 hours", async () => {
  const { freshDateTo } = await load("lib/windsor.ts")
  const start = Date.parse("2026-12-20T00:30:00Z")
  const asked = Array.from({ length: 24 * 10 }, (_, h) => {
    const now = new Date(start + h * 3600_000)
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(now)
    const end = freshDateTo(today, now)
    assert.ok(end > today && end <= new Date(Date.parse(today) + 72 * 86400000).toISOString().slice(0, 10))
    return end
  })
  asked.forEach((end, i) => assert.ok(!asked.slice(Math.max(0, i - 68), i).includes(end), `hour ${i} asks ${end} again`))
})
