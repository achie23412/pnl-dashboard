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
const row = (n) => ({ itemId: ID(n), productId: `9${n}`, title: `Coat ${n}`, roas14: 1 })
const store = (over = {}) => ({ store: "Susan & Allen", exclude: [row(1), row(2), row(3), row(4)], optimise: [], recheck: [], winners: [row(5)], actions: [excludeAction(4)], ...over })
const live = (n) => ({ [`9${n}`]: { image: `p${n}.jpg`, status: "active", variants: 6 } })

test("excluded and offline products leave the list and the to-do; photos: the colour's own first", () => {
  const s = withMarks(store(), { products: { ...live(1), ...live(2), 93: { image: null, status: "draft", variants: 1 }, ...live(5) }, photos: { 11: "blue.jpg" }, excluded: [ID(2)] })
  assert.deepEqual(s.exclude.map((p) => [p.itemId, p.image, p.variants]), [[ID(1), "blue.jpg", 6]]) // 4 isn't in Shopify any more
  assert.deepEqual(s.excludeOff, { excluded: 1, offline: 2 })
  assert.equal(s.actions[0].title, "Exclude 1 product item(s)")
  assert.equal(s.winners[0].image, "p5.jpg")
  assert.deepEqual(s.unmarked, [])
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
  assert.equal(s.actions[0].title, "Exclude 4 product item(s)")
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
