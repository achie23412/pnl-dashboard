// Sonnet calls stay under Claude's limit per minute (src/lib/claude-limit.ts). 27 Dec 2026: 24 competitor pages read at a
// time, 179 calls refused and those pages skipped. Run: npm test
import { fake, fakeDb } from "./fake-app.mjs"
import { test, beforeEach } from "node:test"
import assert from "node:assert/strict"
import { readdirSync, readFileSync } from "node:fs"

const PRODUCT = { title: "Midi Dress", handle: "midi-dress", options: [{ name: "Size", values: ["S", "M"] }] }
const world = { claude: null, elsewhere: [], source: [] }
class Anthropic { messages = { create: (p, o) => world.claude(p, o) } }
fake("@anthropic-ai/sdk", { default: Anthropic })
fake("@/lib/variant-images", { fetchSourceJson: async (u) => { world.source.push(u); return { title: "Dress", images: [], options: [{ name: "Size", values: ["S", "M"] }] } }, gql: async () => ({ product: PRODUCT, metafieldsSet: { userErrors: [] } }), importedProducts: async () => [] })
fake("@/lib/auth-role", { getRole: async () => "owner" })
fake("@/lib/listing-workflow", { sameProductElsewhere: async () => world.elsewhere })
fakeDb({})
process.env.ANTHROPIC_API_KEY = "test"

const { askSonnet, waitFor, ClaudeBusy, AT_ONCE } = await import("../src/lib/claude-limit.ts")
const { addSizeChart } = await import("../src/lib/size-chart.ts")
const { POST } = await import("../src/app/api/size-charts/route.ts")

const refused = (after = "0.05", status = 429, body = {}) => Object.assign(new Error(`${status} refused`), { status, headers: after === null ? {} : { "retry-after": after }, error: { type: "error", error: { type: "rate_limit_error", ...body } } })
const CHART = { stop_reason: "end_turn", content: [{ type: "text", text: `{"found":true,"source":"description","columns":["Bust"],"rows":[["S","88"],["M","92"]]}` }] }
const client = new Anthropic()
const wait = (ms) => new Promise((r) => setTimeout(r, ms))
beforeEach(() => { world.elsewhere = []; world.source = [] })

test("never more than 3 at a time, and every call gets its turn", async () => {
  let now = 0, most = 0, n = 0
  world.claude = async () => { most = Math.max(most, ++now); await wait(5); now--; return { n: ++n } }
  const all = await Promise.all(Array.from({ length: 24 }, () => askSonnet(client, {})))
  assert.equal(AT_ONCE, 3)
  assert.equal(most, 3)
  assert.equal(new Set(all.map((x) => x.n)).size, 24)
})

test("refused = the same call again after the time Claude asks, and nothing new starts meanwhile", async () => {
  const at = []
  let first = true
  world.claude = async (p, o) => { at.push([p.id, Date.now(), o]); if (first) { first = false; throw refused("0.12") } return p.id }
  const t0 = Date.now()
  const a = askSonnet(client, { id: "a" })
  await wait(20)
  const b = askSonnet(client, { id: "b" })
  assert.deepEqual(await Promise.all([a, b]), ["a", "b"])
  assert.equal(at.length, 3)
  for (const x of at.slice(1)) assert.ok(x[1] - t0 >= 118, `started after ${x[1] - t0} ms`)
  assert.equal(at[0][2].maxRetries, 0) // the SDK's own quick tries stay out of it
  assert.ok(at[0][2].timeout <= 60_000)
})

test("too long = ClaudeBusy that says it was not read; the place is free again after an error", async () => {
  world.claude = async () => { throw refused("5") }
  for (let i = 0; i < 4; i++) await assert.rejects(askSonnet(client, {}, 100), (e) => e instanceof ClaudeBusy && /not read/.test(e.message) && /429/.test(e.message))
  world.claude = async () => "ok"
  assert.equal(await askSonnet(client, {}), "ok")
})

test("the time failed calls take counts too", async () => {
  let n = 0
  world.claude = async () => { n++; await wait(60); throw refused("0.01") }
  await assert.rejects(askSonnet(client, {}, 100), ClaudeBusy)
  assert.equal(n, 2)
})

test("what is worth another try, and how long", () => {
  assert.equal(waitFor(refused("7"), 0), 7000)
  assert.equal(waitFor(Object.assign(refused(null), { headers: new Headers({ "retry-after": "3" }) }), 0), 3000)
  assert.deepEqual([0, 1, 2, 9].map((n) => waitFor(refused(null), n)), [2000, 4000, 8000, 30000])
  assert.equal(waitFor(refused("600"), 0), 30000)
  assert.equal(waitFor(refused(null, 529), 0), 2000)
  assert.equal(waitFor(refused(null, 500), 0), 2000)
  assert.equal(waitFor(new Error("Connection error."), 0), 2000)
  assert.equal(waitFor(new Error("Request timed out."), 0), 2000)
  for (const s of [400, 401, 403, 404]) assert.equal(waitFor(refused(null, s), 0), null)
  assert.equal(waitFor(new TypeError("x is not a function"), 0), null)
  assert.equal(waitFor(refused(null, 429, { details: { error_code: "ramp_limit_exceeded" } }), 0), 2000)
})

test("the monthly spend limit stops at once and says so; a refused key stays its own error", async () => {
  let n = 0
  world.claude = async () => { n++; throw refused(null, 429, { message: "You have reached your API usage limits: …", details: { error_code: "enforced_spend_limit_reached" } }) }
  await assert.rejects(askSonnet(client, {}), (e) => e instanceof ClaudeBusy && /spend limit/.test(e.message))
  world.claude = async () => { n++; throw refused(null, 401) }
  await assert.rejects(askSonnet(client, {}), (e) => e.status === 401)
  assert.equal(n, 2)
})

test("27 Dec again: 3 x 8 pages with refusals in between: every page is read, none skipped", async () => {
  let now = 0, most = 0, n = 0
  world.claude = async () => { most = Math.max(most, ++now); await wait(3); now--; if (++n % 5 === 0) throw refused("0.02"); return CHART }
  const ask = (k) => POST(new Request("https://x.test/api/size-charts", { method: "POST", body: JSON.stringify({ store: "Walsh & Farley", read: Array.from({ length: 8 }, (_, i) => ({ id: "1", urls: [`https://shop${k}${i}.test/products/a`] })) }) })).then((r) => r.json())
  const out = (await Promise.all([1, 2, 3].map(ask))).flatMap((x) => x.results)
  assert.equal(out.length, 24)
  assert.deepEqual(out.filter((x) => !x.chart), [])
  assert.equal(most, 3)
})

test("a page Claude never read is not 'no chart', and no other store is tried then", async (t) => {
  t.mock.method(Date, "now", (() => { let at = Date.now() + 1e6; return () => (at += 60_000) })()) // out of patience on the first refusal
  world.elsewhere = [{ url: "https://other.test/products/a", photo: true }]
  world.claude = async () => { throw refused("0.01") }
  const note = await addSizeChart("Walsh & Farley", "gid://shopify/Product/1", "https://shop.test/products/a")
  assert.match(note, /^no size chart: Claude is too busy \(429\): not read, try again in a few minutes$/)
  assert.deepEqual(world.source, ["https://shop.test/products/a"])
})

test("no Sonnet call goes around it", () => {
  const src = new URL("../src/", import.meta.url)
  const files = readdirSync(src, { recursive: true }).filter((f) => /\.tsx?$/.test(f)).map((f) => [f, readFileSync(new URL(f, src), "utf8")])
  const sonnet = files.filter(([, code]) => /"claude-sonnet-5|model: SIZE_CHART_MODEL/.test(code))
  assert.deepEqual(sonnet.map(([f]) => f).sort(), ["lib/issue-size-chart.ts", "lib/listing-workflow.ts", "lib/size-chart.ts"])
  for (const [f, code] of sonnet) assert.match(code, /askSonnet\(/, f)
  assert.deepEqual(sonnet.filter(([f, code]) => /messages\.create\(/.test(code) && f !== "lib/listing-workflow.ts").map(([f]) => f), [])
  assert.equal(files.find(([f]) => f === "lib/listing-workflow.ts")[1].match(/messages\.create\(/g).length, 1) // the listing text itself (Opus)
})

// They could delete products and change every price at Maeve & Shelby outside the 20% limit (owner, 2 Jan 2027: "go fix all")
test("the four old Helen Downey tools are gone", () => {
  assert.deepEqual(readdirSync(new URL("../src/app/api/", import.meta.url)).filter((d) => d.startsWith("hd-")), [])
})
