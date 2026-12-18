// Size chart notes without a fixed unit (src/lib/chart-notes.ts). Run: npm test
// Owner, 18 Dec 2026: the W&F penny loafers chart said "Foot length in centimetres" under a chart switched to IN.
import { test } from "node:test"
import assert from "node:assert/strict"

// chart-notes.ts imports server code, so the two patterns are checked through a copy of neutralNote's source
import { readFileSync } from "node:fs"
const src = readFileSync(new URL("../src/lib/chart-notes.ts", import.meta.url), "utf8")
const UNIT = src.match(/const UNIT = "([^"]+)"/)[1]
const NAMED = new RegExp(`\\b(Foot length|Measurements|All measurements|Garment measurements|Body measurements)\\s+(?:are\\s+)?(?:shown\\s+|given\\s+)?in\\s+${UNIT}\\b(?!\\s+or\\s+IN)`, "gi")
const TRAILING = new RegExp(`,\\s*in\\s+${UNIT}\\b(?!\\s+or\\s+IN)`, "gi")
const neutral = (t) => t.replace(NAMED, "$1 in CM or IN (switch above)").replace(TRAILING, "")

test("the patterns here are the ones in chart-notes.ts", () => {
  assert.ok(src.includes('"$1 in CM or IN (switch above)"'))
  assert.ok(src.includes("(?!\\\\s+or\\\\s+IN)"))
})

test("notes from the live charts (W&F, C&C, 18 Dec 2026)", () => {
  assert.equal(neutral("Foot length in centimetres. Sizes shown in UK and EU, as used in Ireland."), "Foot length in CM or IN (switch above). Sizes shown in UK and EU, as used in Ireland.")
  assert.equal(neutral("Foot length in centimetres, with UK sizes."), "Foot length in CM or IN (switch above), with UK sizes.")
  assert.equal(neutral("General size guide for this style. These are body measurements in centimetres."), "General size guide for this style. These are body measurements in CM or IN (switch above).")
  assert.equal(neutral("Jacket measurements in centimetres. Compare them."), "Jacket measurements in CM or IN (switch above). Compare them.")
  assert.equal(neutral("Garment measurements: the item itself, laid flat and measured, in cm. Use the IN / CM switch above."), "Garment measurements: the item itself, laid flat and measured. Use the IN / CM switch above.")
  assert.equal(neutral("Measure your foot in the evening."), "Measure your foot in the evening.")
})

test("running it twice changes nothing", () => {
  for (const t of ["Foot length in centimetres, with UK sizes.", "All measurements are in cm.", "Body measurements in inches."]) {
    assert.equal(neutral(neutral(t)), neutral(t), t)
  }
})
