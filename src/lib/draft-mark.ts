// A mark on a listing whose Shopify draft is being made, kept in its notes until the draft is saved here. Shopify can
// make the draft while its answer gets lost (or the server run is cut off); the next try then sees the mark, looks for
// that draft in Shopify and uses it instead of making a second one (audit, 22 Dec 2026). Pure, so npm test can run it.
export type DraftMark = { since: string; last: string } // the first try and the last one
const MARK = /\s*\[making the Shopify draft since (\S+), last try (\S+)\]\s*$/

export function markOf(notes: string | null | undefined): DraftMark | null {
  const m = String(notes || "").match(MARK)
  return m && Date.parse(m[1]) > 0 && Date.parse(m[2]) > 0 ? { since: m[1], last: m[2] } : null
}
// The owner's own notes without the mark (Claude gets the notes when a listing is written again)
export const withoutMark = (notes: string | null | undefined): string | null => String(notes || "").replace(MARK, "").trim() || null
// The first try's time stays: the lost draft can be from any try since then
export const withMark = (notes: string | null | undefined, now: string): string =>
  `${withoutMark(notes) || ""} [making the Shopify draft since ${markOf(notes)?.since || now}, last try ${now}]`.trim()

// Shopify can still finish a draft after we stopped waiting for it: no new try in the first minutes
export const stillMaking = (m: DraftMark, now: number): boolean => now - Date.parse(m.last) < 3 * 60_000

export const MARGIN_MS = 2 * 60_000 // our clock and Shopify's can differ a little
export type ShopDraft = { id: string; title: string; status: string; createdAt: string }
// The draft an earlier try made: still a draft, exactly this title, made after the mark, and not another listing's.
// taken = product ids that are on a listing already (as gid or as a number).
export function lostDraft(products: ShopDraft[], a: { title: string; since: string; taken: string[] }): ShopDraft | null {
  const num = (id: string) => id.split("/").pop()!
  const taken = new Set(a.taken.map((x) => num(String(x))))
  return products.find((p) => p.status === "DRAFT" && p.title.trim() === a.title.trim() && Date.parse(p.createdAt) >= Date.parse(a.since) - MARGIN_MS && !taken.has(num(p.id))) || null
}
