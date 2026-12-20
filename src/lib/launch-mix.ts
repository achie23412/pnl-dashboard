// Mix and match on Product Launch (owner, 19 Dec 2026: "fix the most optimal ranking but still mix and match so not all
// just jackets"). Best first, picked one at a time: every product of a type that is already higher up in the list makes
// the next one of that type count ×REPEAT (2nd ×0.6, 3rd ×0.36, 4th ×0.22), so a day's 10 spread over the types that
// score well. A much stronger product still comes before a weaker one of another type. Pure, so npm test can run it.
export const REPEAT = 0.6

export function mixOrder<T>(items: T[], score: (t: T) => number, type: (t: T) => string, repeat = REPEAT): T[] {
  const left = items.slice()
  const out: T[] = []
  const seen = new Map<string, number>()
  while (left.length) {
    let best = 0
    let bestV = -Infinity
    for (let i = 0; i < left.length; i++) {
      const v = score(left[i]) * Math.pow(repeat, seen.get(type(left[i])) || 0)
      if (v > bestV) { bestV = v; best = i } // a tie keeps the order it came in
    }
    const [t] = left.splice(best, 1)
    out.push(t)
    seen.set(type(t), (seen.get(type(t)) || 0) + 1)
  }
  return out
}

// The colour of a reason label on Product Launch (owner, 20 Dec 2026: "keep this green orange or red"), from what the
// reason does to the ranking: it lifts the product = green, takes a little off (season at peak ×0.7) = orange, halves
// it or worse (low ROAS ×0.5, no sales or off-season ×0.4, season ending ×0.3) = red.
export type SignalTone = "green" | "orange" | "red"
export const signalTone = (mult: number): SignalTone => (mult >= 1 ? "green" : mult > 0.5 ? "orange" : "red")
