// A changed password ends the logins made with the old one, and media buyer fees that couldn't be read are an error, never
// "no fee" (audit, 22 Dec 2026). Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { createHmac } from "node:crypto"
import { load, fakeWorld, testEnv } from "./_fake-world.mjs"
import { createSession, verifySession, rolePassword } from "../src/lib/session.ts"

const env = (e) => {
  for (const k of ["ROLE_SECRET", "DASHBOARD_PASS", "COACH_PASS", "coach", "CS_PASS", "SUPPLIER_PASS"]) delete process.env[k]
  Object.assign(process.env, e)
}
const ALL = { ROLE_SECRET: "long secret", DASHBOARD_PASS: "own-1", COACH_PASS: "coach-1", CS_PASS: "cs-1", SUPPLIER_PASS: "sup-1" }
const VAR = { owner: "DASHBOARD_PASS", coach: "COACH_PASS", cs: "CS_PASS", supplier: "SUPPLIER_PASS" }

test("a new password ends that role's logins and nobody else's", async () => {
  for (const role of Object.keys(VAR)) {
    env(ALL)
    const cookies = Object.fromEntries(await Promise.all(Object.keys(VAR).map(async (r) => [r, await createSession(r)])))
    for (const r of Object.keys(VAR)) assert.equal(await verifySession(cookies[r]), r)
    process.env[VAR[role]] = "changed"
    for (const r of Object.keys(VAR)) assert.equal(await verifySession(cookies[r]), r === role ? null : r)
    assert.equal(await verifySession(await createSession(role)), role, "logging in again works")
  }
})

test("sessions from before this change stop, made-up ones too", async () => {
  env(ALL)
  const expires = Date.now() + 1000_000
  const old = createHmac("sha256", ALL.ROLE_SECRET).update(`owner.${expires}`).digest("hex")
  assert.equal(await verifySession(`owner.${expires}.${old}`), null)
  const cs = await createSession("cs")
  assert.equal(await verifySession(cs.replace("cs.", "owner.")), null)
  assert.equal(await verifySession("nobody.1.x"), null)
})

test("the dashboard's own jobs keep working without ROLE_SECRET, and with only the old coach variable", async () => {
  env({ DASHBOARD_PASS: "own-1", coach: "c-1" })
  assert.equal(await verifySession(await createSession("owner")), "owner")
  assert.equal(rolePassword("coach"), "c-1")
  assert.equal(await verifySession(await createSession("coach")), "coach")
  env({})
  await assert.rejects(createSession("owner"), /must be set/)
})

test("media buyer fees: a failed read is tried once more, then an error", async () => {
  testEnv()
  let tries = 0, down = 9
  const w = { tables: { store_settings: [{ store: "Carter & Collins", media_buyer_fee_pct: 5, media_buyer_fee_from: "2026-12-01" }] }, fail: () => (tries++ < down ? "database is busy" : null) }
  fakeWorld(w)
  const { loadFeeSettings } = await load("lib/fee-settings-server.ts")
  await assert.rejects(loadFeeSettings(), /Media buyer fee settings not read: database is busy/)
  tries = 0; down = 1
  assert.ok((await loadFeeSettings())["Carter & Collins"])
})
