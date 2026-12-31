// Slack Overview with a copy a browser kept from before the overall view (31 Dec 2026): the page broke on it right after the
// update. Now it is left alone and Slack is read again. Made-up lines. Run: npm test
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { load, stub } from "./helpers/app.mjs"
import { open } from "./helpers/page.mjs"

stub("@/lib/live", ["useLiveReload"])
Object.assign(globalThis.__app, { useLiveReload: () => null })
const kept = {}
let asked, saved, fresh
globalThis.window = { scrollTo() {}, addEventListener() {}, removeEventListener() {} }
globalThis.localStorage = { getItem: (k) => kept[k] ?? null, setItem: (k, v) => { kept[k] = v } }
globalThis.fetch = async (url) => { asked.push(String(url)); return Response.json({ overview: String(url).includes("refresh=1") ? fresh : saved }) }
const zero = { asked: 0, back: 0, left: 0 }
const line = (id, more) => ({ id, supplier: "usadrop", topic: "Orders", tab: "none", tone: "red", label: "No answer", what: id, full: id, channel: "usadrop-open-orders", url: null, at: "2026-12-29T09:00:00.000Z", by: "the dashboard", times: 1, said: null, fact: "", kind: "Not shipped", ...more })
const copy = (rows, more) => ({ at: new Date().toISOString(), days: 30, rows, money: [], totals: { shipgoods: zero, usadrop: zero }, warnings: [], ...more })
const first = { at: "2026-12-29T09:00:00.000Z", person: false, tag: true }
const OLD = copy([line("old")])
const HALF = copy([line("good", { first }), line("half")], { wrote: { usadrop: null, shipgoods: null } })
const NO_NAMES = copy([line("no names", { first })])
const NEW = copy([line("new", { first })], { wrote: { usadrop: null, shipgoods: null } })
const { default: Page } = await load("src/app/slack-overview/page.tsx")
const shown = (page) => page.all((p) => !!p.onShow && !!p.data).map((p) => p.data.rows.map((r) => r.id).join())
const reads = () => asked.filter((u) => u.includes("refresh=1")).length

beforeEach(() => { asked = []; saved = NEW; fresh = NEW; for (const k of Object.keys(kept)) delete kept[k] })

test("a copy from before the update isn't shown, the new one is", async () => {
  for (const before of [OLD, HALF, NO_NAMES]) {
    kept["slack-overview"] = JSON.stringify(before)
    const page = open(Page)
    assert.deepEqual(shown(page), [], "nothing from the older copy, not even for a moment")
    await page.settle()
    assert.deepEqual(shown(page), ["new"])
    assert.equal(JSON.parse(kept["slack-overview"]).rows[0].id, "new", "the browser keeps the new one")
  }
  assert.equal(reads(), 0, "the server had a new copy: Slack isn't read again")
})
test("the server has an older copy too: Slack is read again and that is shown", async () => {
  saved = OLD
  kept["slack-overview"] = JSON.stringify(OLD)
  const page = open(Page)
  await page.settle()
  assert.equal(reads(), 1)
  assert.deepEqual(shown(page), ["new"])
})
test("a good copy is shown at once", () => {
  kept["slack-overview"] = JSON.stringify(NEW)
  assert.deepEqual(shown(open(Page)), ["new"])
})
