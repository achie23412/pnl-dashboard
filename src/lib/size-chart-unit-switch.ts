// The CM/IN switch in the theme's size chart block (blocks/kr-size-chart.liquid). Susan & Allen and Walsh & Farley
// already had this version; Carter & Collins still had the old one, where "88-92" stayed in cm after switching to IN and
// EU/UK size numbers were converted as if they were measurements (owner, 19 Dec 2026: "fix the switch"). The unit the
// chart opens in is not touched. Each edit is old text -> new text and must match exactly once, so a theme that was
// edited by hand is left alone; swapping the pairs undoes it.
export const CHART_BLOCK = "blocks/kr-size-chart.liquid"

const EDITS: [string, string][] = [
  [
    `      chart.rows.forEach(function (row) {
        var tr = el('tr');`,
    `      // Size-system columns (US, UK, EU, "US Size"...) hold sizes, not measurements: never convert them.
      var isSizeCol = chart.columns.map(function (col) {
        return /^(us|uk|eu|it|fr|au|jp|int)\\b|size/i.test(String(col).trim());
      });
      chart.rows.forEach(function (row) {
        var tr = el('tr');`,
  ],
  [
    `        (row.values || []).forEach(function (v) {
`,
    `        (row.values || []).forEach(function (v, i) {
          if (isSizeCol[i]) { tr.appendChild(el('td', String(v))); return; }
`,
  ],
  [
    `          // rather than a typeof check. Anything else — "88-92", "Taille unique" — is printed
          // verbatim and left out of the cm/in conversion.
`,
    `          // rather than a typeof check. Ranges ("84.1–87.9", "88-92") convert both ends and keep
          // their dash; anything else — "Taille unique" — is printed verbatim.
`,
  ],
  [
    `          tr.appendChild(el('td', n === null ? String(v) : convert(n, unit)));
`,
    `          if (n === null) {
            var range = /^(\\d+(?:\\.\\d+)?)\\s*([–-])\\s*(\\d+(?:\\.\\d+)?)$/.exec(String(v).trim());
            if (range && unit !== sourceUnit) {
              tr.appendChild(el('td', convert(parseFloat(range[1]), unit) + range[2] + convert(parseFloat(range[3]), unit)));
              return;
            }
          }
          tr.appendChild(el('td', n === null ? String(v) : convert(n, unit)));
`,
  ],
  [
    `    if (toggle) {
`,
    `    // Charts with only size-system columns (e.g. shoes: US/UK/EU) have nothing to convert.
    var hasMeasurement = chart.columns.some(function (col) {
      return !/^(us|uk|eu|it|fr|au|jp|int)\\b|size/i.test(String(col).trim());
    });
    if (toggle && !hasMeasurement) toggle.style.display = 'none';
    if (toggle && hasMeasurement) {
`,
  ],
]

export function fixUnitSwitch(content: string): { content: string } | { error: string } {
  if (content.includes("var isSizeCol")) return { error: "already has the fixed switch" }
  let out = content
  for (const [from, to] of EDITS) {
    const n = out.split(from).length - 1
    if (n !== 1) return { error: `theme file differs (${n} matches for: ${from.trim().slice(0, 50)})` }
    out = out.replace(from, () => to)
  }
  return { content: out }
}
