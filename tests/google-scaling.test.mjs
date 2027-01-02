// Google Ads Scaling with one ad account that Google refuses: that store says so, the others keep their own rows, and it
// is never "not live yet, launch a campaign" (audit, 22 Dec 2026). Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const HD = "8455878333"
const google = (refused) => (url, body) => {
  if (url.hostname.startsWith("oauth2")) return json({ access_token: "x", expires_in: 3000 })
  const id = url.pathname.match(/customers\/(\d+)/)[1]
  if (refused[id] >= 400) return json({ error: { message: `refused ${id}` } }, refused[id])
  const row = {
    customer: { timeZone: "Europe/Amsterdam", currencyCode: refused[id] || "EUR" }, segments: { date: day(2), hour: 12, productItemId: "shopify_GB_1_2", productTitle: "Coat" },
    campaign: { name: "PMax", advertisingChannelType: "PERFORMANCE_MAX", status: "ENABLED", campaignBudget: "b1" }, campaignBudget: { amountMicros: "50000000" },
    metrics: { costMicros: "10000000", clicks: "20", impressions: "100", conversions: 1, conversionsValue: 40 },
  }
  return json([{ results: /change_event/.test(JSON.stringify(body)) ? [] : [row] }])
}
const build = async (refused, windsorRows = []) => {
  testEnv({ GOOGLE_ADS_CLIENT_ID: "x", GOOGLE_ADS_CLIENT_SECRET: "x", GOOGLE_ADS_REFRESH_TOKEN: "x", GOOGLE_ADS_DEVELOPER_TOKEN: "x" })
  globalThis.__cache?.clear()
  fakeWorld({
    keys: { sync_status: ["key"], google_budget_history: ["store", "campaign", "budget_date"] },
    hosts: {
      "myshopify.com": () => json({ errors: "Unavailable Shop" }, 402), // no sales here: a 500 would be tried again for 30 s
      "googleapis.com": google(refused), "windsor.ai": () => json({ data: windsorRows }),
      "frankfurter.dev": (url) => json(url.pathname.endsWith("latest") ? { rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } } : { rates: { [day(3)]: { USD: 1.1, GBP: 0.85, AUD: 1.7 } } }),
    },
  })
  const { buildScaling } = await load("lib/google-scaling.ts")
  const data = await buildScaling()
  return { data, of: (s) => data.stores.find((x) => x.store === s) }
}

test("a refused account: that store is not read, the other stores keep their campaigns", async () => {
  const { data, of } = await build({ [HD]: 403 })
  const hd = of("Helen Downey")
  assert.equal(hd.stage, "Google Ads not read")
  assert.match(hd.actions.find((a) => a.title === "Google Ads not read").detail, /Google Ads Helen Downey: .*403/)
  assert.ok(!hd.actions.some((a) => /launch/i.test(a.title)), "no advice to launch a campaign that may be live")
  assert.deepEqual(data.googleUnread, ["Helen Downey"])
  for (const s of ["Carter & Collins", "Walsh & Farley", "Susan & Allen"]) {
    assert.equal(of(s).campaigns[0]?.name, "PMax", s)
    assert.ok(!of(s).actions.some((a) => a.title === "Google Ads not read"), s)
  }
})

test("a refused account that Windsor has is filled from Windsor, only that one", async () => {
  const w = (name) => ({ date: day(2), account_name: name, campaign: `${name} from Windsor`, campaign_type: "PERFORMANCE_MAX", campaign_status: "ENABLED", budget_amount: 40, spend: 7, clicks: 3, product_item_id: "shopify_AU_5_6", product_title: "Dress" })
  const { data, of } = await build({ [HD]: 500 }, [w("Helen Downey"), w("Carter & Collins")])
  assert.deepEqual(of("Helen Downey").campaigns.map((c) => c.name), ["Helen Downey from Windsor"])
  assert.deepEqual(of("Carter & Collins").campaigns.map((c) => c.name), ["PMax"])
  assert.equal(data.googleUnread, undefined)
})

test("an account that isn't in euros is never filled from Windsor", async () => {
  const { of } = await build({ [HD]: "AUD" }, [{ date: day(2), account_name: "Helen Downey", campaign: "Dollars", campaign_type: "PERFORMANCE_MAX", campaign_status: "ENABLED", spend: 7, clicks: 3 }])
  assert.deepEqual(of("Helen Downey").campaigns, [])
  assert.match(of("Helen Downey").actions[0].detail, /runs in AUD/)
})

// Leftover (audit, 22 Dec 2026): a copy with a store that wasn't read stayed for 2 h 45 min
test("a saved copy without a store's Google account is built again after an hour, a full one is not", async () => {
  const { GET } = await load("app/api/google-scaling/route.ts")
  const ask = async (extra, minutes) => {
    const ran_at = new Date(Date.now() - minutes * 60_000).toISOString()
    const asked = []
    fakeWorld({
      tables: { sync_status: [{ key: "google-scaling-last-good-v2", ran_at, ok: true, result: { stores: [{ store: "Helen Downey" }], ...extra } }] }, keys: { sync_status: ["key"], google_budget_history: ["store", "campaign", "budget_date"] },
      hosts: { "googleapis.com": (...a) => { asked.push(1); return google({})(...a) }, "myshopify.com": () => json({}, 402), "windsor.ai": () => json({ data: [] }), "frankfurter.dev": () => json({ rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } }) },
    })
    const body = await (await GET(new Request("https://dash.test/api/google-scaling?fresh=1"))).json()
    return { built: body.saved_at !== ran_at, asked: asked.length > 0 }
  }
  assert.deepEqual(await ask({}, 60), { built: false, asked: false })
  assert.deepEqual(await ask({ googleUnread: ["Helen Downey"] }, 60), { built: true, asked: true })
  assert.deepEqual(await ask({ googleUnread: ["Helen Downey"] }, 30), { built: false, asked: false }) // at most once an hour: Google's daily limit
})

// Coach Kevin, 31 Dec 2026: no sizes, only a whole colour with €40+ and no sale. From Google's rows and Shopify's orders to
// the Exclude list. Product 1: Khaki = 11, 12, 13 · Green = 14 (on Shopify's second page).
const spent = (variant, euros, conversions = 0) => ({
  customer: { timeZone: "Europe/Dublin", currencyCode: "EUR" }, segments: { date: day(2), hour: 12, productItemId: `shopify_ie_1_${variant}`, productTitle: "Trousers / S" },
  campaign: { name: "PMax", advertisingChannelType: "PERFORMANCE_MAX", status: "ENABLED", campaignBudget: "b1" }, campaignBudget: { amountMicros: "50000000" },
  metrics: { costMicros: String(euros * 1e6), clicks: "30", impressions: "100", conversions, conversionsValue: conversions * 40 },
})
const wf = async (rows, orders, { failColours = false, tables = {}, hosts = {}, env = {}, fail } = {}) => {
  testEnv({ ...env, GOOGLE_ADS_CLIENT_ID: "x", GOOGLE_ADS_CLIENT_SECRET: "x", GOOGLE_ADS_REFRESH_TOKEN: "x", GOOGLE_ADS_DEVELOPER_TOKEN: "x" })
  globalThis.__cache?.clear()
  const asked = []
  const variant = (id, colour) => ({ legacyResourceId: String(id), title: `S / ${colour}`, selectedOptions: [{ name: "Size", value: "S" }, { name: "Colour", value: colour }] })
  fakeWorld({
    tables, fail, keys: { sync_status: ["key"], google_budget_history: ["store", "campaign", "budget_date"] },
    hosts: {
      ...hosts,
      "myshopify.com": (url, body) => {
        const mine = url.hostname.startsWith("qqs4yc-x4")
        if (url.pathname.endsWith("orders.json")) return json({ orders: mine ? orders : [] })
        if (!/variants\(first: 250/.test(body?.query || "")) return json({})
        asked.push(body.variables.id)
        if (failColours) return json({ errors: "down" }, 500)
        const second = body.variables.after === "p2"
        return json({ data: { product: { title: "Trousers", variants: { nodes: second ? [variant(14, "Green")] : [variant(11, "Khaki"), variant(12, "Khaki"), variant(13, "Khaki")], pageInfo: { hasNextPage: !second, endCursor: second ? null : "p2" } } } } })
      },
      "googleapis.com": (url, body) => {
        if (url.hostname.startsWith("oauth2")) return json({ access_token: "x", expires_in: 3000 })
        return json([{ results: url.pathname.includes("8598830443") && !/change_event/.test(JSON.stringify(body)) ? rows : [] }])
      },
      "windsor.ai": () => json({ data: [] }),
      "frankfurter.dev": (url) => json(url.pathname.endsWith("latest") ? { rates: { USD: 1.1, GBP: 0.85, AUD: 1.7 } } : { rates: { [day(3)]: { USD: 1.1, GBP: 0.85, AUD: 1.7 } } }),
    },
  })
  const { buildScaling } = await load("lib/google-scaling.ts")
  const data = await buildScaling()
  return { data, asked, s: data.stores.find((x) => x.store === "Walsh & Farley") }
}
const sale = (id, variant, back = 1) => ({ id, created_at: `${day(back)}T10:00:00Z`, cancelled_at: null, line_items: [{ id, product_id: 1, variant_id: variant, variant_title: "S", title: "Trousers", quantity: 1, price: "39.95" }], refunds: [] })

test("a colour that took €40 without a sale is on the Exclude list with all its Item IDs; no single size is", async () => {
  const { s, data, asked } = await wf([spent(11, 30), spent(12, 14.73), spent(14, 90, 2)], [sale(1, 14)])
  assert.deepEqual(s.exclude.map((p) => [p.title, p.colour, p.items, p.spend30, p.clicks30]), [["Trousers", "Khaki", ["shopify_IE_1_11", "shopify_IE_1_12", "shopify_IE_1_13"], 44.73, 60]])
  assert.equal(s.actions.filter((a) => a.title === "Exclude 1 colour").length, 1)
  assert.equal(asked.length, 2) // both pages of the one product that can have such a colour
  assert.equal(data.salesUnread, undefined)
})

test("a dear click, or €30 on one size, is no reason any more; then Shopify isn't asked for colours either", async () => {
  const { s, asked } = await wf([spent(11, 30), spent(14, 90, 2)], [sale(1, 14)])
  assert.deepEqual([s.exclude, asked], [[], []])
  assert.ok(!s.actions.some((a) => /Exclude/.test(a.title)))
})

test("a sale this morning of a size without ads spares the colour", async () => {
  const { s } = await wf([spent(11, 30), spent(12, 14.73), spent(14, 90, 2)], [sale(1, 13, 0)])
  assert.deepEqual(s.exclude, [])
})

test("Shopify's colours not read: nothing is advised, the page says so and tries again within the hour", async () => {
  const { s, data } = await wf([spent(11, 30), spent(12, 14.73), spent(14, 90, 2)], [sale(1, 14)], { failColours: true })
  assert.deepEqual(s.exclude, [])
  assert.ok(s.actions.some((a) => a.level === "warn" && a.title === "Shopify sales not read"))
  assert.deepEqual(data.salesUnread, ["Walsh & Farley"])
})

// 2 Jan 2027: every item without spend for 3 days is kept (none cut off at 50), and the to-do line is made after looking up what
// is excluded (scaling-marks.ts)
test("re-check items are all kept and are no to-do by themselves", async () => {
  const { s } = await wf(Array.from({ length: 60 }, (_, i) => { const r = spent(100 + i, 10, 1); return { ...r, segments: { ...r.segments, date: day(6) } } }), [sale(1, 14)])
  assert.equal(s.recheck.length, 60)
  assert.ok(!s.actions.some((a) => /Re-check/.test(a.title)))
})

// 2 Jan 2027: a store under its own break-even says "Losing money" (scaling-loss.ts), here with the real reads around it. €1 =
// $1.10: $55 COGS a day = €50 on €150 sales and €100 spend
test("the stage: Losing money with both numbers; fees not read = the stage as it was, and the page says break-even isn't known", async () => {
  const days = Array.from({ length: 16 }, (_, i) => day(i)), mine = (o) => days.map((date) => ({ store: "Walsh & Farley", date, ...o }))
  const tables = () => ({ daily_spend: mine({ channel: "Google", spend: 100 }), daily_revenue: mine({ revenue: 150, orders: 3 }), daily_cogs: mine({ cogs: 55 }) })
  const ads = days.map((date) => { const r = spent(14, 100, 1); return { ...r, segments: { ...r.segments, date } } })
  const env = { SHIPGOODS_TOKEN: "x" }, sg = { "shipgoods.eu": () => json({ data: [], meta: { last_page: 1 } }), "docs.google.com": () => new Response("a,b\n") }
  const { s } = await wf(ads, [sale(1, 14)], { tables: tables(), hosts: sg, env })
  assert.deepEqual([s.stage, s.stageStep, s.losing, s.breakEvenUnread], ["Losing money: ROAS 1.50, needs 1.65", 4, true, undefined])
  const un = (await wf(ads, [sale(1, 14)], { tables: tables(), hosts: sg, env, fail: (t) => (t === "store_settings" ? "down" : null) })).s
  assert.deepEqual([un.stage, un.stageStep, un.losing, un.breakEvenUnread], ["Ready to scale on consistency", 4, undefined, true])
  assert.deepEqual(un.actions.map((a) => a.title), s.actions.map((a) => a.title)) // no other advice
})
