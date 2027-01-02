// The order of the morning jobs (vercel.json), 31 Dec 2026: the queue of waiting feed changes ran 5 minutes before the
// Price Ladders and could take a store's whole 15% day after day. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stub, load } from "./helpers/app.mjs"

stub("@/lib/supabase", ["getServiceClient"])
const { crons } = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8"))
// One part of a schedule as numbers: "*" = all, "*/15", "5-55/10", "6,7"
const nums = (part, size) => part.split(",").flatMap((p) => {
  const [range, step = 1] = p.split("/")
  const [from, to = from] = range === "*" ? [0, size - 1] : range.split("-").map(Number)
  return Array.from({ length: size }, (_, i) => i).filter((i) => i >= from && i <= to && (i - from) % Number(step) === 0)
})
// Minutes after midnight (UTC) at which a path runs: "40 6,7 * * *" = 400 and 460, "40 * * * *" = every hour at :40
const runs = (path) => crons.filter((c) => c.path === path).flatMap((c) => { const [m, h] = c.schedule.split(" "); return nums(h, 24).flatMap((x) => nums(m, 60).map((y) => x * 60 + y)) })
const everyHourAt = (min) => Array.from({ length: 24 }, (_, h) => h * 60 + min)

test("the ladders take their feed places before the queue, after the check for changes made outside the dashboard", async () => {
  const [ladders] = runs("/api/cron/price-advance"), [queue] = runs("/api/cron/gmc")
  const checks = runs("/api/cron/gmc?sync=only")
  assert.ok(ladders + 5 <= queue, "the ladder run can take 5 minutes")
  assert.ok(checks.some((t) => t < ladders && ladders - t <= 10), "a check just before the ladders")
  // The times on the Automations list (Amsterdam winter time) are the times in vercel.json
  const { CRON_JOBS } = await load("src/lib/cron-health.ts")
  const when = (key) => CRON_JOBS.find((j) => j.key === key).when
  const clock = (t) => `${String(Math.floor(t / 60) + 1).padStart(2, "0")}:${t % 60}`
  assert.deepEqual([when("price-advance"), when("gmc")], [clock(ladders), clock(queue)])
})

// Owner, 2 Jan 2027 ("go fix all"): the three hourly jobs were written 24 times each, and 99 of the 100 places were taken
test("refresh, warm and the GMC check run every hour at their own minute, written once; the feed queue once a day", () => {
  assert.deepEqual(runs("/api/cron/refresh"), everyHourAt(0))
  assert.deepEqual(runs("/api/cron/warm"), everyHourAt(20)) // 20 minutes after the refresh it saves the pages for
  assert.deepEqual(runs("/api/cron/gmc?sync=only"), everyHourAt(40))
  assert.deepEqual(runs("/api/cron/gmc"), [6 * 60 + 55])
  // No second copy of one of them under another address (a job written twice runs twice)
  for (const job of ["refresh", "warm", "gmc"]) assert.equal(crons.filter((c) => c.path.startsWith(`/api/cron/${job}`)).length, job === "gmc" ? 2 : 1, job)
  assert.equal(crons.length, 31, "Vercel allows 100")
})
