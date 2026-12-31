// Home / To-do / Automations fixes (audit, 20 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { lastRefreshRun, RUNNING_MAX_MS } from "../src/lib/last-refresh.ts"
import { stepError } from "../src/lib/cron-step-error.ts"
import { keepGoodRates } from "../src/lib/keep-rates.ts"
import { buildIssueTodos, settleIssueTicks, issueIdsNote } from "../src/lib/issue-todos.ts"

// ---- Data refresh to-do: a run still going is not "stale" ----
const NOW = Date.parse("2026-12-20T12:00:00Z")
const iso = (msAgo) => new Date(NOW - msAgo).toISOString()

test("a refresh that is still running is skipped: the last finished run counts", () => {
  const rows = [
    { status: "running", error: null, started_at: iso(30_000), completed_at: null },
    { status: "success", error: null, started_at: iso(600_000), completed_at: iso(570_000) },
  ]
  assert.equal(lastRefreshRun(rows, NOW).status, "success")
})

test("a running row older than the longest run never finished: it counts as failed", () => {
  const rows = [
    { status: "running", error: null, started_at: iso(RUNNING_MAX_MS + 60_000), completed_at: null },
    { status: "success", error: null, started_at: iso(3_600_000), completed_at: iso(3_570_000) },
  ]
  const r = lastRefreshRun(rows, NOW)
  assert.equal(r.status, "error")
  assert.match(r.error, /didn't finish/)
  assert.equal(r.completed_at, rows[0].started_at)
})

test("only running rows (all fresh) = no run to judge yet; a partial run is passed on as it is", () => {
  assert.equal(lastRefreshRun([{ status: "running", error: null, started_at: iso(5_000), completed_at: null }], NOW), null)
  assert.equal(lastRefreshRun([], NOW), null)
  const partial = { status: "partial", error: "Meta: token", started_at: iso(60_000), completed_at: iso(30_000) }
  assert.equal(lastRefreshRun([partial], NOW), partial)
})

// ---- Automations: a step that failed one level down ----
test("a step that is { error } fails the run, with the step's name", () => {
  assert.equal(stepError({ watch: [], sync: [], queue: { error: "database timeout" } }), "queue: database timeout")
  assert.equal(stepError({ imported: { imported: 2, skipped: 0, failed: [] }, pnl: { rows: 0, stores: [], error: "no store answered" } }), "pnl: no store answered")
  assert.equal(stepError({ added: 0, slack: { error: "ratelimited" } }), "slack: ratelimited")
})

test("a per-store or per-page list item with an error fails the run and names the store or page", () => {
  assert.equal(stepError({ watch: [{ store: "A", products: 10, changes: [] }, { store: "B", error: "Shopify 500" }] }), "watch B: Shopify 500")
  assert.equal(stepError({ warmed: [{ url: "/api/a", status: 200, seconds: 1 }, { url: "/api/listing-workflow", status: 500, seconds: 2 }] }), "warmed /api/listing-workflow: HTTP 500")
  // a warm page that only took longer than warm waits is no failure (the page keeps running and fills its cache)
  assert.equal(stepError({ warmed: [{ url: "/api/b", error: "The operation was aborted due to timeout" }] }), null)
  assert.equal(stepError({ warmed: [{ url: "/api/c", error: "fetch failed" }] }), "warmed /api/c: fetch failed")
})

test("normal answers of every cron stay OK", () => {
  // gmc, sync=only, with Merchant Center not set up
  assert.equal(stepError({ watch: [{ store: "A", products: 3, changes: [], seeded: true }], sync: "GOOGLE_MERCHANT_SA_JSON not set" }), null)
  // gmc daily: per-store sync results (price_suggestions_error is not a failed run) and the queue
  assert.equal(stepError({ watch: [], sync: [{ store: "A", items: 4, price_suggestions_error: "quota" }], queue: { applied: 3, moved_to_tomorrow: 1, failed: 0 } }), null)
  // warm: catalog sync with error null, claudeKey as text, store orders as text per store, every page 200
  assert.equal(stepError({ sync: { rows: 4, errors: [] }, catalogSync: { synced: 9, error: null }, refunds: { checked: 1 }, claudeKey: "ok", storeOrders: { A: "12 orders" }, warmed: [{ url: "/x", status: 200, seconds: 3 }] }), null)
  // listing-drafts: a listing that can't get its draft yet is an item result (own ok flag), not a failed run
  assert.equal(stepError({ ok: true, approved: 2, tried: 2, made: 1, results: [{ id: 1, store: "A", ok: false, error: "not in stock" }, { id: 2, store: "A", ok: true }] }), null)
  // coach-report in the old mode ("already sent today" per part) and its skipped answers
  assert.equal(stepError({ warning: "x", results: [{ part: "hub", ok: false, error: "already sent today" }] }), null)
  assert.equal(stepError({ skipped: "only run 1 posts while the log table is missing" }), null)
  // opportunities: competitor stores that answered 429/403 are not a failed run (only warm's pages are)
  assert.equal(stepError({ ok: true, round: 2, failed: [{ domain: "x.com", status: 429 }], remaining: 10, recompute: null }), null)
  // price-advance: ladder results carry a status word
  assert.equal(stepError({ stepped: [{ product: "p", store: "A", ok: false, msg: "no room" }], results: [{ product: "p", store: "A", status: "hold", reason: "r" }] }), null)
  // qc-check, price-deductions, pipeline, competitor-visits
  assert.equal(stepError({ added: 1, posted: 0, waiting: 0, slack_errors: [], sync: { checked: 1 }, errors: [], slack: { paused: true, announcements: { skipped: "paused" }, errors: [] } }), null)
  assert.equal(stepError({ price: { sync: { checked: 1 }, post: { posted: 0 } }, cases: { usadrop: { error: "login" } } }), null) // two levels down: not looked at
  assert.equal(stepError({ ok: true, idle: true, phase: "none" }), null)
  assert.equal(stepError({ ok: true, month: "2026-11", errors: ["x.com: 404"], notFound: [] }), null)
  assert.equal(stepError(null), null)
})

test("a step with its own Automations line is left to that line", () => {
  assert.equal(stepError({ sent: "hub", unusual: { error: "no data" } }, ["unusual"]), null)
  assert.equal(stepError({ sent: "hub", unusual: { error: "no data" } }), "unusual: no data")
})

// ---- EUR rates: a failed download keeps the last good rates for the same dates ----
const good = { dates: ["2026-12-18"], byDate: { "2026-12-18": { USD: 1.05, GBP: 0.83, AUD: 1.6 } }, fallback: false }
const backup = { dates: [], byDate: {}, fallback: true }

test("a reload whose rate download failed keeps the last good rates for the same dates", () => {
  const first = keepGoodRates(null, "a|b", good)
  assert.equal(first.rates, good)
  const again = keepGoodRates(first.last, "a|b", backup)
  assert.equal(again.rates, good)
  assert.equal(again.last, first.last)
})

test("other dates get no borrowed rates: the backup rates (and their note) show", () => {
  const first = keepGoodRates(null, "a|b", good)
  assert.equal(keepGoodRates(first.last, "a|c", backup).rates, backup)
  assert.equal(keepGoodRates(null, "a|b", backup).rates, backup)
})

// ---- To-do: a ticked issue group stays ticked while its items only go away ----
const refund = (id, store = "Susan & Allen") => ({ id, store, order_number: `#${id}`, amount: 10, currency: "USD", amount_eur: 9, approval_status: "approved", shopify_status: "not_refunded", threat: false })
const notDone = (items) => items.find((t) => t.key.startsWith("issue:refund-not-done:"))

test("issue groups carry their item ids; a tick saves them as a short note", () => {
  const t = notDone(buildIssueTodos({ refunds: [refund(1), refund(2), refund(3)] }))
  assert.equal(t.ids.length, 3)
  assert.match(issueIdsNote(t.ids), /^[0-9a-z]+( [0-9a-z]+){2}$/)
  assert.equal(issueIdsNote(undefined), null)
  assert.equal(issueIdsNote(["bad id!", ""]), null)
})

test("3 refunds ticked, one resolved: the group of 2 stays ticked under the ticked key", () => {
  const before = notDone(buildIssueTodos({ refunds: [refund(1), refund(2), refund(3)] }))
  const row = { auto_key: before.key, note: issueIdsNote(before.ids) }
  const after = buildIssueTodos({ refunds: [refund(1), refund(3)] })
  assert.notEqual(notDone(after).key, before.key) // the hash of the ids changed
  const settled = notDone(settleIssueTicks(after, [row]))
  assert.equal(settled.done, true)
  assert.equal(settled.key, before.key) // unticking it unticks the row that was ticked
})

test("a new item the tick didn't cover opens the group again, with its new key", () => {
  const before = notDone(buildIssueTodos({ refunds: [refund(1), refund(2)] }))
  const row = { auto_key: before.key, note: issueIdsNote(before.ids) }
  const after = buildIssueTodos({ refunds: [refund(1), refund(4)] })
  const settled = notDone(settleIssueTicks(after, [row]))
  assert.equal(settled.done, false)
  assert.equal(settled.key, notDone(after).key)
})

test("exact keys still count; old ticks without ids only match exactly; another store's tick doesn't cover", () => {
  const items = buildIssueTodos({ refunds: [refund(1), refund(2, "Walsh & Farley")] })
  const sa = items.find((t) => t.store === "Susan & Allen")
  const wf = items.find((t) => t.store === "Walsh & Farley")
  const settled = settleIssueTicks(items, [{ auto_key: sa.key, note: null }, { auto_key: "issue:refund-not-done:Susan & Allen:old", note: null }])
  assert.equal(settled.find((t) => t.store === "Susan & Allen").done, true)
  assert.equal(settled.find((t) => t.store === "Walsh & Farley").done, false)
  // A Susan & Allen tick covering refund 2's id doesn't tick Walsh & Farley's group (other store, other key prefix)
  const cross = settleIssueTicks(items, [{ auto_key: "issue:refund-not-done:Susan & Allen:x", note: issueIdsNote(wf.ids) }])
  assert.equal(cross.find((t) => t.store === "Walsh & Farley").done, false)
})

// ---- Out of stock (24 Dec 2026) ----
test("an unclear out-of-stock answer is a to-do; a new answer or the next weekly question is a new one", () => {
  const ago = (h) => new Date(Date.now() - h * 3_600_000).toISOString()
  const wait = (reply) => buildIssueTodos({ waitingOnUs: [{ kind: "case", id: 7, reply, supplier: "USAdrop", store: "Susan & Allen", ref: "Test Coat, Dark Green", status: "waiting_keano", since: reply }] }).find((t) => t.key.startsWith("issue:supplier-waits"))
  assert.match(wait(ago(20)).why, /Test Coat, Dark Green/)
  assert.notEqual(wait(ago(20)).key, wait(ago(30)).key)
  const late = (kind, asked) => buildIssueTodos({ overdueCases: [{ id: 7, kind, supplier: "USAdrop", store: null, ref: "Test Coat, Dark Green", since: ago(100), asked }] })[0]
  assert.match(late("stock", "a").title, /hasn't answered the stock question for Test Coat, Dark Green in 4 days/)
  assert.notEqual(late("stock", "a").key, late("stock", "b").key)
  assert.equal(late("qc", "a").key, late("qc", "b").key) // the other kinds keep their ticks
  // Lower prices come back on the weekly list, so they are no to-do; about an order the message is ready to copy (31 Dec 2026)
  assert.deepEqual([late("price"), late("cost")], [undefined, undefined])
  assert.deepEqual([late("not_shipped").href, late("qc").href], ["/slack-overview", "/supplier-chats"])
})
