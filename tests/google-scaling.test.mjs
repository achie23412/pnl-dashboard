// Google Ads Scaling with one ad account that Google refuses: that store says so, the others keep their own rows, and it
// is never "not live yet, launch a campaign" (audit, 22 Dec 2026). Fake data only. Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { load, fakeWorld, testEnv, json } from "./_fake-world.mjs"

const day = (n) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10)
const HD = "5145197445"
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
