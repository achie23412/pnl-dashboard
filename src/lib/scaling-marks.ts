// Photo, Shopify status and "excluded already" on the products of Google Ads Scaling (owner, 25 Dec 2026: "exclude/ draft
// button also add the image of product"). The page's numbers are kept for hours; these are put on every time it opens, so
// a product that was just excluded or drafted leaves the Exclude list by itself. Pure; the reading is in
// scaling-marks-server.ts.
import type { Action, ProductRow, StoreScaling } from "./google-scaling"

export type ShopMark = { image: string | null; status: string; variants: number } // status in small letters; "deleted" = not in Shopify
export type Marks = {
  products: Record<string, ShopMark> | null // by product id; null = Shopify didn't answer
  photos: Record<string, string> // by variant id: the photo of that colour, when it has one
  excluded: string[] | null // Item IDs without ads; null = Google didn't answer
}
export const variantOf = (itemId: string): string => itemId.split("_").pop() || ""

export const excludeAction = (n: number): Action => ({
  level: "do", title: `Exclude ${n} product item(s)`,
  detail: "They waste spend under the SOP rules. Tick them in the list below and press Exclude, or draft the whole product. Check daily, exclude every 2 days: Google's conversions land late.",
  rule: EXCLUDE_RULE,
})
const EXCLUDE_RULE = "SOP 5: $25 + ROAS < 1.8 · CPC > $1.50 after $5 · 0 Shopify sales"
export const NOTHING_TODAY: Action = { level: "ok", title: "Nothing to change today", detail: "No scaling step, roll-back or exclusion is due. Check again tomorrow.", rule: "SOP 4–6: check daily" }

export function withMarks(s: StoreScaling, m: Marks): StoreScaling {
  const mark = (rows: ProductRow[]): ProductRow[] => rows.map((p) => {
    const shop = m.products ? m.products[p.productId] || { image: null, status: "deleted", variants: 0 } : null
    return { ...p, image: m.photos[variantOf(p.itemId)] || shop?.image || null, status: shop?.status || null, variants: shop?.variants ?? null }
  })
  const gone = new Set(m.excluded || [])
  const all = mark(s.exclude)
  const exclude = all.filter((p) => !gone.has(p.itemId) && (p.status === null || p.status === "active"))
  const excluded = all.filter((p) => gone.has(p.itemId)).length
  // The to-do counts the same products as the list
  const at = s.actions.findIndex((a) => a.rule === EXCLUDE_RULE)
  let actions = s.actions
  if (at >= 0) actions = exclude.length ? s.actions.map((a, i) => (i === at ? excludeAction(exclude.length) : a)) : s.actions.filter((_, i) => i !== at)
  if (at >= 0 && !actions.some((a) => a.level === "do" || a.level === "warn")) actions = [NOTHING_TODAY, ...actions.filter((a) => a.title !== NOTHING_TODAY.title)]
  return {
    ...s, actions, exclude, optimise: mark(s.optimise), recheck: mark(s.recheck), winners: mark(s.winners),
    excludeOff: { excluded, offline: all.length - exclude.length - excluded },
    unmarked: [m.products ? "" : "Shopify", m.excluded ? "" : "Google Ads"].filter(Boolean),
  }
}
