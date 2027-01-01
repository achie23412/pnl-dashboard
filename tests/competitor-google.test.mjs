// Do the competitors run Google ads? (owner, 1 Jan 2027: "confirm all competitors are google advertisers"). The check
// reads TrendTrack and writes one dated line in the store's notes; it never removes a store. Fake stores and answers, the
// shapes are the real ones of 1 Jan 2027. Run: npm test
import test, { mock } from "node:test"
import assert from "node:assert/strict"
import { NextRequest } from "next/server.js"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

testEnv({ TRENDTRACK_API_KEY: "x" })
const { googleAdsOf, withGoogleAds, checkOrder } = await load("lib/competitor-google.ts")
const { checkCompetitorGoogleAds, GOOGLE_CHECK_KEY, CREDIT_CAP } = await load("lib/competitor-google-check.ts")
const today = () => new Date().toISOString().slice(0, 10)

// library: { domain: { live, ever } }. A search finds every store that shares a word with the address, newest first, like
// TrendTrack does for addresses with a hyphen. shops: the stores it knows. Credits as it bills them.
function trendtrack(library, shops, { refuse } = {}) {
  const calls = []
  const words = (d) => d.split(/[-]|(?<=^[a-z]{2})\./)
  const answer = (body, cost) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json", "x-usage-cost": String(cost) } })
  const host = (url, body) => {
    calls.push(`${url.pathname}${body?.search ? ` ${body.search} ${body.status || ""}` : url.search}`.trim())
    const no = refuse?.(calls.length, url, body)
    if (no) return json({ error: { message: no[1] } }, no[0])
    if (url.pathname === "/v1/lookup") {
      const q = url.searchParams.get("q")
      return json({ data: shops[q] ? [{ matchType: "exact", shop: { id: `id-${q}`, domain: q }, signals: {} }] : [] })
    }
    if (url.pathname === "/v1/google-ads/query") {
      assert.deepEqual([body.limit, Array.isArray(body.search)], [1, true])
      const hits = Object.entries(library).filter(([d, a]) => words(body.search[0]).some((w) => words(d).includes(w)) && (body.status === "active" ? a.live : a.live || a.ever))
      return answer({ data: hits.slice(0, 1).map(([d, a]) => ({ advertiser: { domain: d, liveAds: { google: a.live } } })), pagination: { total: 3018 } }, hits.length ? 1 : 0)
    }
    if (body.search === "wrong-answer.com") return answer({ data: [{ domain: "wrong-answer.co.uk", googleAds: { status: "available", liveAds: 99 } }] }, 4)
    const s = shops[body.search]
    assert.equal(body.searchType, "domain")
    return answer({ data: s ? [{ domain: body.search, googleAds: s === true ? null : { status: "available", liveAds: s.live, topCountries: s.ever ? [{ code: "US", ads: s.ever }] : [], platformMix: [] } }] : [] }, s ? 4 : 0)
  }
  return { host, calls }
}
const world = (competitors, tt, last) => fakeWorld({
  tables: { competitors: competitors.map((c, i) => ({ id: i + 1, status: "watching", trendtrack_id: "known", last_full_month_visits: 1000 - i, notes: null, ...c })), sync_status: last ? [{ key: GOOGLE_CHECK_KEY, ok: true, ...last }] : [] },
  keys: { sync_status: ["key"] }, hosts: { "api.trendtrack.io": tt.host },
})
const notes = (w, d) => w.tables.competitors.find((c) => c.domain === d).notes

test("the notes of December are read as they were written", () => {
  const s = (t) => { const g = googleAdsOf(t); return [g.state, g.active, g.checked] }
  assert.deepEqual(s("Found via TrendTrack image search, best match 84%. Google ads: 8 active / 39 total; Meta ads: 12 (TrendTrack data)."), ["running", 8, null])
  assert.deepEqual(s("Google ads: 1,204 active / 2,300 total"), ["running", 1204, null])
  assert.deepEqual(s("best match 84%: York 68 USD. Google ads: 0 active / 6 total; Meta ads: none"), ["earlier", 0, null])
  assert.deepEqual(s("Google ads: 0 active / 0 total; Meta ads: 3"), ["none", 0, null])
  assert.deepEqual(s("No ads found on Google or Meta right now"), ["none", 0, null])
  assert.deepEqual(s("Google Ads pixel + Google ads running; added 2026-12-09"), ["running", null, null])
  assert.deepEqual(s("From TrendTrack image search (AUD shops), Google Ads + no Meta ads, added 2026-12-09"), ["running", null, null])
  assert.deepEqual(s("Google Ads Transparency: 0 Google ads"), ["unknown", null, null])
  // A pixel, or the market its ads are for, doesn't say that they run today
  for (const t of [null, "", "zxmshopping CSS (US), added unchecked 2026-12-09", "TrendTrack Shops search (AU visitors, AUD, Google Ads pixel)", "9 of 9 Google ads target AU"]) assert.equal(s(t)[0], "unknown", t)
})

test("a check writes one dated line, keeps the rest, and replaces its own line the next time", () => {
  const old = "oakmedia CSS (UK), added unchecked 2026-12-15. Google ads: 0 active / 0 total"
  const first = withGoogleAds(old, { state: "running", active: 14 }, "2027-01-01")
  assert.equal(first, `Google ads: 14 active (checked 2027-01-01) · ${old}`)
  assert.deepEqual(googleAdsOf(first), { state: "running", active: 14, checked: "2027-01-01" })
  for (const [r, state, active] of [[{ state: "earlier", active: 0 }, "earlier", 0], [{ state: "none", active: 0 }, "none", 0], [{ state: "unknown", active: null }, "unknown", null]]) {
    const next = withGoogleAds(first, r, "2027-02-01")
    assert.deepEqual(googleAdsOf(next), { state, active, checked: "2027-02-01" })
    assert.ok(next.endsWith(` · ${old}`) && next.match(/\(checked/g).length === 1, next)
    assert.equal(checkOrder(next), null)
  }
  assert.equal(withGoogleAds(null, { state: "none", active: 0 }, "2027-01-01"), "Google ads: none found (checked 2027-01-01)")
  // No answer first, then "none", then "not now"; running stores aren't asked again
  assert.deepEqual(["", "Google ads: 0 active / 0 total", "Google ads: 0 active / 5 total", "Google ads: 3 active / 5 total"].map(checkOrder), [0, 1, 2, null])
})

test("every store gets its own answer: another store's ads never count, a store TrendTrack doesn't know is never 'none'", async () => {
  const tt = trendtrack(
    { "liveshop.com": { live: 27 }, "gone.com": { live: 0, ever: 5 }, "other-robinson.com": { live: 900 } },
    { "margaret-robinson.com": { live: 14, ever: 170 }, "dk.soera-store.com": { live: 0, ever: 0 }, "past-robinson.com": { live: 0, ever: 3 }, "late.com": { live: 0 }, "odd-robinson.com": true },
  )
  const w = world([
    { domain: "liveshop.com" }, { domain: "www.gone.com", notes: "CSS: OAK" }, { domain: "never.com" }, { domain: "margaret-robinson.com" }, { domain: "dk.soera-store.com" }, { domain: "past-robinson.com" },
    { domain: "strange.com", trendtrack_id: null }, { domain: "late.com", trendtrack_id: null }, { domain: "new-strange.com", trendtrack_id: null }, { domain: "odd-robinson.com" }, { domain: "wrong-answer.com" },
    { domain: "december.com", notes: "Google ads: 3 active / 9 total" }, { domain: "checked.com", notes: "Google ads: none found (checked 2026-12-31)" },
  ], tt)
  const r = await checkCompetitorGoogleAds()
  const say = (d) => { const g = googleAdsOf(notes(w, d)); assert.equal(g.checked, today(), d); return [g.state, g.active] }
  assert.deepEqual(say("liveshop.com"), ["running", 27]) // the store's own number, not the 3,018 the search found
  assert.deepEqual(say("www.gone.com"), ["earlier", 0])
  assert.ok(notes(w, "www.gone.com").endsWith(" · CSS: OAK"))
  assert.deepEqual(say("never.com"), ["none", 0])
  assert.deepEqual(say("margaret-robinson.com"), ["running", 14])
  assert.deepEqual(say("dk.soera-store.com"), ["none", 0])
  assert.deepEqual(say("past-robinson.com"), ["earlier", 0])
  assert.deepEqual(say("strange.com"), ["unknown", null])
  assert.deepEqual(say("late.com"), ["none", 0])
  assert.deepEqual(say("new-strange.com"), ["unknown", null])
  assert.deepEqual(say("odd-robinson.com"), ["unknown", null]) // known, but without Google numbers
  assert.deepEqual(say("wrong-answer.com"), ["unknown", null]) // another store came back
  assert.equal(notes(w, "december.com"), "Google ads: 3 active / 9 total")
  assert.equal(notes(w, "checked.com"), "Google ads: none found (checked 2026-12-31)")
  assert.ok(!tt.calls.some((c) => /december|checked/.test(c)))
  // 1 + 1 for the two with ads, 4 for each of the five stores that had to be asked by address
  assert.deepEqual([r.ok, r.checked, r.left, r.spent, r.errors], [true, 11, 0, 22, []])
  assert.equal(w.tables.competitors.length, 13)
  assert.ok(!w.log.some((x) => x.method === "DELETE"))
})

test("a one-word address that only finds another store is asked by its own address", async () => {
  const tt = trendtrack({}, { "rosa.com": { live: 2 } })
  const host = (url, body) => url.pathname === "/v1/google-ads/query" ? new Response(JSON.stringify({ data: [{ advertiser: { domain: "rosashop.com", liveAds: { google: 88 } } }] }), { headers: { "x-usage-cost": "1" } }) : tt.host(url, body)
  const w = world([{ domain: "rosa.com" }], { host })
  const r = await checkCompetitorGoogleAds()
  assert.deepEqual([googleAdsOf(notes(w, "rosa.com")).active, r.spent], [2, 5])
})

test("the order: no answer yet first, biggest store first, then 'none', then 'not now'", async () => {
  const tt = trendtrack({}, {})
  world([{ domain: "past.com", notes: "Google ads: 0 active / 5 total" }, { domain: "none.com", notes: "Google ads: 0 active / 0 total" }, { domain: "small.com", last_full_month_visits: 10 }, { domain: "big.com", last_full_month_visits: 90000 }], tt)
  await checkCompetitorGoogleAds()
  const first = tt.calls.map((c) => c.split(" ")[1])
  assert.deepEqual(first.filter((d, i) => first.indexOf(d) === i), ["big.com", "small.com", "none.com", "past.com"])
})

test("TrendTrack out of credits or refusing the key: the run stops, the store stays to do, nothing is guessed", async () => {
  for (const [status, stopped, ok] of [[402, /insufficient/, false], [401, /insufficient/, false]]) {
    const tt = trendtrack({}, {}, { refuse: (n) => n > 2 && [status, "insufficient_credits"] })
    const w = world(Array.from({ length: 30 }, (_, i) => ({ domain: `shop${String.fromCharCode(97 + i % 26)}${i}.com` })), tt)
    const r = await checkCompetitorGoogleAds()
    assert.match(r.stopped, stopped)
    assert.ok(tt.calls.length <= 6, `${tt.calls.length} calls`)
    assert.equal(r.left, 30 - r.checked)
    assert.equal(w.tables.competitors.filter((c) => c.notes).length, r.checked)
    assert.equal(r.ok, r.checked > 0 || ok)
    // No credits: not every 15 minutes again, but after 6 hours
    const calls = tt.calls.length
    assert.equal((await checkCompetitorGoogleAds()).skipped, true)
    assert.equal(tt.calls.length, calls)
    w.tables.sync_status[0].ran_at = new Date(Date.now() - 7 * 3600_000).toISOString()
    assert.equal((await checkCompetitorGoogleAds()).skipped, undefined)
  }
})

test("TrendTrack's 'too many requests' stops the run quietly and the next run goes on", async () => {
  const w = world([{ domain: "one.com" }, { domain: "two.com" }, { domain: "three.com" }], trendtrack({}, {}, { refuse: (n) => n > 2 && [429, "rate_limited"] }))
  const r = await checkCompetitorGoogleAds()
  assert.deepEqual([r.ok, /busy/.test(r.stopped), r.left === 3 - r.checked], [true, true, true])
  const again = trendtrack({}, {})
  const fetchNow = globalThis.fetch
  globalThis.fetch = (u, i) => String(u).includes("api.trendtrack.io") ? again.host(new URL(String(u)), i?.body ? JSON.parse(i.body) : null) : fetchNow(u, i)
  assert.equal((await checkCompetitorGoogleAds()).left, 0)
  assert.ok(w.tables.competitors.every((c) => googleAdsOf(c.notes).checked))
})

test("a few failing stores don't stop the others; ten in a row do, and that run counts as failed", async () => {
  const many = (n) => Array.from({ length: n }, (_, i) => ({ domain: `shop${i}x.com` }))
  let w = world(many(12), trendtrack({}, {}, { refuse: (_, url, body) => /shop[35]x/.test(JSON.stringify(body?.search)) && [500, "internal"] }))
  let r = await checkCompetitorGoogleAds()
  assert.deepEqual([r.ok, r.checked, r.left, r.errors.length, r.stopped], [true, 10, 2, 2, undefined])
  assert.equal(notes(w, "shop3x.com"), null)
  w = world(many(40), trendtrack({}, {}, { refuse: () => [500, "internal"] }))
  r = await checkCompetitorGoogleAds()
  assert.deepEqual([r.ok, r.checked, r.left], [false, 0, 40])
  assert.match(r.stopped, /10 stores in a row/)
  assert.ok(w.tables.competitors.every((c) => c.notes === null))
})

test("never more credits than the owner said yes to, counted per month", async () => {
  const month = today().slice(0, 7)
  const tt = trendtrack({}, { "a-b.com": { live: 1 }, "c-d.com": { live: 1 } })
  const stores = [{ domain: "a-b.com" }, { domain: "c-d.com" }]
  const before = (spent, m) => ({ ran_at: new Date().toISOString(), result: { ok: true, checked: 1, left: 2, month: m, spent, errors: [] } })
  world(stores, tt, before(CREDIT_CAP - 9, month))
  let r = await checkCompetitorGoogleAds()
  assert.deepEqual([r.checked, r.ok, tt.calls.length], [0, true, 0])
  assert.match(r.stopped, /5088 TrendTrack credits used this month/)
  world(stores, tt, before(CREDIT_CAP, "2026-11"))
  r = await checkCompetitorGoogleAds()
  assert.deepEqual([r.checked, r.spent, r.month], [2, 8, month])
})

test("all checked: the list is read again after 6 hours, for stores that were added", async () => {
  const tt = trendtrack({}, {})
  const w = world([{ domain: "one.com" }], tt)
  assert.equal((await checkCompetitorGoogleAds()).left, 0)
  w.tables.competitors.push({ id: 99, domain: "added.com", notes: "", status: "new", trendtrack_id: "known" })
  assert.equal((await checkCompetitorGoogleAds()).skipped, true)
  w.tables.sync_status[0].ran_at = new Date(Date.now() - 6.1 * 3600_000).toISOString()
  assert.deepEqual([(await checkCompetitorGoogleAds()).checked, googleAdsOf(notes(w, "added.com")).state], [1, "none"])
})

test("more than 1,000 stores are all read, and the month's count that can't be read stops the check", async () => {
  const tt = trendtrack({}, {})
  const w = world(Array.from({ length: 1203 }, (_, i) => ({ domain: `s${i}.com`, notes: i % 20 ? "" : null })), tt)
  const r = await checkCompetitorGoogleAds()
  assert.deepEqual([r.checked, r.left], [1203, 0])
  assert.ok(w.tables.competitors.every((c) => googleAdsOf(c.notes).checked))
  fakeWorld({ tables: {}, hosts: { "api.trendtrack.io": tt.host }, fail: (t) => (t === "sync_status" ? "down" : null) })
  await assert.rejects(checkCompetitorGoogleAds(), /down/)
})

test("one cron, two jobs: visits from 04:00 to 09:45 UTC, the Google ads check in the other hours", async () => {
  const { GET } = await load("app/api/cron/competitor-visits/route.ts")
  const { CRON_JOBS } = await load("lib/cron-health.ts")
  for (const [time, job] of [["03:45", "competitor-google-ads"], ["04:00", "competitor-visits"], ["09:45", "competitor-visits"], ["10:00", "competitor-google-ads"]]) {
    mock.timers.enable({ apis: ["Date"], now: new Date(`2027-01-02T${time}:30Z`) })
    try {
      const google = job === "competitor-google-ads"
      const w = world(google ? [{ domain: "plain.com", notes: "" }] : [], trendtrack({}, {}))
      const call = () => GET(new NextRequest("https://x.test/api/cron/competitor-visits", { headers: { authorization: "Bearer test-cron" } }))
      const res = await call()
      // The work is done before the answer goes out: Vercel stops a run as soon as it has answered
      const saved = w.tables.sync_status.find((r) => r.key === job)?.result
      assert.equal(res.status, 200)
      assert.ok(saved, `${time}: nothing saved yet when it answered`)
      assert.equal((await res.json()).ok, saved.ok, time)
      if (google) assert.ok(googleAdsOf(notes(w, "plain.com")).checked)
      assert.deepEqual(w.tables.sync_status.map((r) => r.key).filter((k) => k.startsWith("cron:")), [`cron:${job}`], time)
      assert.ok(CRON_JOBS.some((j) => j.key === job))
      assert.equal((await GET(new NextRequest("https://x.test/api/cron/competitor-visits"))).status, 401)
    } finally { mock.timers.reset() }
  }
})

test("a check that breaks is a failed run on Automations, not a good one", async () => {
  const { GET } = await load("app/api/cron/competitor-visits/route.ts")
  mock.timers.enable({ apis: ["Date"], now: new Date("2027-01-02T12:00:30Z") })
  try {
    const w = fakeWorld({ tables: { competitors: [], sync_status: [] }, hosts: {}, fail: (t) => (t === "competitors" ? "down" : null) })
    const res = await GET(new NextRequest("https://x.test/api/cron/competitor-visits", { headers: { authorization: "Bearer test-cron" } }))
    assert.equal(res.status, 500)
    assert.match((await res.json()).error, /down/)
    assert.equal(w.tables.sync_status.find((r) => r.key === "cron:competitor-google-ads").ok, false)
  } finally { mock.timers.reset() }
})
