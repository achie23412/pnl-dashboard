// Home, Daily Report, Profit & Loss, Real Results and the menu (audit, 22 Dec 2026). Run: npm test
// The small rules are tested directly; fetch-cache.ts and coach-report.ts with a fake browser / a fake database; the
// pages themselves by their source (they can't be opened in this test run). Nothing here calls a live service.
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { failedRead } from "../src/lib/failed-read.ts"
import { missingCogs, missingPerStore } from "../src/lib/missing-cogs.ts"
import { ordersWithVisits, visitDays } from "../src/lib/cvr.ts"
import { comparePeriod } from "../src/lib/compare-period.ts"
import { clearDraft, readDraft, saveDraft, savedAfter } from "../src/lib/month-draft.ts"
import { reloadQueue } from "../src/lib/reload-queue.ts"
import { badgeWait } from "../src/lib/badge-wait.ts"

const src = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8")
const ok = { data: [], error: null }
const bad = { data: null, error: { message: "database busy" } }
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms))

// "@/..." for the two files that are loaded for real below; the database and the supplier reads are fakes
const STUB = {
  "@/lib/supabase": "export const getServiceClient = () => globalThis.__fakeDb",
  "@/lib/fee-settings-server": "export const loadFeeSettings = async () => ({})",
  "@/lib/usadrop-cogs": "export const usadropOrderCosts = async () => ({ orders: [] })",
}
registerHooks({
  resolve(spec, ctx, next) {
    if (STUB[spec]) return { url: `data:text/javascript,${encodeURIComponent(STUB[spec])}`, shortCircuit: true }
    if (spec.startsWith("@/")) return next(new URL(`../src/${spec.slice(2)}.ts`, import.meta.url).href, ctx)
    return next(spec, ctx)
  },
})

// ---- MONEY-4 / ONE-5: a failed read is not €0

test("a failed revenue, spend, COGS or refunds read is named; all good = null", () => {
  assert.equal(failedRead({ Revenue: ok, "Ad spend": ok, COGS: ok, Refunds: ok }), null)
  assert.equal(failedRead({ Revenue: ok, "Ad spend": bad, COGS: ok, Refunds: ok }), "Ad spend not read (database busy)")
})

test("Home stops on a failed read before it shows or keeps anything", () => {
  const s = src("app/page.tsx")
  const load = s.slice(s.indexOf("async function load("), s.indexOf("const revenueEur"))
  assert.ok(!load.includes("if (silent && results.some((r) => r.error)) return"))
  const stop = load.indexOf("if (failed) { setLoadError(failed)")
  assert.ok(stop > 0 && stop < load.indexOf("setCache(") && stop < load.indexOf("setRevenue(revRows)"))
  assert.match(load, /if \(!results\.some\(\(r\) => r\.error\)\) setCache\("hub-data"/) // visits or refresh time failed: shown, not kept
  assert.ok(!/failedRead\(\{[^}]*(results\[3\]|results\[4\])/.test(load)) // the refresh time and the visits don't block the page
  assert.match(load, /setLoadError\(null\)\n\s+goodNumbers\.current = true/) // a good reload clears the line
})

test("Daily Report: a failed read hides the numbers, and other dates are never loaded silently", () => {
  const s = src("app/daily-report/page.tsx")
  assert.match(s, /const silent = live && shown\.current === range/)
  assert.match(s, /if \(failed\) \{ shown\.current = ""; setUdOrders\(null\); setLoadError\(failed\); setLoading\(false\); return \}/)
  assert.match(s, /const hasData = !loading && !loadError && storeRows\.length > 0/)
  assert.ok(s.indexOf(") : loadError ? (") < s.indexOf("No data for ${rangeLabel}"))
})

// ---- MONEY-1: orders without a supplier cost

test("orders without a supplier cost: ShipGoods without a bill, USAdrop without a quote, days the supplier doesn't have", () => {
  const ordersAt = new Map([
    ["LUMEGLASSES|2026-12-20", 8], // 2 of 8 billed
    ["Carter & Collins|2026-12-20", 4], // USAdrop, 3 without a quote
    ["LUMEGLASSES|2026-12-21", 5], // not at the supplier yet, nothing saved
    ["Susan & Allen|2026-12-21", 6], // no supplier row, but a saved daily COGS
    ["Walsh & Farley|2026-12-21", 3], // everything priced
    ["LUMEGLASSES|2026-11-01", 9], // outside the days
  ])
  const supplier = new Map([
    ["LUMEGLASSES|2026-12-20", { cogs: 20, estOrders: 6 }],
    ["Carter & Collins|2026-12-20", { cogs: 0, estOrders: 0 }],
    ["Walsh & Farley|2026-12-21", { cogs: 30, estOrders: 0 }],
  ])
  const missing = missingCogs({
    ordersAt, supplier,
    unpaid: [{ store: "Carter & Collins", date: "2026-12-20", unpaid: 3 }, { store: "Walsh & Farley", date: "2026-12-21", unpaid: 0 }],
    savedDays: new Set(["Susan & Allen|2026-12-21"]),
    from: "2026-12-01", to: "2026-12-21",
  })
  assert.deepEqual(missingPerStore(missing), { LUMEGLASSES: 11, "Carter & Collins": 3 })
})

test("nothing is missing for a store without orders", () => {
  assert.deepEqual(missingPerStore(missingCogs({ ordersAt: new Map(), supplier: new Map(), unpaid: [], savedDays: new Set(), from: "2026-12-01", to: "2026-12-21" })), {})
})

test("Home shows the count, and never calls COGS estimated", () => {
  const s = src("app/page.tsx")
  assert.match(s, /no supplier cost yet \(counted €0\)/)
  assert.match(s, /cogsOpen \? "partial" : "actual"/)
  assert.ok(!s.includes(': "estimated"'))
  assert.ok(!s.includes("Some COGS are missing")) // could never show: estCogs is always 0 since 12 Dec
})

// ---- EXTRA MONEY-2: one CVR rule

test("CVR counts only orders of store days that have visits", () => {
  const rev = [{ store: "A", date: "2026-12-20", orders: 10 }, { store: "A", date: "2026-12-21", orders: 10 }, { store: "B", date: "2026-12-20", orders: 7 }]
  const days = visitDays([{ store: "A", date: "2026-12-20" }])
  assert.equal(ordersWithVisits(rev, days), 10) // 10 ÷ 500 visits = 2.0%, not 4.0%
  assert.equal(ordersWithVisits(rev, visitDays([])), 0)
  assert.match(src("app/daily-report/page.tsx"), /\(cvrOrders \/ storeSessions\) \* 100/)
  assert.ok(!src("app/page.tsx").includes("(rev.orders / ses) * 100"))
})

// ---- MONEY-14: full days only

test("a range that ends today compares its full days", () => {
  // Last 7 days on 22 Dec: 16–21 Dec with 10–15 Dec
  assert.deepEqual(comparePeriod("2026-12-16", "2026-12-22", "2026-12-22", false), { running: true, to: "2026-12-21", prevFrom: "2026-12-10", prevTo: "2026-12-15" })
  // This month: 1–21 Dec with 1–21 Nov
  assert.deepEqual(comparePeriod("2026-12-01", "2026-12-22", "2026-12-22", true), { running: true, to: "2026-12-21", prevFrom: "2026-11-01", prevTo: "2026-11-21" })
})

test("a finished range, one day and the first of the month compare as before", () => {
  assert.deepEqual(comparePeriod("2026-12-15", "2026-12-21", "2026-12-22", false), { running: false, to: "2026-12-21", prevFrom: "2026-12-08", prevTo: "2026-12-14" })
  assert.deepEqual(comparePeriod("2026-12-22", "2026-12-22", "2026-12-22", false), { running: false, to: "2026-12-22", prevFrom: "2026-12-21", prevTo: "2026-12-21" })
  assert.deepEqual(comparePeriod("2026-12-01", "2026-12-01", "2026-12-01", true), { running: false, to: "2026-12-01", prevFrom: "2026-11-01", prevTo: "2026-11-01" })
  // March (31 days) with February: up to its last day, never into March
  assert.deepEqual(comparePeriod("2027-03-01", "2027-03-31", "2027-04-05", true), { running: false, to: "2027-03-31", prevFrom: "2027-02-01", prevTo: "2027-02-28" })
})

// ---- MONEY-10 / ONE-3 / EXTRA MONEY-1 / EXTRA MONEY-3 / ONE-13: Profit & Loss

test("Profit & Loss: rates before rows, good rates kept, backup rates named, old error cleared, open COGS reloaded", () => {
  const s = src("app/profit-loss/page.tsx")
  const load = s.slice(s.indexOf("const load = async"), s.indexOf("useEffect(() => {\n    load()"))
  assert.ok(load.indexOf("await read") > 0 && load.indexOf("await read") < load.indexOf("setRaw("))
  assert.match(load, /withTimeLimit\(fetchEurRates\([^\n]+, 10_000\)\.catch\(\(\) => FALLBACK_RATES\)/) // a hanging rate service never keeps the page on Loading
  assert.match(load, /keepGoodRates\(goodRates\.current, `2026-09-01\|\$\{day\}`/)
  assert.ok(load.indexOf("setError(null)") > load.indexOf("setRaw("))
  assert.match(s, /raw && rates\.fallback && <Notice tone="warning">/)
  assert.match(s, /useLiveReload\(\(\) => \{ loadDisputes\(\); return Promise\.all\(\[load\(true\), loadOpenCogs\(\)\]\) \}\)/) // the slow disputes don't hold it up
})

// ---- MONEY-12 / ONE-13: Real Results

const fakeStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) } }

test("an unsaved month comes back for that month only, and is gone after Save", () => {
  const st = fakeStorage()
  const data = { lines: [{ id: "1", label: "Shopify", amounts: [39] }], income: {} }
  saveDraft(st, "2026-12", data, "2026-12-22T10:00:00.000Z")
  assert.deepEqual(readDraft(st, "2026-12"), { at: "2026-12-22T10:00:00.000Z", data })
  assert.equal(readDraft(st, "2026-11"), null)
  clearDraft(st, "2026-12")
  assert.equal(readDraft(st, "2026-12"), null)
})

test("a broken draft or a browser without storage never breaks the page", () => {
  const st = fakeStorage()
  st.setItem("real-results:draft:2026-12", "{not json")
  assert.equal(readDraft(st, "2026-12"), null)
  st.setItem("real-results:draft:2026-12", JSON.stringify({ at: "2026-12-22T10:00:00.000Z", data: {} }))
  assert.equal(readDraft(st, "2026-12"), null)
  const no = { getItem() { throw new Error("blocked") }, setItem() { throw new Error("full") }, removeItem() { throw new Error("blocked") } }
  assert.doesNotThrow(() => { saveDraft(no, "2026-12", { lines: [] }, "x"); clearDraft(no, "2026-12") })
  assert.equal(readDraft(no, "2026-12"), null)
})

test("the page warns when the month was saved elsewhere after the typing", () => {
  assert.equal(savedAfter("2026-12-22T10:00:00.000Z", "2026-12-22T11:00:00+00:00"), true)
  assert.equal(savedAfter("2026-12-22T10:00:00.000Z", "2026-12-22T09:00:00+00:00"), false)
  assert.equal(savedAfter("2026-12-22T10:00:00.000Z", null), false)
})

test("Real Results never reloads over unsaved typing", () => {
  const s = src("app/real-results/page.tsx")
  assert.match(s, /const typing = \(\) => silent && \(now\.current\.dirty \|\| isUserEditing\(\)\)/)
  assert.match(s, /if \(now\.current\.month !== m \|\| typing\(\)\) return/)
  assert.match(s, /reason === "tick" \? undefined : load\(month, true\)/)
})

// ---- ONE-7: a save during a busy reload

test("a save during a busy reload runs one more reload after it", async () => {
  const seen = []
  let release
  const q = reloadQueue((reason) => { seen.push(reason); return seen.length === 1 ? new Promise((r) => { release = r }) : undefined })
  q.run("tick")
  await wait()
  q.run("change"); q.run("fresh"); q.run("change") // several while busy = one extra reload
  assert.deepEqual(seen, ["tick"])
  release()
  await wait(5)
  assert.deepEqual(seen, ["tick", "change"])
})

test("a tick or coming back to the tab during a busy reload isn't repeated; a failed reload doesn't block the next", async () => {
  const seen = []
  const q = reloadQueue(async (reason) => { seen.push(reason); await wait(5); throw new Error("offline") })
  q.run("change")
  await wait()
  q.run("tick"); q.run("focus")
  await wait(20)
  assert.deepEqual(seen, ["change"])
  q.run("tick")
  await wait(20)
  assert.deepEqual(seen, ["change", "tick"])
})

test("nothing reloads after the page is left", async () => {
  const seen = []
  const q = reloadQueue(async (reason) => { seen.push(reason); await wait(5) })
  q.run("tick")
  await wait()
  q.run("change")
  q.stop()
  await wait(20)
  assert.deepEqual(seen, ["tick"])
})

test("a read after a save is not given the answer of a read from before it", async () => {
  const answers = []
  globalThis.window = {
    location: { origin: "http://localhost", pathname: "/x" },
    dispatchEvent: () => true,
    fetch: () => new Promise((r) => answers.push((n) => r(new Response(JSON.stringify({ n }), { headers: { "content-type": "application/json" } })))),
  }
  try {
    const { installFetchCache, clearFetchCache } = await import("../src/lib/fetch-cache.ts")
    installFetchCache()
    const before = window.fetch("/api/thing")
    clearFetchCache() // what every save does
    const after = window.fetch("/api/thing")
    await wait()
    assert.equal(answers.length, 2) // the second read really goes to the server
    answers[0]("old"); answers[1]("new")
    assert.deepEqual(await (await before).json(), { n: "old" })
    assert.deepEqual(await (await after).json(), { n: "new" })
  } finally {
    delete globalThis.window
  }
})

// ---- ONE-14: the red numbers in the menu

test("the menu numbers are read again a second after a save, at most once per 5 s", () => {
  const now = 1_000_000
  assert.equal(badgeWait("change", now, 0), 1000)
  assert.equal(badgeWait("change", now, now - 1000), 4000)
  assert.equal(badgeWait("fresh", now, now - 2000), 0) // the read just before can have come from the saved copy
  assert.equal(badgeWait("fresh", now, now - 60_000), null)
  assert.equal(badgeWait("tick", now, 0), null)
})

test("the supplier login gets it too: the listener is set before the menu stops for that login", () => {
  const s = src("components/NavBar.tsx")
  assert.ok(s.indexOf("badgeWait((e as CustomEvent)") > 0 && s.indexOf("badgeWait((e as CustomEvent)") < s.indexOf('if (r === "cs" || r === "supplier") return'))
})

// ---- PLATFORM-5 and ONE-3: the Slack pause and the coach picture

// A fake database: every query answers `answer()`, whatever is asked
const fakeDb = (answer) => {
  const q = new Proxy(function () {}, { get: (_, k) => (k === "then" ? (res, rej) => Promise.resolve(answer()).then(res, rej) : () => q) })
  return q
}

test("the Slack pause counts as on when it can't be read, and that is not remembered", async () => {
  const { slackPaused, setSlackPaused } = await import("../src/lib/coach-report.ts")
  let row = bad
  globalThis.__fakeDb = fakeDb(() => row)
  assert.equal(await slackPaused(), true)
  row = { data: null, error: null } // never paused
  assert.equal(await slackPaused(), false) // asked again at once, not 15 s later
  row = bad
  await assert.rejects(() => setSlackPaused(true), /Slack pause not saved/)
  row = { data: null, error: null }
  await setSlackPaused(true)
  assert.equal(await slackPaused(), true)
})

test("no coach picture on the backup exchange rates", async () => {
  const { buildCoachReport } = await import("../src/lib/coach-report.ts")
  globalThis.__fakeDb = fakeDb(() => ok)
  const real = globalThis.fetch
  globalThis.fetch = async () => { throw new Error("offline") }
  try {
    await assert.rejects(() => buildCoachReport(), /Exchange rates not available/)
  } finally {
    globalThis.fetch = real
  }
})
