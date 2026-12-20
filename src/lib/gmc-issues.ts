// GMC Health's rejected variants, packed for sending: everything that is the same for many rows (Google's texts, our fix,
// the countries, a product's sales) goes once. Helen Downey's account rejection alone is 9,000+ rows; the page was 6.8 MB
// per open (owner, 20 Dec 2026: "Faster Product Actions"). Tests: tests/gmc-issues.test.mjs.
const SHARED = ["store", "issue_code", "description", "attribute", "countries", "resolution", "detail", "documentation", "fix", "account", "counterfeit"] as const

type Row = [shared: number, offer_id: string, product_id: string | null, variant_id: string | null, title: string | null, first_seen: string]
export interface PackedIssues { shared: Record<string, unknown>[]; rows: Row[]; stats: Record<string, unknown> }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function packIssues(issues: any[]): PackedIssues {
  const shared: Record<string, unknown>[] = []
  const place = new Map<string, number>()
  const stats: Record<string, unknown> = {}
  const rows = issues.map((i): Row => {
    const part = Object.fromEntries(SHARED.map((f) => [f, i[f] ?? null]))
    const key = JSON.stringify(part)
    let n = place.get(key)
    if (n === undefined) {
      n = shared.push(part) - 1
      place.set(key, n)
    }
    if (i.product_id && i.stats) stats[`${i.store}|${i.product_id}`] = i.stats
    return [n, i.offer_id, i.product_id ?? null, i.variant_id ?? null, i.title ?? null, i.first_seen]
  })
  return { shared, rows, stats }
}

/** The full rows again, as the page and the to-do list use them. */
export function unpackIssues<T>(p: PackedIssues | null | undefined): T[] {
  return (p?.rows || []).map(([n, offer_id, product_id, variant_id, title, first_seen]) => {
    const part = p!.shared[n]
    return { ...part, offer_id, product_id, variant_id, title, first_seen, stats: (product_id && p!.stats[`${part.store}|${product_id}`]) || null } as T
  })
}
