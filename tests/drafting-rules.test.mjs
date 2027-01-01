// The Drafting panel gives one answer per product, and never one that goes against the To do list (audit, 22 Dec 2026)
import { test } from "node:test"
import assert from "node:assert/strict"
import { evaluateRules, noSalesIn30Days, twoReds } from "../src/lib/drafting-rules.ts"

const m = (x) => ({ spend_7d: 0, spend_14d: 0, spend_30d: 0, clicks_7d: 0, clicks_14d: 0, clicks_30d: 0, cpc_30d: 0.4, sales_7d: 0, sales_14d: 0, sales_30d: 0, revenue_7d: 0, revenue_14d: 0, revenue_30d: 0, roas_7d: 0, roas_14d: 0, roas_30d: 0, ...x })
const rules = (x) => evaluateRules("Walsh & Farley", "1", "Coat", m(x)).map((c) => [c.rule_number, c.action])

test("80 spend and 0 sales: no 'don't draft' here, it's named for the To do list", () => {
  assert.deepEqual(rules({ spend_30d: 80 }), []) // before: [8, raise_price, "don't draft (Kevin)"]
  assert.equal(noSalesIn30Days(m({ spend_30d: 80 })), true)
  assert.equal(noSalesIn30Days(m({ spend_30d: 12, cpc_30d: 1.2 })), true)
  assert.equal(noSalesIn30Days(m({ spend_30d: 12 })), false) // too little spend to say anything
  assert.equal(noSalesIn30Days(m({ spend_30d: 80, sales_30d: 1 })), false)
})

test("a draft is the only answer: rule 4 and rule 5 stop there", () => {
  assert.deepEqual(rules({ spend_30d: 60, sales_30d: 1, roas_30d: 0.8, sales_14d: 1 }), [[4, "draft"]]) // before: also [8, raise_price]
  assert.deepEqual(rules({ spend_30d: 40, sales_30d: 1, roas_30d: 0.8, cpc_30d: 1.2 }), [[5, "draft"]])
  assert.deepEqual(rules({ spend_30d: 60, sales_30d: 1, roas_30d: 0.8, cpc_30d: 1.2 }), [[4, "draft"]])
})

test("the other rules are what they were", () => {
  assert.deepEqual(rules({ spend_30d: 60, sales_30d: 2, sales_14d: 1, roas_30d: 1.5 }), [[8, "raise_price"]])
  assert.deepEqual(rules({ spend_30d: 60, sales_30d: 3, sales_14d: 1, roas_30d: 2.1, roas_14d: 2, roas_7d: 1.5 }), [[9, "raise_price"]])
  assert.deepEqual(rules({ spend_30d: 60, sales_30d: 3, roas_30d: 2.1 }), [[10, "keep"]])
  assert.deepEqual(rules({ spend_30d: 60, sales_30d: 5, sales_14d: 2, roas_30d: 3 }), [])
})

test("7 and 14 days red on a product that sells: no 'don't draft' here, To do decides (Kevin, 22 Dec 2026)", () => {
  const red = { spend_30d: 60, sales_30d: 2, sales_14d: 1, sales_7d: 0, roas_30d: 1.5, spend_7d: 30, roas_7d: 0, spend_14d: 35, roas_14d: 0.9 }
  assert.deepEqual([rules(red), twoReds(m(red))], [[], true])
  // One of the two isn't red, or had under €30 ad spend (owner, 1 Jan 2027: not enough data yet): the rule that was there
  for (const x of [{ roas_7d: 1 }, { roas_14d: 1.2 }, { spend_7d: 0 }, { spend_14d: 0 }, { spend_7d: 29.99 }, { spend_14d: 29.99 }]) assert.deepEqual([rules({ ...red, ...x }), twoReds(m({ ...red, ...x }))], [[[8, "raise_price"]], false])
  assert.equal(twoReds(m({ ...red, spend_30d: 29 })), false) // too little ad spend to say anything
  assert.equal(twoReds(m({ ...red, sales_30d: 0 })), false) // that one is in the "0 sales" line
  assert.deepEqual(rules({ ...red, roas_30d: 0.9 }), [[4, "draft"]]) // a hard rule still comes first
})
