// To-do list: one row per problem, the same count everywhere (owner, 19 Dec 2026). Run: npm test
import test from "node:test"
import assert from "node:assert/strict"
import { groupMustDos, calendarMustDos, sortMustDos, todoPageCounts, todoFixHref } from "../src/lib/todo-group.ts"

const item = (key, title, x = {}) => ({ key, title, why: "", source: "Rule: x", fix: "", href: "/product-actions", priority: "normal", done: false, ...x })
const action = () => ({ fix: "", href: "/season-board", hrefLabel: "Season Board" })

test("the same problem in several stores is one row with the total and each store once", () => {
  const g = groupMustDos([
    item("issue:cogs:a", "4 products with COGS above 32%", { store: "Susan & Allen" }),
    item("issue:cogs:b", "1 product with COGS above 32%", { store: "Walsh & Farley" }),
    item("issue:cogs:c", "2 products with COGS above 32%", { store: "Susan & Allen", done: true }),
  ])
  assert.equal(g.length, 2)
  assert.equal(g[0].title, "5 products with COGS above 32%")
  assert.equal(g[0].where, "S&A · W&F")
  assert.equal(g[1].done, true)
})

test("season keyword tasks of one month are one row and never say 'in -18 days'", () => {
  const ev = [["US", 113, "Susan & Allen"], ["UK", 325, "Carter & Collins"]].map(([c, n, store]) => ({ date: "2026-12-01", label: `List ${n} season keywords (${c})`, type: "prep", store }))
  const list = calendarMustDos(ev, "2026-12-19", new Set(), action)
  assert.deepEqual(list.map((x) => x.title), ["List 113 season keywords (US)", "List 325 season keywords (UK)"])
  const g = groupMustDos(list)
  assert.equal(g.length, 1)
  assert.equal(g[0].title, "List 438 season keywords")
  assert.equal(g[0].where, "S&A · C&C")
})

test("a deadline says how many days are left, last month's season tasks are gone", () => {
  const ev = [{ date: "2026-12-20", label: "UK shipping cutoff", type: "deadline" }, { date: "2026-12-21", label: "IE cutoff", type: "deadline" }, { date: "2026-11-01", label: "List 5 season keywords (US)", type: "prep" }]
  assert.deepEqual(calendarMustDos(ev, "2026-12-19", new Set(), action).map((x) => x.title), ["UK shipping cutoff (in 1 day)", "IE cutoff (in 2 days)"])
})

test("open before done, urgent before the rest", () => {
  const s = sortMustDos([item("a", "a", { done: true, priority: "high" }), item("b", "b"), item("c", "c", { priority: "high" })])
  assert.deepEqual(s.map((x) => x.key), ["c", "b", "a"])
})

test("every row has an area and a place: stores first, else its page without the rule numbers", () => {
  const [ads, sys] = groupMustDos([
    item("exclusions:2026-12-19", "Run product exclusions", { source: "OAK × Ascend Google Ads SOP steps 5–6: check daily", hrefLabel: "Product Actions → Numbers" }),
    item("refresh-errors:2026-12-19", "Data refresh had errors", { href: null, source: "Data refresh (last run)" }),
  ])
  assert.deepEqual([ads.area, ads.where, sys.area, sys.where], ["ads", "Product Actions", "system", "Data refresh"])
})

test("a to-do for several stores shows them behind the title, but its Fix link filters on none", async () => {
  const one = item("a", "Check", { store: "Susan & Allen" }), three = item("exclusions:x", "Run product exclusions", { store: "Walsh & Farley, Carter & Collins, Susan & Allen" })
  assert.equal(groupMustDos([three])[0].where, "W&F · C&C · S&A")
  assert.match(todoFixHref(one), /fix_store=Susan/)
  assert.doesNotMatch(todoFixHref(three), /fix_store/)
})

test("the menu counts rows: the same problem in two stores is one, and done rows don't count", () => {
  const counts = todoPageCounts([item("issue:cogs:a", "4 products", {}), item("issue:cogs:b", "2 products", {}), item("x", "Other", { href: null }), item("y", "Old", { done: true })])
  assert.deepEqual(counts, { "/product-actions": 1, "/todos": 2 })
})

test("two stores with one price change each read as 2 price changes", () => {
  const two = [item("issue:price:a", "Check 1 price change"), item("issue:price:b", "Check 1 price change")]
  assert.equal(groupMustDos(two)[0].title, "Check 2 price changes")
  assert.equal(groupMustDos([two[0]])[0].title, "Check 1 price change")
})
