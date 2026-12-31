// Photo, Shopify status and "excluded already" on the products of Google Ads Scaling (owner, 25 Dec 2026: "exclude/ draft
// button also add the image of product"). The page's numbers are kept for hours; these are put on every time it opens, so
// a product that was just excluded or drafted leaves the Exclude list by itself. Pure; the reading is in
// scaling-marks-server.ts.
import type { Action, ProductRow, StoreScaling } from "./google-scaling"

export type ShopMark = { image: string | null; status: string; variants: number } // status in small letters; "deleted" = not in Shopify
// The SOP's numbers that both Google Ads Scaling and Product Actions go by
export const TARGET_ROAS = 2.5, EXCLUDE_ROAS = 1.8, LEARNING_DAYS = 4
export type Marks = {
  products: Record<string, ShopMark> | null // by product id; null = Shopify didn't answer
  photos: Record<string, string> // by variant id: the photo of that colour, when it has one
  names?: Record<string, string> // by variant id: the size and colour as the store names it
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
    return { ...p, image: m.photos[variantOf(p.itemId)] || shop?.image || null, status: shop?.status || null, variants: shop?.variants ?? null, variant: m.names?.[variantOf(p.itemId)] || null }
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

// The Exclude list for Product Actions (owner, 31 Dec 2026: "these all should be automatically be pushed to product actions
// if they are under the sop rules"): one line per product with the sizes and colours that break SOP 5. Never on old or half
// numbers: a list older than a day, or a store whose exclusions weren't read, says so instead.
export interface ExcludeInput {
  store: string; product_id: string; title: string
  // Google's own numbers of each size (30 full days) and which SOP 5 rule it breaks
  items: { id: string; name: string | null; spend: number; clicks: number; sales: number; value: number; rule: ExcludeRule }[]
  // The SOP's limits; the dollar ones in the ad account's euros. profit = its "unless it is selling profitably"
  limits: { spend: number; cpc: number; cpcSpend: number; roas: number; profit: number }
  from: string; to: string; read_at: string // which days, and when they were read from Google Ads
}
export type ExcludeRule = "cpc" | "roas" | "sales"
type Saved = { today: string; thresholds: { excludeSpend: number; cpcMax: number; cpcMinSpend: number }; stores: StoreScaling[]; googleUnread?: string[] }
const daysFrom = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const MAX_AGE_MS = 24 * 3600_000
export function excludeList(data: Saved | null, savedAt: string | null, now = Date.now()): { items: ExcludeInput[]; errors: string[] } {
  if (!data || !savedAt) return { items: [], errors: ["Google Ads Scaling has no numbers yet"] }
  if (now - Date.parse(savedAt) > MAX_AGE_MS) return { items: [], errors: [`the numbers are from ${savedAt.slice(0, 10)}, waiting for new ones`] }
  const th = data.thresholds
  const limits = { spend: th.excludeSpend, cpc: th.cpcMax, cpcSpend: th.cpcMinSpend, roas: EXCLUDE_ROAS, profit: TARGET_ROAS }
  const items: ExcludeInput[] = [], errors = (data.googleUnread || []).map((s) => `Google Ads of ${s} not read`)
  for (const s of data.stores) {
    // SOP 2-3: the test campaign and the first 4 days of the main campaign are left alone
    if (!s.exclude.length || !s.main || s.main.dayN <= LEARNING_DAYS) continue
    if (s.unmarked?.includes("Google Ads")) { errors.push(`what ${s.store} excludes already not read`); continue }
    const by = new Map<string, ExcludeInput>()
    for (const p of s.exclude) {
      const e = by.get(p.productId) || { store: s.store, product_id: p.productId, title: p.title, items: [], limits, from: daysFrom(data.today, -30), to: daysFrom(s.today, -1), read_at: savedAt }
      e.items.push({ id: p.itemId, name: p.variant || null, spend: p.spend30, clicks: p.clicks30, sales: p.conv30, value: p.value30, rule: /^CPC/.test(p.reason) ? "cpc" : /ROAS/.test(p.reason) ? "roas" : "sales" })
      by.set(p.productId, e)
    }
    items.push(...Array.from(by.values()))
  }
  return { items, errors }
}
