// Exclude and Draft on Google Ads Scaling (owner, 25 Dec 2026: "exclude/ draft button also add the image of product").
// Google Ads here is a small copy that keeps the listing groups of each asset group and refuses what Google refuses.
// Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json, DOMAIN } from "./_fake-world.mjs"

const C = "7876383349", AG = `customers/${C}/assetGroups/77`, F = `customers/${C}/assetGroupListingGroupFilters/77`
const ID = (n) => `shopify_US_9${n}_1${n}`
const rules = await load("lib/google-exclude-rules.ts")
const node = (id, type, parent, itemId, group = "77") => ({ name: `customers/${C}/assetGroupListingGroupFilters/${group}~${id}`, type, parent: parent ? `customers/${C}/assetGroupListingGroupFilters/${group}~${parent}` : null, itemId, group: `customers/${C}/assetGroups/${group}`, campaign: `PMax ${group}`, source: "SHOPPING" })

// ---- Google's side: the rules on its own error list, checked on the tree as it is after the whole request ----
function fakeGoogle({ tree, shopping = [], refuse = null, silent = false, crash = false }) {
  const g = { tree: [...tree], asked: [], next: 900 }
  const row = (n) => ({ campaign: { name: n.campaign }, assetGroup: { resourceName: n.group }, assetGroupListingGroupFilter: { resourceName: n.name, type: n.type, listingSource: n.source, ...(n.parent ? { parentListingGroupFilter: n.parent, caseValue: { productItemId: n.itemId ? { value: n.itemId } : {} } } : {}) } })
  const err = (message) => json({ error: { message: "Request contains an invalid argument.", details: [{ errors: [{ message }] }] } }, 400)
  g.answer = (url, body) => {
    if (url.hostname.startsWith("oauth2")) return json({ access_token: "x", expires_in: 3000 })
    if (!url.pathname.includes(`/customers/${C}/`)) return json({ error: { message: "other account" } }, 403)
    if (url.pathname.endsWith("searchStream")) {
      g.asked.push("read")
      if (/listing_group_filter/.test(body.query)) return json([{ results: g.tree.map(row) }])
      if (/'SHOPPING'/.test(body.query)) return json([{ results: shopping.map((name) => ({ campaign: { name } })) }])
      return json([{ results: [] }])
    }
    assert.ok(url.pathname.endsWith(":mutate"))
    assert.equal(body.partialFailure, undefined, "all of it or nothing")
    g.asked.push(body.validateOnly ? "check" : "change")
    if (refuse) return err(refuse)
    let t = [...g.tree]
    const touched = new Set(), names = {}
    for (const o of body.mutateOperations) {
      const op = o.assetGroupListingGroupFilterOperation
      if (op.remove) {
        if (touched.has(op.remove)) return err("There cannot be more than one mutate operation per request that targets a single asset group listing group filter.")
        touched.add(op.remove)
        if (!t.some((n) => n.name === op.remove)) return err("Resource was not found.")
        t = t.filter((n) => n.name !== op.remove)
        continue
      }
      const c = op.create
      if (names[c.resourceName]) return err("Temporary IDs are used twice.")
      if (c.parentListingGroupFilter && /~-/.test(c.parentListingGroupFilter) && !names[c.parentListingGroupFilter]) return err("A temporary ID was used before it was made.")
      names[c.resourceName] = `${c.resourceName.split("~")[0]}~${g.next++}`
      if (c.parentListingGroupFilter && !c.caseValue?.productItemId) return err("Invalid Listing Group dimension value.")
      t.push({ name: names[c.resourceName], type: c.type, parent: c.parentListingGroupFilter ? names[c.parentListingGroupFilter] || c.parentListingGroupFilter : null, itemId: c.caseValue?.productItemId?.value || null, group: c.assetGroup, campaign: "PMax", source: c.listingSource })
    }
    for (const group of new Set(t.map((n) => n.group))) {
      const own = t.filter((n) => n.group === group), values = own.map((n) => `${n.parent}|${(n.itemId || "").toLowerCase()}`)
      if (own.filter((n) => !n.parent).length !== 1) return err("Each Listing Group tree must have a single root.")
      if (own.some((n) => n.parent && own.find((p) => p.name === n.parent)?.type !== "SUBDIVISION")) return err("Listing Group UNIT node cannot have children.")
      if (own.some((n) => n.type === "SUBDIVISION" && !own.some((k) => k.parent === n.name && !k.itemId))) return err("Listing Group SUBDIVISION node must have everything else child.")
      if (new Set(values).size !== values.length) return err("The sibling Listing Groups target exactly the same dimension value.")
    }
    if (!body.validateOnly) { if (!silent) g.tree = t; if (crash) return json({ error: { message: "Internal error" } }, 500) }
    return json({ mutateOperationResponses: [] })
  }
  return g
}
const world = (google, { tables = {}, shop } = {}) => {
  testEnv({ GOOGLE_ADS_CLIENT_ID: "x", GOOGLE_ADS_CLIENT_SECRET: "x", GOOGLE_ADS_REFRESH_TOKEN: "x" })
  globalThis.__cache?.clear()
  return fakeWorld({ tables, keys: { sync_status: ["key"] }, hosts: { "googleapis.com": google.answer, "myshopify.com": shop || (() => json({}, 402)) } })
}
const reads = (w) => w.tables.sync_status.find((r) => r.key === "google-ads-reads").result.count
const excluded = (g) => g.tree.filter((n) => n.type === "UNIT_EXCLUDED").map((n) => n.itemId).sort()

test("All products becomes a split by Item ID: the chosen ones excluded, everything else still included", async () => {
  const g = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")] })
  const w = world(g)
  const { excludeItems } = await load("lib/google-exclude.ts")
  const r = await excludeItems("Susan & Allen", [ID(1), ID(2)])
  assert.deepEqual(r.done, [ID(1), ID(2)])
  assert.deepEqual(r.left, [])
  assert.deepEqual(r.campaigns, ["PMax 77"])
  assert.deepEqual(excluded(g), [ID(1).toLowerCase(), ID(2).toLowerCase()])
  assert.deepEqual(g.tree.filter((n) => !n.itemId).map((n) => n.type).sort(), ["SUBDIVISION", "UNIT_INCLUDED"])
  assert.deepEqual(g.asked, ["read", "read", "check", "change", "read"]) // Google's own check first, read back last
  assert.equal(reads(w), 3 + 2 * 5) // every operation counts for Google's daily limit: 3 reads, and 5 operations checked and done
})

test("a split that is there already only gets the new one; an included Item ID becomes excluded", async () => {
  const g = fakeGoogle({ tree: [node(1, "SUBDIVISION"), node(2, "UNIT_INCLUDED", 1), node(3, "UNIT_EXCLUDED", 1, ID(1).toLowerCase()), node(4, "UNIT_INCLUDED", 1, ID(2).toLowerCase())] })
  world(g)
  const { excludeItems } = await load("lib/google-exclude.ts")
  const r = await excludeItems("Susan & Allen", [ID(1), ID(2), ID(3)])
  assert.deepEqual(r.done, [ID(1), ID(2), ID(3)])
  assert.deepEqual(excluded(g), [1, 2, 3].map((n) => ID(n).toLowerCase()))
  assert.ok(g.tree.some((n) => n.name === `${F}~1`) && g.tree.some((n) => n.name === `${F}~3`), "what was right stays as it is")
})

test("excluded already = nothing is sent to Google", async () => {
  const g = fakeGoogle({ tree: [node(1, "SUBDIVISION"), node(2, "UNIT_INCLUDED", 1), node(3, "UNIT_EXCLUDED", 1, ID(1))] })
  world(g)
  const { excludeItems } = await load("lib/google-exclude.ts")
  assert.deepEqual(await excludeItems("Susan & Allen", [ID(1)]), { done: [ID(1)], left: [], campaigns: [], note: undefined })
  assert.deepEqual(g.asked, ["read", "read"])
})

test("two campaigns: excluded in each; a winner campaign without the product stays as it is", () => {
  const main = [node(1, "UNIT_INCLUDED")], second = [node(5, "UNIT_INCLUDED", null, null, "88")]
  const winners = [node(6, "SUBDIVISION", null, null, "99"), node(7, "UNIT_EXCLUDED", 6, null, "99"), node(8, "UNIT_INCLUDED", 6, ID(4), "99")]
  const plan = rules.excludePlan([...main, ...second, ...winners], [ID(1)])
  assert.deepEqual(plan.campaigns, ["PMax 77", "PMax 88"])
  const made = plan.ops.flatMap((o) => o.assetGroupListingGroupFilterOperation.create || [])
  assert.equal(new Set(made.map((c) => c.resourceName)).size, 6)
  assert.ok(plan.ops.slice(0, 2).every((o) => o.assetGroupListingGroupFilterOperation.remove))
  assert.equal(rules.isExcluded(winners, ID(1)), true)
  assert.equal(rules.isExcluded(winners, ID(4)), false)
  assert.equal(rules.isExcluded([...main, ...winners], ID(1)), false) // still running in the main campaign
  assert.equal(rules.isExcluded([], ID(1)), false) // nothing read is never "excluded"
})

test("a campaign split by brand, no campaign, or web pages: nothing is sent and it says why", async () => {
  const brand = [node(1, "SUBDIVISION"), node(2, "UNIT_INCLUDED", 1), node(3, "UNIT_INCLUDED", 1)]
  assert.match(rules.excludePlan(brand, [ID(1)]).error, /"PMax 77" isn't split by Item ID/)
  assert.match(rules.excludePlan([], [ID(1)]).error, /no running Performance Max campaign/)
  assert.deepEqual(rules.nodesOf([{ campaign: { name: "x" }, assetGroup: { resourceName: AG }, assetGroupListingGroupFilter: { resourceName: "a", type: "UNIT_INCLUDED", listingSource: "WEBPAGE" } }]), [])
  const g = fakeGoogle({ tree: brand })
  world(g)
  const { excludeItems } = await load("lib/google-exclude.ts")
  await assert.rejects(excludeItems("Susan & Allen", [ID(1)]), /Nothing was changed/)
  assert.deepEqual(g.asked, ["read", "read"])
})

test("Google refuses the check: nothing is changed and Google's own reason is shown", async () => {
  const g = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")], refuse: "The caller does not have permission" })
  world(g)
  const { excludeItems } = await load("lib/google-exclude.ts")
  await assert.rejects(excludeItems("Susan & Allen", [ID(1)]), /nothing was excluded.*The caller does not have permission/)
  assert.deepEqual(g.asked, ["read", "read", "check"])
  assert.deepEqual(excluded(g), [])
})

test("what counts is what the campaign shows afterwards, not Google's answer", async () => {
  const { excludeItems } = await load("lib/google-exclude.ts")
  const quiet = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")], silent: true })
  world(quiet)
  const r = await excludeItems("Susan & Allen", [ID(1)])
  assert.deepEqual([r.done, r.left], [[], [ID(1)]]) // Google said yes, but it isn't there
  const crashed = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")], crash: true })
  world(crashed)
  assert.deepEqual((await excludeItems("Susan & Allen", [ID(1)])).done, [ID(1)]) // Google gave an error, but did it
  const neither = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")], crash: true, silent: true })
  world(neither)
  await assert.rejects(excludeItems("Susan & Allen", [ID(1)]), /Nothing was excluded\. .*Internal error/)
})

test("a standard Shopping campaign is named: the button can't exclude there", async () => {
  world(fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")], shopping: ["Shopping UK"] }))
  const { excludeItems } = await load("lib/google-exclude.ts")
  assert.match((await excludeItems("Susan & Allen", [ID(1)])).note, /"Shopping UK" is a standard Shopping campaign/)
})

test("no room left in Google's daily limit: refused before anything is sent", async () => {
  const g = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")] })
  const day = new Date().toLocaleDateString("en-CA", { timeZone: "America/Los_Angeles" })
  world(g, { tables: { sync_status: [{ key: "google-ads-reads", result: { day, count: 2296 } }] } })
  const { excludeItems } = await load("lib/google-exclude.ts")
  await assert.rejects(excludeItems("Susan & Allen", [ID(1)]), /nothing was excluded.*2298 of 2880 reads used today/)
  assert.deepEqual(g.asked, ["read", "read"])
})

// ---- the page's side ----
const { withMarks, excludeAction, NOTHING_TODAY } = await load("lib/scaling-marks.ts")
const row = (n) => ({ itemId: ID(n), productId: `9${n}`, title: `Coat ${n}`, colour: "Navy", items: [ID(n)], roas14: 1 }) // one colour, here with one size
const store = (over = {}) => ({ store: "Susan & Allen", exclude: [row(1), row(2), row(3), row(4)], optimise: [], recheck: [], winners: [row(5)], actions: [excludeAction(4)], ...over })
const live = (n) => ({ [`9${n}`]: { image: `p${n}.jpg`, status: "active", variants: 6 } })

test("excluded and offline products leave the list and the to-do; photos: the colour's own first", () => {
  const s = withMarks(store(), { products: { ...live(1), ...live(2), 93: { image: null, status: "draft", variants: 1 }, ...live(5) }, photos: { 11: "blue.jpg" }, excluded: [ID(2)] })
  assert.deepEqual(s.exclude.map((p) => [p.itemId, p.image, p.variants]), [[ID(1), "blue.jpg", 6]]) // 4 isn't in Shopify any more
  assert.deepEqual(s.excludeOff, { excluded: 1, offline: 2 })
  assert.equal(s.actions[0].title, "Exclude 1 colour")
  assert.equal(s.winners[0].image, "p5.jpg")
  assert.deepEqual(s.unmarked, [])
})

test("a colour is off only when every size of it is; single sizes saved before 31 Dec 2026 are never listed", () => {
  const two = { ...row(1), items: [ID(1), ID(2)] }, { items: _items, colour: _colour, ...size } = row(3)
  const m = (excluded) => ({ products: { ...live(1), ...live(3) }, photos: {}, excluded })
  assert.equal(withMarks(store({ exclude: [two] }), m([ID(1)])).exclude.length, 1)
  assert.equal(withMarks(store({ exclude: [two] }), m([ID(1), ID(2)])).exclude.length, 0)
  const old = withMarks(store({ exclude: [size], actions: [{ ...excludeAction(4), rule: "SOP 5: $25 + ROAS < 1.8 · CPC > $1.50 after $5 · 0 Shopify sales" }] }), m([]))
  assert.deepEqual([old.exclude, old.actions, old.excludeOff], [[], [NOTHING_TODAY], { excluded: 0, offline: 0 }])
})

test("nothing left to exclude: the to-do goes too", () => {
  const m = { products: {}, photos: {}, excluded: [] }
  assert.deepEqual(withMarks(store(), m).actions, [NOTHING_TODAY])
  const wait = { level: "wait", title: "Keep budget", detail: "", rule: "SOP 4" }, scale = { level: "do", title: "Scale budget", detail: "", rule: "SOP 4" }
  assert.deepEqual(withMarks(store({ actions: [excludeAction(4), wait] }), m).actions, [NOTHING_TODAY, wait])
  assert.deepEqual(withMarks(store({ actions: [excludeAction(4), scale] }), m).actions, [scale])
})

test("Shopify or Google not read: every product stays in the list, and it says which one", () => {
  const s = withMarks(store(), { products: null, photos: {}, excluded: null })
  assert.equal(s.exclude.length, 4)
  assert.equal(s.exclude[0].status, null)
  assert.equal(s.actions[0].title, "Exclude 4 colours")
  assert.deepEqual(s.unmarked, ["Shopify", "Google Ads"])
})

test("the page's answer has photos and leaves out what is off, also on the numbers kept from earlier", async () => {
  const seen = []
  const g = fakeGoogle({ tree: [node(1, "SUBDIVISION"), node(2, "UNIT_INCLUDED", 1), node(3, "UNIT_EXCLUDED", 1, ID(2).toLowerCase())] })
  world(g, {
    tables: { sync_status: [{ key: "google-scaling-last-good-v2", ran_at: new Date().toISOString(), ok: true, result: { stores: [store()] } }] },
    shop: (url, body) => {
      assert.ok(url.hostname.startsWith(DOMAIN["Susan & Allen"]))
      seen.push(...body.variables.ids)
      return json({ data: { nodes: body.variables.ids.map((id) => { const n = id.split("/").pop(); return id.includes("/Product/") ? { legacyResourceId: n, status: n === "93" ? "DRAFT" : "ACTIVE", variantsCount: { count: 3 }, featuredMedia: { preview: { image: { url: `https://cdn/${n}.jpg` } } } } : { legacyResourceId: n, image: null } }) } })
    },
  })
  const { GET } = await load("app/api/google-scaling/route.ts")
  const s = (await (await GET(new Request("https://dash.test/api/google-scaling"))).json()).stores[0]
  assert.deepEqual(s.exclude.map((p) => [p.itemId, p.image, p.status]), [[ID(1), "https://cdn/91.jpg", "active"], [ID(4), "https://cdn/94.jpg", "active"]])
  assert.deepEqual(s.excludeOff, { excluded: 1, offline: 1 })
  assert.equal(seen.length, 10) // 5 products and 5 sizes, each once
})

// ---- Re-check exclusions: only what really is excluded (owner, 2 Jan 2027: "go fix all"). 267 sizes without spend for 3 days
// were a to-do every day, to be looked up by hand ----
const RE = /^Re-check/
const again = (n) => ({ itemId: ID(n), productId: `9${n}`, title: `Coat ${n}`, roas30: 4, conv30: 1 })
const pmax = { name: "PMax", type: "PERFORMANCE_MAX", status: "ENABLED" }, standard = { name: "Shopping UK", type: "SHOPPING", status: "ENABLED" }
const keep = { level: "wait", title: "Keep budget", detail: "", rule: "SOP 4" }
const look = (over, seen) => withMarks(store({ exclude: [], winners: [], campaigns: [pmax], recheck: [again(1), again(2), again(3)], actions: [keep, NOTHING_TODAY], ...over }), { products: { ...live(1), ...live(2) }, photos: {}, excluded: [], unsure: [], campaigns: ["PMax"], ...seen })

test("re-check: only the excluded items are listed and counted; none excluded = no line", () => {
  const two = look({}, { excluded: [ID(1), ID(2)] })
  assert.deepEqual([two.recheck.map((p) => p.itemId), two.recheck[0].image, two.actions.map((a) => [a.level, a.title])], [[ID(1), ID(2)], "p1.jpg", [["do", "Re-check 2 excluded items"], ["wait", "Keep budget"]]])
  assert.equal(look({}, { excluded: [ID(3)] }).actions[0].title, "Re-check 1 excluded item")
  const none = look({}, {})
  assert.deepEqual([none.recheck, none.recheckNote, none.actions], [[], "", [keep, NOTHING_TODAY]])
  const nothing = look({ recheck: [] }, { excluded: null, campaigns: undefined })
  assert.deepEqual([nothing.recheckNote, nothing.actions], ["", [keep, NOTHING_TODAY]])
})

test("re-check: Google not read, no Performance Max or a campaign split by brand is 'not known', never fine and never advice", () => {
  for (const [over, seen, why] of [
    [{}, { excluded: null, campaigns: undefined }, /^Google Ads didn't answer just now, so it isn't known which of 3 items/],
    [{ campaigns: [standard] }, { campaigns: [] }, /^No running Performance Max campaign.* "Shopping UK" is a standard Shopping campaign: not looked at/],
    [{}, { unsure: [ID(1)] }, /^For 1 item it can't be seen here/],
  ]) {
    const s = look(over, seen)
    assert.deepEqual([s.recheck, s.actions.map((a) => [a.level, a.title])], [[], [["wait", "Keep budget"], ["wait", "Re-check exclusions: not known"]]]) // and not "Nothing to change today"
    assert.match(s.recheckNote, why)
    assert.equal(s.actions[1].detail, s.recheckNote)
  }
})

test("re-check: a standard Shopping campaign next to Performance Max is named, not called fine", () => {
  const s = look({ campaigns: [pmax, standard, { ...standard, name: "Old", status: "PAUSED" }] }, {})
  assert.equal(s.recheckNote, '"Shopping UK" is a standard Shopping campaign: not looked at, so check there by hand.')
  assert.ok(!s.actions.some((a) => RE.test(a.title)))
  assert.match(look({ campaigns: [pmax, standard] }, { excluded: [ID(1)] }).actions[0].detail, /let it run again\. "Shopping UK" is a standard/)
})

test("re-check: numbers saved before 2 Jan 2027 lose their old line", () => {
  const old = { level: "do", title: "Re-check 112 item(s) that may be excluded", detail: "", rule: "SOP 6: re-check exclusions daily" }
  assert.deepEqual(look({ actions: [old, keep] }, {}).actions, [NOTHING_TODAY, keep])
  assert.deepEqual(look({ actions: [old, keep] }, { excluded: [ID(1)] }).actions.map((a) => a.title), ["Re-check 1 excluded item", "Keep budget"])
})

test("what the product groups say: in every asset group, and what only Google can tell", () => {
  const main = [node(1, "SUBDIVISION"), node(2, "UNIT_INCLUDED", 1), node(3, "UNIT_EXCLUDED", 1, ID(1).toLowerCase()), node(4, "UNIT_EXCLUDED", 1, ID(2))]
  const second = [node(5, "SUBDIVISION", null, null, "88"), node(6, "UNIT_INCLUDED", 5, null, "88"), node(7, "UNIT_EXCLUDED", 5, ID(1), "88")]
  assert.deepEqual(rules.exclusionsIn([...main, ...second], [ID(1), ID(2), ID(3)]), { excluded: [ID(1)], unsure: [], campaigns: ["PMax 77", "PMax 88"] })
  const brand = [node(8, "SUBDIVISION", null, null, "99"), node(9, "UNIT_INCLUDED", 8, null, "99"), node(10, "UNIT_INCLUDED", 8, null, "99")]
  assert.deepEqual(rules.exclusionsIn([...main, ...brand], [ID(1), ID(3)]), { excluded: [], unsure: [ID(1)], campaigns: ["PMax 77", "PMax 99"] })
  assert.deepEqual(rules.exclusionsIn([], [ID(1)]), { excluded: [], unsure: [], campaigns: [] })
})

test("the page asks Google's product groups once for three hours; photos only for what is excluded; Product Actions doesn't wait for it", async () => {
  const g = fakeGoogle({ tree: [node(1, "SUBDIVISION"), node(2, "UNIT_INCLUDED", 1), node(3, "UNIT_EXCLUDED", 1, ID(2).toLowerCase())] })
  const s0 = store({ exclude: [], winners: [], campaigns: [pmax], main: { name: "PMax", dayN: 20 }, recheck: [again(1), again(2), again(3)], actions: [NOTHING_TODAY] }), seen = []
  world(g, { tables: { sync_status: [{ key: "google-scaling-last-good-v2", ran_at: new Date().toISOString(), ok: true, result: { today: "2027-01-02", stores: [s0] } }] }, shop: (url, body) => { seen.push(...body.variables.ids); return json({ data: { nodes: body.variables.ids.map((id) => (id.includes("/Product/") ? { legacyResourceId: id.split("/").pop(), status: "ACTIVE", variantsCount: { count: 3 } } : { legacyResourceId: id.split("/").pop() })) } }) } })
  const { GET } = await load("app/api/google-scaling/route.ts")
  const open = async (q = "") => (await GET(new Request(`https://dash.test/api/google-scaling${q}`))).json()
  assert.deepEqual(await open("?list=exclude"), { items: [], errors: [] })
  assert.deepEqual(g.asked, [])
  for (let i = 0; i < 2; i++) {
    const s = (await open()).stores[0]
    assert.deepEqual([s.recheck.map((p) => [p.itemId, p.status]), s.actions.map((a) => a.title)], [[[ID(2), "active"]], ["Re-check 1 excluded item"]])
  }
  assert.deepEqual([g.asked, seen.length], [["read"], 2])
})

test("the button's request: owner only, a Google store, real Item IDs, at most 200", async () => {
  const g = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")] })
  world(g)
  process.env.ROLE_SECRET = "test-secret"
  const { POST } = await load("app/api/google-scaling/exclude/route.ts")
  const { createSession } = await load("lib/session.ts")
  const as = async (role, body) => {
    globalThis.__cookies = role ? { pnl_session: await createSession(role) } : {}
    const r = await POST(new Request("https://dash.test/api/google-scaling/exclude", { method: "POST", body: JSON.stringify(body) }))
    return [r.status, await r.json()]
  }
  const good = { store: "Susan & Allen", items: [ID(1)] }
  assert.equal((await as(null, good))[0], 403)
  assert.equal((await as("cs", good))[0], 403)
  assert.equal((await as("coach", good))[0], 403)
  assert.equal((await as("owner", { ...good, store: "LUMEGLASSES" }))[0], 400)
  assert.equal((await as("owner", { ...good, items: [] }))[0], 400)
  assert.equal((await as("owner", { ...good, items: ["All products"] }))[0], 400)
  assert.equal((await as("owner", { ...good, items: Array(201).fill(ID(1)) }))[0], 400)
  assert.deepEqual(g.asked, [])
  const [status, body] = await as("owner", good)
  assert.equal(status, 200)
  assert.deepEqual(body.done, [ID(1)])
  globalThis.__cookies = {}
})

// ---- Product Actions: the same list, applied by the Approve and apply job (owner, 31 Dec 2026) ----
const shopify = (names = {}) => (_url, body) => json({ data: { nodes: body.variables.ids.map((id) => { const n = id.split("/").pop(); return id.includes("/Product/") ? { legacyResourceId: n, status: "ACTIVE", variantsCount: { count: 3 } } : { legacyResourceId: n, title: names[n] || "Default Title" } }) } })
const waste = (n, over = {}) => ({ ...row(n), spend30: 40 + n, clicks30: n, conv30: 0, value30: 0, reason: "", ...over })
const listOf = async () => (await (await load("app/api/google-scaling/route.ts")).GET(new Request("https://dash.test/api/google-scaling?list=exclude"))).json()
const saved = (s, hours = 1) => [{ key: "google-scaling-last-good-v2", ran_at: new Date(Date.now() - hours * 3600e3).toISOString(), ok: true, result: { today: "2026-12-31", thresholds: { excludeSpend: 23.59, cpcMax: 1.42 }, stores: [{ today: "2026-12-31", ...s }] } }]
const running = { name: "PMax", dayN: 20 }

test("the list for Product Actions: the colours per product, without what is excluded already", async () => {
  const g = fakeGoogle({ tree: [node(1, "SUBDIVISION"), node(2, "UNIT_INCLUDED", 1), node(3, "UNIT_EXCLUDED", 1, ID(2).toLowerCase())] })
  const second = waste(1, { itemId: "shopify_US_91_12", items: ["shopify_US_91_12", "shopify_US_91_13"], colour: "Khaki", spend30: 61 })
  world(g, { tables: { sync_status: saved(store({ main: running, exclude: [waste(1), waste(2), second] })) }, shop: shopify() })
  const r = await listOf()
  assert.deepEqual(r.errors, [])
  assert.deepEqual(r.items.map((x) => [x.store, x.product_id, x.title, x.colours]), [["Susan & Allen", "91", "Coat 1", [{ name: "Navy", ids: [ID(1)], spend: 41, clicks: 1 }, { name: "Khaki", ids: ["shopify_US_91_12", "shopify_US_91_13"], spend: 61, clicks: 1 }]]])
})

test("no list on old or missing numbers; older than 3 hours is fine and never makes the page wait for a new build", async () => {
  const g = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")] })
  const tables = (h) => ({ tables: { sync_status: saved(store({ main: running, exclude: [waste(1)] }), h) }, shop: shopify() })
  world(g, tables(20))
  assert.equal((await listOf()).items.length, 1)
  world(g, tables(25))
  assert.deepEqual([(await listOf()).items.length, /waiting for new ones/.test((await listOf()).errors[0])], [0, true])
  world(g, { shop: shopify() })
  assert.match((await listOf()).errors[0], /no numbers yet/)
})

test("the job sends a store's exclusions to Google once and gives every product its own answer", async () => {
  const g = fakeGoogle({ tree: [node(1, "UNIT_INCLUDED")] })
  const it = (n, over = {}) => ({ id: `exclude|${n}`, kind: "exclude", store: "Susan & Allen", product: `Coat ${n}`, product_ids: [`9${n}`], item_ids: [ID(n)], ...over })
  const items = [it(1), it(2), it(3, { item_ids: [ID(4)] })] // the last one's Item ID is of another product
  const w = world(g, { tables: { sync_status: [{ key: "apply-run:Susan & Allen", result: { store: "Susan & Allen", total: 3, ok: 0, failed: 0, busy: [], queued: items.map((x) => x.id), results: {}, finished: false, updated_at: new Date().toISOString(), items, server: true } }] } })
  process.env.CRON_SECRET = "cron"
  const { PUT } = await load("app/api/product-actions/job/route.ts")
  const req = new Request("https://dash.test/api/product-actions/job?store=Susan%20%26%20Allen", { method: "PUT", headers: { authorization: "Bearer cron" } })
  Object.defineProperty(req, "nextUrl", { value: new URL(req.url) })
  assert.equal((await PUT(req)).status, 200)
  const job = w.tables.sync_status.find((r) => r.key === "apply-run:Susan & Allen").result
  assert.deepEqual([job.ok, job.failed, job.finished], [2, 1, true])
  assert.equal(job.results["exclude|1"].msg, "Excluded in Google Ads (1 size)")
  assert.match(job.results["exclude|3"].msg, /no Item ID/)
  assert.deepEqual(excluded(g), [ID(1).toLowerCase(), ID(2).toLowerCase()])
  assert.deepEqual(g.asked, ["read", "read", "check", "change", "read"])
  // On the page under "Applied today", also after a refresh; the one that failed isn't
  process.env.ROLE_SECRET = "test-secret"
  const { createSession } = await load("lib/session.ts")
  globalThis.__cookies = { pnl_session: await createSession("owner") }
  const shown = await (await (await load("app/api/product-actions/run/route.ts")).GET()).json()
  assert.deepEqual(shown.drafts["Susan & Allen"].map((r) => [r.product_id, r.kind, r.new_value]), [["91", "exclude", null], ["92", "exclude", null]])
  globalThis.__cookies = {}
})
