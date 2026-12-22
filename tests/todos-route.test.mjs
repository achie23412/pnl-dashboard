// GET /api/todos names the reads that failed; a good answer (also of an empty store) names nothing. Real route, fake
// database. (audit, 22 Dec 2026)
import test from "node:test"
import assert from "node:assert/strict"
import { fake, fakeDb } from "./fake-app.mjs"

const none = async () => null
const fee = { down: false }
fake("@/lib/fee-settings-server", { loadFeeSettings: async () => { if (fee.down) throw new Error("timeout"); return {} } })
fake("@/lib/competitor-finder-cache", { cachedKeywords: async () => ({ keywords: [] }) })
fake("@/lib/usadrop-cogs", { usadropOrderCosts: none, usadropSheetUrl: () => null })
fake("@/lib/coach-report-send", { coachParts: () => [], readLog: none })
fake("@/lib/cron-health", { cronHealth: async () => [] })
fake("@/lib/launch-reminder", { launchStatus: async () => undefined })
globalThis.fetch = async () => Response.json({ rates: {} })
const timer = globalThis.setTimeout
globalThis.setTimeout = (f, ms) => timer(f, ms).unref() // the route's 8 second limits don't keep the test waiting
const { GET } = await import("../src/app/api/todos/route.ts")

test("the to-do list says which of its own reads failed", async () => {
  const db = fakeDb({})
  const missing = async () => { const r = await GET(); assert.equal(r.status, 200); return (await r.json()).missing }
  assert.deepEqual(await missing(), [])
  db.fail = (t) => (["daily_spend", "cs_tickets"].includes(t) ? "timeout" : null)
  fee.down = true
  assert.deepEqual(await missing(), ["media buyer fee (break-even ROAS is without it)", "ad spend", "product complaints"])
})
