// Size charts that read wrong (src/lib/chart-clean.ts). Run: npm test
// Owner, 18 Dec 2026: the W&F penny loafers chart said "Foot length in centimetres" under a chart switched to IN, and
// showed EU twice (SIZE "UK 3.5 / EU 36" next to an EU column "36").
import { test } from "node:test"
import assert from "node:assert/strict"
import { neutralNote, dropRepeatedColumns } from "../src/lib/chart-clean.ts"

test("notes from the live charts (W&F, C&C, 18 Dec 2026)", () => {
  assert.equal(neutralNote("Foot length in centimetres. Sizes shown in UK and EU, as used in Ireland."), "Foot length in CM or IN (switch above). Sizes shown in UK and EU, as used in Ireland.")
  assert.equal(neutralNote("Foot length in centimetres, with UK sizes."), "Foot length in CM or IN (switch above), with UK sizes.")
  assert.equal(neutralNote("General size guide for this style. These are body measurements in centimetres."), "General size guide for this style. These are body measurements in CM or IN (switch above).")
  assert.equal(neutralNote("Jacket measurements in centimetres. Compare them."), "Jacket measurements in CM or IN (switch above). Compare them.")
  assert.equal(neutralNote("Garment measurements: the item itself, laid flat and measured, in cm. Use the IN / CM switch above."), "Garment measurements: the item itself, laid flat and measured. Use the IN / CM switch above.")
  assert.equal(neutralNote("Measure your foot in the evening."), "Measure your foot in the evening.")
})

test("running it twice changes nothing", () => {
  for (const t of ["Foot length in centimetres, with UK sizes.", "All measurements are in cm.", "Body measurements in inches."]) {
    assert.equal(neutralNote(neutralNote(t)), neutralNote(t), t)
  }
})

test("penny loafers: the EU column goes, foot length stays", () => {
  const rows = [["UK 3.5 / EU 36", "36", "22.4"], ["UK 4.5 / EU 37.5", "37.5", "23.4"], ["UK 9 / EU 43", "43", "27.1"]]
  const r = dropRepeatedColumns(["EU", "Foot Length"], rows)
  assert.deepEqual(r.dropped, ["EU"])
  assert.deepEqual(r.columns, ["Foot Length"])
  assert.deepEqual(r.rows, [["UK 3.5 / EU 36", "22.4"], ["UK 4.5 / EU 37.5", "23.4"], ["UK 9 / EU 43", "27.1"]])
})

test("a market column with other numbers than the label stays", () => {
  const rows = [["UK 4", "37", "22.9"], ["UK 5", "38", "23.6"]] // EU isn't in the label
  assert.deepEqual(dropRepeatedColumns(["EU", "Foot Length"], rows).dropped, [])
  const off = [["UK 3.5 / EU 36", "36.5", "22.4"]] // 36 vs 36.5: not the same number
  assert.deepEqual(dropRepeatedColumns(["EU", "Foot Length"], off).dropped, [])
  assert.deepEqual(dropRepeatedColumns(["Bust", "Length"], [["S (UK 8/10)", "88", "64"]]).dropped, [])
})
