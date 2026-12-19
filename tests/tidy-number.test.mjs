import test from "node:test"
import assert from "node:assert/strict"
import { tidyNumber, tidyMoney, tidyDay } from "../src/lib/tidy-number.ts"

test("number cards: thousands and minus signs", () => {
  for (const [from, to] of [["5861", "5,861"], ["$-770.04", "−$770.04"], ["$24753.65", "$24,753.65"], ["-€20", "−€20"], ["€1,298", "€1,298"], ["27 / 26", "27 / 26"], ["67/1226", "67/1,226"], ["48%", "48%"], ["1.51x", "1.51x"], ["61.1K", "61.1K"], ["0", "0"]]) assert.equal(tidyNumber(from), to)
})
test("number cards: anything that isn't a number stays", () => {
  for (const s of ["—", "Scaling", "38h 36m", "2+ in 7 days", "December 2026", "839 of 971 live", "#51037", "21:42"]) assert.equal(tidyNumber(s), s)
})
test("money in a sentence, order numbers untouched", () => {
  assert.equal(tidyMoney("USAdrop $7368.82 · ShipGoods $17384.83"), "USAdrop $7,368.82 · ShipGoods $17,384.83")
  assert.equal(tidyMoney("order 51037 costs €-1200"), "order 51037 costs −€1,200")
  assert.equal(tidyMoney("€1,298 of €12257.51"), "€1,298 of €12,257.51")
})
test("dates are short, another year shows", () => {
  assert.equal(tidyDay("2026-12-07", 2026), "7 Dec")
  assert.equal(tidyDay("2026-12-07T09:30:00Z", 2026), "7 Dec")
  assert.equal(tidyDay("2025-01-31", 2026), "31 Jan 2025")
  assert.equal(tidyDay("no date", 2026), "no date")
  assert.equal(tidyDay(null, 2026), "")
})
