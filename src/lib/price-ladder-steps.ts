// Price Ladder step generator, shared by the API (creates the ladder) and the page (form preview),
// so the preview always shows the same steps the ladder gets.
// Generate .95-ending ladder steps between start and target (start and target included, at most
// 4 steps in between, so max 6 prices). Prices are in the store's own currency.
// E.g. 79.95 → 89.95 produces [79.95, 82.95, 84.95, 86.95, 89.95].
export function generateSteps(start: number, target: number): number[] {
  if (target <= start + 2) return [start, target]

  const steps = [start]
  const floorStart = Math.ceil(start)
  const floorTarget = Math.floor(target)

  const candidates: number[] = []
  for (let n = floorStart; n <= floorTarget; n++) {
    const p = n + 0.95
    if (p > start + 1 && p < target - 1) candidates.push(p)
  }

  if (candidates.length <= 4) {
    for (const c of candidates) steps.push(c)
  } else {
    const skip = Math.ceil(candidates.length / 4)
    for (let i = skip - 1; i < candidates.length; i += skip) {
      steps.push(candidates[i])
    }
  }

  steps.push(target)
  return Array.from(new Set(steps)).sort((a, b) => a - b)
}
