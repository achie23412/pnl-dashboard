// Checked size corrections on live products, shown on Product Actions until the live store has them (owner, 19 Dec 2026:
// "fix these via product actions", "make sure the conversion size is always right"). Only what was proven at the source,
// product by product. Two kinds:
//   numbers: the product kept the competitor's UK / US / AU number (shoe-size.ts now converts new products by itself)
//   remove:  sizes the competitor doesn't sell. One store checked, or a shoe whose label names another country (US 5) =
//            optional: in the list, never in the batch by itself.
// A line is only offered while the live sizes are still the ones that were checked, so it closes by itself.
// No imports, so the tests can load it.
export type SizeTodo =
  | { kind: "numbers"; from: string[]; to: string[]; map: Record<string, string>; why: string; optional: boolean; clothes?: boolean }
  | { kind: "remove"; remove: string[]; from: string[]; to: string[]; why: string; stores: number; optional: boolean }
  | { kind: "ask"; from: string[]; why: string; optional: true; clothes?: boolean } // not proven which country's sizes these are: by hand

// Looked up by hand at the source (19 Dec 2026) and right: never asked again
export const SIZES_RIGHT: Record<string, string> = {
  "Walsh & Farley|15934565843270": "glphs: the foot lengths in its chart (8 = 26.0 cm) are UK sizes",
  "Walsh & Farley|15935758500166": "the source sells in pounds: UK sizes",
  "Walsh & Farley|15934867374406": "the source sells in pounds: UK sizes",
  "Walsh & Farley|15934866456902": "unisex US sizes, labelled US",
  "Carter & Collins|11768080302407": "the source sells in pounds: UK sizes",
  "Carter & Collins|11772233908551": "39 (5) is UK 5",
}

// first = the first size live when it was checked; add = our number minus the one shown now
type Numbers = { first: string; add: number; to: "AU" | "UK"; why: string; optional?: boolean }
const uk = (who: string) => `The numbers are the competitor's UK sizes (${who}). Women's UK 5 is AU 7, so every size shown is 2 too low.`
const us = (who: string) => `The numbers are the competitor's US sizes (${who}). Men's US 7 is AU 6, so every size shown is 1 too high.`
const low = "The competitor's sizes are UK sizes (its own size chart says UK) and men's AU sizes are the same numbers, but ours are 1 lower."
const WILSON = uk("wilsoncarter-london.com: UK shop, the foot lengths in its chart are UK sizes")
const MAYFAIR = uk("mayfairandfinch.co.uk: its own size chart says UK")
const OLIVA = uk("olivamode.com: sells in pounds, 10 of our other shoes from this shop were UK too")
const hd = (first: string, add: number, why: string): Numbers => ({ first, add, to: "AU", why })
// Says US / AU on the label = true, only another country's number: optional. A plain number = a UK customer gets the wrong size: needed
const cc = (first: string, add: number, why: string): Numbers => ({ first, add, to: "UK", why, optional: /^(US|AU) /.test(first) })
const NUMBERS: Record<string, Numbers> = {
  "Helen Downey|16321558085935": hd("AU 2", 2, WILSON),
  "Helen Downey|16321557692719": hd("AU 3.5", 2, WILSON),
  "Helen Downey|16321557430575": hd("AU 2.5", 2, WILSON),
  "Helen Downey|16321556971823": hd("AU 1.5", 2, WILSON),
  "Helen Downey|16316742861103": hd("AU 3", 2, WILSON),
  "Helen Downey|16316699410735": hd("AU 2", 2, WILSON),
  "Helen Downey|16321557299503": hd("AU 3", 2, MAYFAIR),
  "Helen Downey|16321557233967": hd("AU 3", 2, MAYFAIR),
  "Helen Downey|16321557168431": hd("AU 3", 2, MAYFAIR),
  "Helen Downey|16321557102895": hd("AU 3", 2, MAYFAIR),
  "Helen Downey|16316739223855": hd("AU 3", 2, MAYFAIR),
  "Helen Downey|16321557561647": hd("AU 3", 2, uk("mayfairandfinch.co.uk: its page is gone now, the shop's other shoes with the same sizes are UK")),
  "Helen Downey|16321558020399": hd("AU 3", 2, OLIVA),
  "Helen Downey|16321557791023": hd("AU 3", 2, OLIVA),
  "Helen Downey|16316737290543": hd("AU 3", 2, OLIVA),
  "Helen Downey|16316736536879": hd("AU 3", 2, OLIVA),
  "Helen Downey|16316735586607": hd("AU 3", 2, OLIVA),
  "Helen Downey|16316687679791": hd("AU 3", 2, OLIVA),
  "Helen Downey|16316672966959": hd("AU 3", 2, OLIVA),
  "Helen Downey|16316720546095": hd("AU 6", -1, us("harperwells-boston.com: US shop, sells in dollars")),
  "Helen Downey|16316908011823": hd("AU 7", -1, us("aldenyork.co: the size option is called Size (US)")),
  "Helen Downey|16316719300911": hd("AU 6", -1, us("aldenyork.co: the size option is called Size (US)")),
  "Helen Downey|16321572176175": hd("AU 4", 1, low),
  "Helen Downey|16321568637231": hd("AU 5", 1, low),
  "Helen Downey|16321568604463": hd("AU 5", 1, low),
  "Carter & Collins|11772228370759": cc("6", -1, "The numbers are US sizes (our own size chart: 6 is UK 5), without saying so. A UK customer who picks 8 gets a UK 7."),
  "Carter & Collins|11772236955975": cc("4", -2, "The numbers are US sizes (oliverandblake, sells in dollars), without saying so. A UK customer who picks 6 gets a UK 4."),
  "Carter & Collins|11768075977031": cc("5", -2, "The numbers are AU sizes (our own size chart: 5 is UK 3), without saying so. A UK customer who picks 7 gets a UK 5."),
  "Carter & Collins|11768079024455": cc("3", -2, "The numbers are AU sizes (stellamelbourne, sells in Australian dollars), without saying so. A UK customer who picks 6 gets a UK 4."),
  "Carter & Collins|11783015596359": cc("US 5", -2, "The sizes say US on a UK store. Same shoe sizes, shown as UK."),
  "Carter & Collins|11772215722311": cc("US 6", -2, "The sizes say US on a UK store. Same shoe sizes, shown as UK."),
  "Carter & Collins|11783013400903": cc("AU 5", -2, "The sizes say AU on a UK store. Same shoe sizes, shown as UK."),
}
// sizes to take off + the number of competitor stores with this product whose sizes were read
const REMOVE: Record<string, { remove: string[]; stores: number }> = {
  "Carter & Collins|11506135761223": { remove: ["3XL"], stores: 2 },
  "Susan & Allen|11459601727830": { remove: ["2XS", "XS"], stores: 6 },
  "Susan & Allen|11459594649942": { remove: ["4XL", "5XL"], stores: 2 },
  "Walsh & Farley|15852931121478": { remove: ["3XL"], stores: 2 },
  "Walsh & Farley|15850049143110": { remove: ["XS"], stores: 2 },
  "Walsh & Farley|15850043146566": { remove: ["XS"], stores: 2 },
  "Helen Downey|16322316042543": { remove: ["3XL", "4XL", "5XL"], stores: 4 },
  "Helen Downey|16322311389487": { remove: ["3XL"], stores: 4 },
  "Carter & Collins|11507705479495": { remove: ["3XL", "4XL", "5XL"], stores: 1 },
  "Carter & Collins|11506159681863": { remove: ["XS", "3XL"], stores: 1 },
  "Carter & Collins|11506142871879": { remove: ["XS", "S"], stores: 1 },
  "Susan & Allen|11459612737878": { remove: ["XS"], stores: 1 },
  "Susan & Allen|11459590488406": { remove: ["3XL", "4XL", "5XL"], stores: 1 },
  "Walsh & Farley|15850063462726": { remove: ["XS", "S"], stores: 1 },
  "Walsh & Farley|15850046783814": { remove: ["2XS", "XS"], stores: 1 },
  "Walsh & Farley|15850045243718": { remove: ["XS", "S"], stores: 1 },
  "Walsh & Farley|15850045210950": { remove: ["4XL"], stores: 1 },
  "Walsh & Farley|15850043244870": { remove: ["XS"], stores: 1 },
  "Walsh & Farley|15850041672006": { remove: ["3XL"], stores: 1 },
}

// Labelled, but a person found a reason to doubt it: asked until it is marked done
const ASK: Record<string, { first: string; why: string }> = {
  "Susan & Allen|11459631939926": { first: "US 5", why: "aldenyork sells what looks like the same shoe in 6 to 13 and ours are 5 to 12, but it isn't certain that it is this product." },
}

export function sizeTodoFor(store: string, id: string | number, options: { name: string; values: string[] }[] | undefined): SizeTodo | null {
  const from = (options || []).find((o) => /size/i.test(o.name || ""))?.values?.map(String) || []
  if (!from.length) return null
  const n = NUMBERS[`${store}|${id}`]
  if (n) {
    if (from[0] !== n.first) return null
    const to = from.map((x) => { const m = x.match(/^(?:(?:UK|US|AU) )?(\d+(?:\.\d+)?)$/); return m ? `${n.to} ${Math.round((Number(m[1]) + n.add) * 10) / 10}` : "" })
    if (to.some((x) => !x) || new Set(to).size !== to.length) return null
    return { kind: "numbers", from, to, map: Object.fromEntries(from.map((x, i) => [x, to[i]])), why: n.why, optional: !!n.optional }
  }
  const ask = ASK[`${store}|${id}`]
  if (ask) return from[0] === ask.first ? { kind: "ask", from, why: ask.why, optional: true } : null
  const r = REMOVE[`${store}|${id}`]
  const remove = r ? r.remove.filter((x) => from.includes(x)) : []
  const to = from.filter((x) => !remove.includes(x))
  if (!r || !remove.length || to.length < 2) return null
  return {
    kind: "remove", remove, from, to, stores: r.stores, optional: r.stores < 2,
    why: r.stores > 1 ? `${r.stores} competitor stores sell this product and none has ${remove.join(" or ")}.` : `The one competitor store we could check doesn't have ${remove.join(" or ")}. Only tick it if you're sure.`,
  }
}
