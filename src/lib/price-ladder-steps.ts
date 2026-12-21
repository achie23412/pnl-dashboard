import { end495 } from "@/lib/sale-cap"

// Price Ladder step generator, shared by the API (creates the ladder) and the page (form preview),
// so the preview always shows the same steps the ladder gets.
// Ladder steps between start and target, start and target included, at most 4 steps in between (max 6 prices).
// Prices are in the store's own currency. Every step ends in …4.95 or …9.95 (owner, 21 Dec 2026: "all products should
// end on it 4.95/…9.95"; was any .95, e.g. 82.95), the end price too (owner, 12 Dec 2026).
// E.g. 79.95 → 99.95 produces [79.95, 84.95, 89.95, 94.95, 99.95].
export function generateSteps(start: number, target: number): number[] {
  const end = end495(target)
  if (end <= start + 2) return [start, end]

  const steps = [start]
  const candidates: number[] = []
  for (let p = end495(start + 1.01); p < end - 1; p = Math.round((p + 5) * 100) / 100) candidates.push(p)

  if (candidates.length <= 4) {
    for (const c of candidates) steps.push(c)
  } else {
    const skip = Math.ceil(candidates.length / 4)
    for (let i = skip - 1; i < candidates.length; i += skip) {
      steps.push(candidates[i])
    }
  }

  steps.push(end)
  return Array.from(new Set(steps)).sort((a, b) => a - b)
}

// Owner, 12 Dec 2026: the LAST step of a ladder (its end price) always ends in …4.95 or …9.95; steps in between may
// be other numbers. Ladders made before that rule (12 Dec 12:53) still store e.g. 57.95 or 66.29 as their end, so
// every place that reads a ladder's steps goes through this: the stored ladder isn't edited, the end price is rounded
// up to the next 4.95/9.95 when it's shown and when its step is approved in a batch (owner, 14 Dec 2026).
export function ladderStepsRounded(steps: number[] | null | undefined): number[] {
  const s = [...(steps || [])]
  if (s.length < 2) return s
  const r = end495(s[s.length - 1])
  if (r > s[s.length - 2]) s[s.length - 1] = r
  return s
}
