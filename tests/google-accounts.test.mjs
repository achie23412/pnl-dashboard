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
// Runs fn with the clock at this many minutes past the hour (`at(min)` moves it); each test takes its own hour
let hour = Math.floor(Date.now() / 3_600_000)
const withClock = async (fn) => {
  const real = Date.now, base = ++hour * 3_600_000
  const at = (min) => { Date.now = () => base + min * 60_000 }
  try { at(5); await fn(at) } finally { Date.now = real }
}

test("ad results: a channel that couldn't be read is named and read again later, not stored as 'no ads'", () => withClock(async (at) => {
  let down = true
  const seen = []
  setup(Object.fromEntries(Object.values(NAMES).map((id) => [id, 403])), () => (down ? "down" : [{ date: day(1), account_name: "Carter & Collins", spend: 7, clicks: 2, impressions: 50 }]), seen)
  const first = await adResults()
  assert.deepEqual(first.errors.sort(), ["Google", "Meta", "TikTok"])
  assert.deepEqual(first.rows, [])
  const reads = seen.length
  down = false
  at(9)
  assert.deepEqual((await adResults()).errors.sort(), ["Google", "Meta", "TikTok"])
  assert.equal(seen.length, reads, "a failure is remembered for 5 minutes: no new Google reads")
  at(11)
  const later = await adResults()
  assert.deepEqual(later.errors, [])
  assert.equal(later.rows[0].spend, 7)
}))

test("ad results: Google is asked once an hour, also with new refreshes in between", () => withClock(async (at) => {
  const seen = []
  setup({}, [], seen)
  assert.equal((await adResults("&r=1")).rows.length, 4)
  const reads = seen.length
  assert.equal(reads, 4)
  for (const min of [12, 25, 38, 51]) { at(min); assert.equal((await adResults(`&r=${min}`)).rows.length, 4) }
  assert.equal(seen.length, reads, "Google has a daily limit on reads (owner, 18 Dec 2026)")
}))

test("ad results: one refused store is named, the others show", () => withClock(async () => {
  setup({ [HD]: 403 })
  const j = await adResults()
  assert.deepEqual(j.errors, ["Google (Helen Downey)"])
  assert.equal(j.rows.length, 3)
}))

// A Meta ad account in dollars: Windsor has the same dollars, so it is never asked instead
const meta = async (currency, fn) => {
  const { WINDSOR_ACCOUNT_MAP } = await load("lib/constants.ts")
  const name = Object.keys(WINDSOR_ACCOUNT_MAP).find((n) => WINDSOR_ACCOUNT_MAP[n].channel === "Meta")
  testEnv({ META_ACCESS_TOKEN: "x", META_AD_ACCOUNTS: `act_1=${name}` })
  globalThis.__cache?.clear()
  const w = fakeWorld({
    keys: { daily_revenue: ["date", "store"], daily_spend: ["date", "channel", "account"], sync_status: ["key"] },
    hosts: {
      "graph.facebook.com": (url) => currency === "down" ? json({ error: { message: "try later" } }, 500) : json(url.pathname.endsWith("insights") ? { data: [] } : { timezone_name: "Europe/Amsterdam", currency }),
      "windsor.ai": (url) => json({ data: url.searchParams.get("connector") === "facebook" ? [{ date: day(1), hour: "12:00:00 - 12:59:59", hourly_stats_aggregated_by_advertiser_time_zone: "12:00:00 - 12:59:59", account_name: name, account_currency: "USD", timezone_name: "Europe/Amsterdam", account_timezone_name: "Europe/Amsterdam", spend: 99, clicks: 1, impressions: 9 }] : [] }),
    },
  })
  try { await fn(w) } finally { delete process.env.META_ACCESS_TOKEN; delete process.env.META_AD_ACCOUNTS }
}

test("Meta account not in euros: named as not read, never Windsor's same dollars; Meta down: Windsor as before", async () => {
  await withClock(() => meta("USD", async () => {
    const j = await adResults()
    assert.deepEqual(j.errors, ["Meta"])
    assert.deepEqual(j.rows, [])
  }))
  await withClock(() => meta("down", async () => {
    const j = await adResults()
    assert.deepEqual(j.errors, [])
    assert.equal(j.rows[0].spend, 99)
  }))
})

test("data refresh: Meta account not in euros is an error and nothing is saved for it; Meta down: Windsor as before", async () => {
  const { GET } = await load("app/api/cron/refresh/route.ts")
  const run = async () => (await GET(new NextRequest("https://dash.test/api/cron/refresh", { headers: { authorization: "Bearer test-cron" } }))).json()
  await meta("USD", async (w) => {
    assert.match((await run()).errors.join("; "), /Meta: .*runs in USD, not in euros/)
    assert.deepEqual((w.tables.daily_spend || []).filter((r) => r.channel === "Meta"), [])
  })
  await meta("down", async (w) => {
    assert.match((await run()).errors.join("; "), /Meta direct failed, Windsor used/)
    assert.equal(w.tables.daily_spend.filter((r) => r.channel === "Meta")[0].spend, 99)
  })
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
