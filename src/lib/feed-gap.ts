// Live products that are not in Google (owner, 2 Jan 2027: "go fix all": 254 live products of Carter & Collins and Walsh &
// Farley were not in Google Merchant Center and nothing said so). Worked out at each Merchant Center sync (gmc-health.ts):
// the product numbers Google gave next to the products that are live in Shopify at that moment. A product counts as in
// Google when one of its variants is there; a rejected one is there too (that is the Disapproved list on GMC Health).
// Pure, so npm test can run it.
export type FeedGapItem = { id: string; title: string; url: string | null; published_at: string | null; days_live: number | null }
// in_feed = the live products that are in Google, so live = in_feed + missing. missing_3d = of the missing ones, live for
// longer than 3 days (a new product needs time to get there); null = not known
export type FeedGap = { store: string; live: number; in_feed: number; missing: number; missing_3d: number | null; items: FeedGapItem[]; read_at: string }
export type LiveNow = { id: string; title: string; url: string | null; since: string | null }

const DAY = 86_400_000
export function feedGap(store: string, live: LiveNow[], inGoogle: Set<string>, readAt: string): FeedGap {
  const now = Date.parse(readAt)
  const age = (since: string | null) => { const t = since ? Date.parse(since) : NaN; return isFinite(t) ? Math.max(0, now - t) : null }
  const gone = live.filter((p) => !inGoogle.has(p.id)).map((p) => ({ p, ms: age(p.since) })).sort((a, b) => (b.ms ?? -1) - (a.ms ?? -1)) // longest first, unknown last
  const long = gone.filter((x) => x.ms != null && x.ms > 3 * DAY).length
  return {
    store, live: live.length, in_feed: live.length - gone.length, missing: gone.length,
    missing_3d: long || gone.every((x) => x.ms != null) ? long : null,
    items: gone.map(({ p, ms }) => ({ id: p.id, title: p.title, url: p.url, published_at: p.since, days_live: ms == null ? null : Math.floor(ms / DAY) })),
    read_at: readAt,
  }
}

// Why this sync can't say what is missing; null = both lists are complete. Half a list would call hundreds of products
// missing (or none), so then nothing is compared and the last good answer stays, with its own time.
//   google: how many products it gave now and at the sync before (null = never), offers = every line, other = the lines
//   without a Shopify product number, cut = it had more pages than we read
//   live: how many Shopify gave now, known = how many were live at the last hourly check (null = no check yet)
export function cantCompare(a: { google: { products: number; before: number | null; offers: number; other: number; cut: boolean }; live: number; known: number | null }): string | null {
  const g = a.google
  if (g.cut) return "Google has more products than were read"
  if (g.other * 20 > g.offers) return `${g.other} of ${g.offers} products in Google have no Shopify number`
  // Less than half of the sync before, or nothing at the very first one: the next sync has to say the same first
  if (g.before == null ? g.products === 0 : g.products < g.before * 0.5) return `Google gave only ${g.products} products${g.before == null ? "" : `, ${g.before} the time before`}`
  if (a.known == null) return "the live products of this store were not checked yet"
  if (a.live < a.known * 0.9) return `Shopify gave only ${a.live} of ${a.known} live products`
  return null
}

// One line per store on Product Launch. Only when products are missing that are live for longer than 3 days (or when it
// isn't known how long): what went live this week would otherwise put a line there every day. null = no line
export const gapLine = (g: FeedGap): { text: string; tip: string } | null =>
  !g.missing || g.missing_3d === 0 ? null : {
    text: `${g.missing} of ${g.live} live products are not in Google`,
    tip: g.missing_3d == null ? "How long they are live isn't known." : g.missing_3d === g.missing ? "All of them are live for longer than 3 days." : `${g.missing_3d} of them ${g.missing_3d === 1 ? "is" : "are"} live for longer than 3 days. A new product needs some time to get there.`,
  }
