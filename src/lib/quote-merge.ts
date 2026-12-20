// Ready for Quotation is one JSON list (sync_status "product-quotations") that several writers read, change and write
// back whole: the Product Importer (asking quotes), USAdrop's sheet import, the quotation alert and the Quotations page.
// A writer that reads competitor pages, USAdrop's sheet or Slack between its read and its save used to write back its
// old copy, undoing what another writer saved meanwhile (audit, 20 Dec 2026: listings the Full process added vanished
// from Ready for Quotation when the 2-hourly sheet import saved its older copy). Now each writer keeps a copy of what it
// read (quoteBase) and only its own changes go onto the list as it is at the save, field by field: the items it added,
// the fields it changed, the items it removed. Everything else stays as the other writer left it.
// Pure (no imports): tests/quote-merge.test.mjs loads this file directly.

type Item = { id: string }

// What the list looked like when this run read it (a deep copy: callers change their items in place)
export const quoteBase = <T extends Item>(items: T[]): Map<string, T> =>
  new Map(items.map((q) => [q.id, JSON.parse(JSON.stringify(q)) as T]))

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

// This run's changes (mine vs base) applied to the list as it is now
export function mergeQuoteChanges<T extends Item>(now: T[], base: Map<string, T>, mine: T[]): T[] {
  const mineById = new Map(mine.map((q) => [q.id, q]))
  const out: T[] = []
  const seen = new Set<string>()
  for (const q of now) {
    if (seen.has(q.id)) continue
    seen.add(q.id)
    const was = base.get(q.id)
    const m = mineById.get(q.id)
    if (was && !m) continue // this run removed it
    if (!was || !m) { out.push(q); continue } // another writer added it meanwhile (also when this run added it too: theirs stays)
    // Only the fields this run changed go onto the item as it is now (another writer's other fields stay)
    const next = { ...q } as Record<string, unknown>
    const w = was as unknown as Record<string, unknown>
    const mm = m as unknown as Record<string, unknown>
    for (const k of Array.from(new Set([...Object.keys(w), ...Object.keys(mm)]))) {
      if (same(mm[k], w[k])) continue
      if (mm[k] === undefined) delete next[k]
      else next[k] = mm[k]
    }
    out.push(next as unknown as T)
  }
  // New from this run. An item this run read but another writer removed meanwhile stays removed.
  for (const m of mine) if (!base.has(m.id) && !seen.has(m.id)) { out.push(m); seen.add(m.id) }
  return out
}
