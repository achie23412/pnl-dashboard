// The theme's CM/IN switch (size-chart-unit-switch.ts), run on the part of the block it changes
import test from "node:test"
import assert from "node:assert/strict"
import { fixUnitSwitch, openInCm } from "../src/lib/size-chart-unit-switch.ts"

const OLD = `    var sourceUnit = chart.unit === 'in' ? 'in' : 'cm';

    function convert(value, toUnit) {
      var out = toUnit === sourceUnit ? value : (toUnit === 'in' ? value / 2.54 : value * 2.54);
      return out.toFixed(1);
    }

    function render(unit) {
      var tbody = el('tbody');
      chart.rows.forEach(function (row) {
        var tr = el('tr');
        tr.appendChild(el('td', row.size));
        (row.values || []).forEach(function (v) {
          // Cells arrive as strings from Liquid, so "is this a measurement?" is a pattern test
          // rather than a typeof check. Anything else — "88-92", "Taille unique" — is printed
          // verbatim and left out of the cm/in conversion.
          var n = typeof v === 'number'
            ? v
            : (/^-?\\d+(?:\\.\\d+)?$/.test(String(v).trim()) ? parseFloat(v) : null);
          tr.appendChild(el('td', n === null ? String(v) : convert(n, unit)));
        });
        tbody.appendChild(tr);
      });
      shown = tbody.kids.map(function (tr) { return tr.kids.map(function (td) { return td.text; }); });
    }

    render(sourceUnit);

    if (toggle) {
      toggle.wired = true;
    }
`
const fixed = fixUnitSwitch(OLD)
const run = (code, chart, unit) => {
  const el = (tag, text) => ({ text, kids: [], appendChild(k) { this.kids.push(k) } })
  const toggle = { style: {} }
  return new Function("chart", "el", "toggle", "unit", `var shown;${code}; if (unit) render(unit); return { shown, toggle }`)(chart, el, toggle, unit)
}
const chart = { unit: "cm", columns: ["EU Size", "Chest", "Length"], rows: [{ size: "S", values: ["46–48", "88-92", "68"] }, { size: "M", values: ["48", "92.5–96", "Taille unique"] }] }

test("opens in cm with the stored numbers", () => {
  assert.deepEqual(run(fixed.content, chart).shown, [["S", "46–48", "88-92", "68.0"], ["M", "48", "92.5–96", "Taille unique"]])
})
test("inches: both ends of a range convert, sizes never do", () => {
  assert.deepEqual(run(fixed.content, chart, "in").shown, [["S", "46–48", "34.6-36.2", "26.8"], ["M", "48", "36.4–37.8", "Taille unique"]])
})
test("a chart with only EU sizes hides the switch", () => {
  const r = run(fixed.content, { unit: "cm", columns: ["EU"], rows: [{ size: "UK 5", values: ["38"] }] })
  assert.deepEqual([r.shown, r.toggle.style.display, r.toggle.wired], [[["UK 5", "38"]], "none", undefined])
  assert.equal(run(fixed.content, chart).toggle.wired, true)
})
test("a fixed or hand-edited theme file is left alone", () => {
  assert.ok(fixUnitSwitch(fixed.content).error)
  assert.ok(fixUnitSwitch(OLD.replace("if (toggle) {", "if (toggle && x) {")).error)
})
test("open in cm: CM first and active, starts in cm; a second run changes nothing", () => {
  const IN = `            <button type="button" class="kr-sizechart__unit-btn is-active" data-unit="in">IN</button>
            <button type="button" class="kr-sizechart__unit-btn" data-unit="cm">CM</button>
    // USA store: the chart opens in inches; CM shows the stored values.
    var initialUnit = 'in';
`
  const out = openInCm(IN).content
  assert.match(out, /is-active" data-unit="cm">CM[\s\S]*unit-btn" data-unit="in">IN/)
  assert.ok(out.includes("var initialUnit = 'cm';") && !out.includes("'in'"))
  assert.ok(openInCm(out).error)
  assert.ok(openInCm(OLD).error)
})
