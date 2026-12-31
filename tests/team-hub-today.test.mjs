// Team Hub "today": Hubstaff gives a row per project or task, all of them count (31 Dec 2026). Made-up hours. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { fake } from "./fake-app.mjs"

process.env.HUBSTAFF_REFRESH_TOKEN = "x"
const today = new Date().toISOString().slice(0, 10)
const row = (user_id, tracked, overall) => ({ user_id, date: today, tracked, overall })
const person = (user_id) => ({ user_id, membership_status: "active", membership_role: "user", user: { name: `Test ${user_id}` } })
fake("@/lib/hubstaff", {
  fetchOrganizations: async () => [{ id: 1, name: "Test" }], fetchMembers: async () => [person(1), person(2)], fetchLastActivities: async () => [],
  fetchDailyActivities: async () => [row(1, 10800, 5400), row(2, 1800, 1800), row(1, 3600, 3600)],
  fetchTasks: async () => [], fetchProjects: async () => [], isHiddenMember: () => false,
})
fake("@/lib/commslayer", { cl: async () => ({}), commslayerTokens: () => [] })
const { GET } = await import("../src/app/api/team-hub/route.ts")

test("two projects today: hours added up, activity over all of them", async () => {
  const j = await (await GET(new Request("http://x/api/team-hub?fresh=1"))).json()
  const [one, two] = [1, 2].map((id) => j.members.find((m) => m.user_id === id))
  assert.deepEqual([one.today_tracked.display, one.today_activity_pct], ["4h 0m", 63]) // 9,000 of 14,400 seconds
  assert.deepEqual([two.today_tracked.display, two.today_activity_pct], ["0h 30m", 100])
  assert.equal(j.stats.total_hours_today, "4h 30m")
})
