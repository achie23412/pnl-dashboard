// Is this product idea already in the store? By link (its own or its first competitor's link is on a listing in the
// Product Importer) or by title (looks like a live product or a listing there, also one that is still a draft).
// Pure, so npm test can run it (audit, 22 Dec 2026: only live products were checked, so a draft was picked again).
export function alreadyListed(
  o: { title: string; category: string | null; source_url?: string | null; first_source_url?: string | null },
  store: { links: Set<string>; norm: (url: string) => string; similar: (title: string, category: string | null) => boolean },
): boolean {
  return [o.source_url, o.first_source_url].some((u) => !!u && store.links.has(store.norm(u))) || store.similar(o.title, o.category)
}
