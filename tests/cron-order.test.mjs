// The order of the morning jobs (vercel.json), 31 Dec 2026: the queue of waiting feed changes ran 5 minutes before the
// Price Ladders and could take a store's whole 15% day after day. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stub, load } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
const { crons } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"))
// Minutes after midnight (UTC) at which a path runs: "40 6,7 * * *" = 400 and 460
const runs = (path) => crons.filter((c) => c.path === path).flatMap((c) => { const [m, h] = c.schedule.split(" "); return h.split(",").map((x) => Number(x) * 60 + Number(m)) })

test("the ladders take their feed places before the queue, after the check for changes made outside the dashboard", async () => {
  const [ladders] = runs("/api/cron/price-advance"), [queue] = runs("/api/cron/gmc")
  const checks = crons.filter((c) => c.path.startsWith("/api/cron/gmc?sync=only")).flatMap((c) => runs(c.path))
  assert.ok(ladders + 5 <= queue, "the ladder run can take 5 minutes")
  assert.ok(checks.some((t) => t < ladders && ladders - t <= 10), "a check just before the ladders")
  // One check in every hour of the day
  assert.deepEqual(checks.map((t) => Math.floor(t / 60)).sort((a, b) => a - b), Array.from({ length: 24 }, (_, i) => i))
  assert.equal(crons.length, 99, "Vercel allows 100")
  // The times on the Automations list (Amsterdam winter time) are the times in vercel.json
  const { CRON_JOBS } = await load("src/lib/cron-health.ts")
  const when = (key) => CRON_JOBS.find((j) => j.key === key).when
  const clock = (t) => `${String(Math.floor(t / 60) + 1).padStart(2, "0")}:${t % 60}`
  assert.deepEqual([when("price-advance"), when("gmc")], [clock(ladders), clock(queue)])
})
