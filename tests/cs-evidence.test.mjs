// Proof files of a refund: a database that can't be read never takes the other files off it (31 Dec 2026). Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { fakeDb } from "./fake-app.mjs"

const route = await import("../src/app/api/cs-evidence/route.ts")
const PATHS = ["refunds/7/1-a.png", "refunds/7/2-b.png"]
let db, stored
beforeEach(() => {
  db = fakeDb({ cs_refunds: [{ id: 7, attachments: PATHS.map((path) => ({ path, name: path })) }], cs_refund_history: [] })
  stored = [...PATHS]
  db.storage = { from: () => ({ upload: async (p) => { stored.push(p); return { error: null } }, remove: async (l) => { stored = stored.filter((p) => !l.includes(p)); return { error: null } } }) }
})
const files = () => db.tables.cs_refunds[0].attachments.map((a) => a.path)
const add = () => {
  const f = new FormData()
  f.set("refund_id", "7")
  f.set("file", new File([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], "c.png", { type: "image/png" }))
  return route.POST(new Request("http://x/api/cs-evidence", { method: "POST", body: f }))
}
const remove = () => route.DELETE(new Request(`http://x/api/cs-evidence?refund_id=7&path=${encodeURIComponent(PATHS[0])}`, { method: "DELETE" }))
const unread = (t, a) => (t === "cs_refunds" && a === "select" ? "timeout" : null)

test("adding and removing a file keeps the others", async () => {
  assert.equal((await add()).status, 200)
  assert.equal(files().length, 3)
  assert.equal((await remove()).status, 200)
  assert.deepEqual([files().length, files().includes(PATHS[0]), stored.length], [2, false, 2])
})

test("the files can't be read: an error, nothing is changed and no loose file stays behind", async () => {
  db.fail = unread
  for (const act of [add, remove]) {
    const r = await act()
    assert.equal(r.status, 500)
    assert.match((await r.json()).error, /nothing is changed: try again/)
    assert.deepEqual([files(), stored], [PATHS, PATHS])
  }
  assert.equal(db.log.length, 0)
})

test("a removed file that can't be taken off the list is an error, not a success", async () => {
  db.fail = (t, a) => (t === "cs_refunds" && a === "update" ? "timeout" : null)
  assert.equal((await remove()).status, 500)
})
