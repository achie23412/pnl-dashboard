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
  unsure?: string[] // Item IDs Google's product groups can't tell it of
  campaigns?: string[] // the Performance Max campaigns that were looked in
}
export const variantOf = (itemId: string): string => itemId.split("_").pop() || ""

export const excludeAction = (n: number): Action => ({
  level: "do", title: `Exclude ${n} colour${n === 1 ? "" : "s"}`,
  detail: "€40 or more ad spend in 30 days and not one sale in any size. Tick them in the list below and press Exclude: the ads of that colour stop, it stays for sale.",
  rule: EXCLUDE_RULE,
})
const EXCLUDE_RULE = "Coach Kevin, 31 Dec 2026: no sizes, only a whole colour with €40+ and no sale"
export const NOTHING_TODAY: Action = { level: "ok", title: "Nothing to change today", detail: "No scaling step, roll-back or exclusion is due. Check again tomorrow.", rule: "SOP 4–6: check daily" }

// Re-check exclusions (SOP 6) is only about what really is excluded in Google Ads (owner, 2 Jan 2027: "go fix all"): 267 sizes
// without spend for 3 days were a to-do every day, to be looked up by hand. None excluded = no line. Not read, or not to be
// seen from here = said, no advice. A standard Shopping campaign is named: nothing is looked up there.
const RECHECK_RULE = "SOP 6: re-check exclusions daily"
const items = (n: number) => `${n} item${n === 1 ? "" : "s"}`
function recheckOf(s: StoreScaling, m: Marks): { rows: ProductRow[]; note: string; action: Action | null } {
  const all = s.recheck || []
  if (!all.length) return { rows: [], note: "", action: null }
  const notKnown = (why: string) => ({ rows: [], note: why, action: { level: "wait" as const, title: "Re-check exclusions: not known", detail: why, rule: RECHECK_RULE } })
  const shopping = (s.campaigns || []).filter((c) => c.status === "ENABLED" && c.type === "SHOPPING").map((c) => `"${c.name}"`)
  const byHand = shopping.length ? ` ${shopping.join(", ")} ${shopping.length === 1 ? "is a standard Shopping campaign" : "are standard Shopping campaigns"}: not looked at, so check there by hand.` : ""
  if (!m.excluded) return notKnown(`Google Ads didn't answer just now, so it isn't known which of ${items(all.length)} without spend are excluded. The page asks again by itself.`)
  if (!m.campaigns?.length) return notKnown(`No running Performance Max campaign with products to look in.${byHand}`)
  const gone = new Set(m.excluded), rows = all.filter((p) => gone.has(p.itemId)), unsure = all.filter((p) => m.unsure?.includes(p.itemId)).length
  const note = ((unsure ? `For ${items(unsure)} it can't be seen here: a campaign isn't split by Item ID.` : "") + byHand).trim()
  if (!rows.length) return unsure ? notKnown(note) : { rows, note, action: null }
  return { rows, note, action: { level: "do", title: `Re-check ${rows.length} excluded ${rows.length === 1 ? "item" : "items"}`, detail: `Excluded in Google Ads, but ROAS was ${TARGET_ROAS} or more over 30 days. Remove the exclusion and let ${rows.length === 1 ? "it" : "them"} run again.${note ? ` ${note}` : ""}`, rule: RECHECK_RULE } }
}

export function withMarks(s: StoreScaling, m: Marks): StoreScaling {
  const mark = (rows: ProductRow[]): ProductRow[] => rows.map((p) => {
    const shop = m.products ? m.products[p.productId] || { image: null, status: "deleted", variants: 0 } : null
    return { ...p, image: m.photos[variantOf(p.itemId)] || shop?.image || null, status: shop?.status || null, variants: shop?.variants ?? null, variant: m.names?.[variantOf(p.itemId)] || null }
  })
  const gone = new Set(m.excluded || [])
  // Numbers saved before 31 Dec 2026 list single sizes: those are never excluded any more
  const all = mark(s.exclude.filter((p) => p.items?.length))
  const off = (p: ProductRow) => p.items!.every((id) => gone.has(id)) // every size of the colour
  const exclude = all.filter((p) => !off(p) && (p.status === null || p.status === "active"))
  const excluded = all.filter(off).length
  // The to-do counts the same products as the list
  const at = s.actions.findIndex((a) => a.rule === EXCLUDE_RULE || a.rule.startsWith("SOP 5: $25"))
  let actions = s.actions
  if (at >= 0) actions = exclude.length ? s.actions.map((a, i) => (i === at ? excludeAction(exclude.length) : a)) : s.actions.filter((_, i) => i !== at)
  if (at >= 0 && !actions.some((a) => a.level === "do" || a.level === "warn")) actions = [NOTHING_TODAY, ...actions.filter((a) => a.title !== NOTHING_TODAY.title)]
  // Numbers saved before 2 Jan 2027 carry the old line for every item without spend
  const re = recheckOf(s, m), busy = (list: Action[]) => list.some((a) => a.level === "do" || a.level === "warn")
  const had = actions.length
  actions = actions.filter((a) => a.rule !== RECHECK_RULE)
  if (re.action) {
    const order = { warn: 0, do: 1, wait: 2, ok: 3 }
    actions = [...actions.filter((a) => a.title !== NOTHING_TODAY.title), re.action].sort((a, b) => order[a.level] - order[b.level])
  } else if (actions.length < had && !busy(actions)) actions = [NOTHING_TODAY, ...actions.filter((a) => a.title !== NOTHING_TODAY.title)]
  return {
    ...s, actions, exclude, optimise: mark(s.optimise), recheck: mark(re.rows), recheckNote: re.note, winners: mark(s.winners),
    excludeOff: { excluded, offline: all.length - exclude.length - excluded },
    unmarked: [m.products ? "" : "Shopify", m.excluded ? "" : "Google Ads"].filter(Boolean),
  }
}

// ---- What to exclude (coach Kevin, 31 Dec 2026, asked whether he excludes sizes: "Alleen als ze bijvoorbeeld 40€ spend
// hebben zonder sale. Dan zou je t kunnen doen. Dus alleen de variant uitzetten. Alleen variants af en toe"; owner: "no
// sizes only variant colors sometimes"). So never a size: only a whole colour, from €40 ad spend without a sale.
export const COLOUR_SPEND_EUR = 40
export type Sold = Record<string, Record<string, number>> // units per product id, per variant id; "" = a line without one
const cents = (n: number) => Math.round(n * 100) / 100
/** Products with €40 or more on Item IDs without a sale: only there can a colour reach it. sold null = Google's count only. */
export function wasteProducts(rows: ProductRow[], sold: Sold | null): string[] {
  const by = new Map<string, number>()
  for (const r of rows) if (!r.conv30 && !sold?.[r.productId]?.[variantOf(r.itemId)]) by.set(r.productId, (by.get(r.productId) || 0) + r.spend30)
  return Array.from(by).filter(([, spend]) => cents(spend) >= COLOUR_SPEND_EUR).map(([id]) => id)
}
/** One row per colour of a product with €40+ and no sale in any of its sizes, not at Google and not in Shopify.
 *  colours = every variant id of the product → its colour ("" = none). One colour only: that is the whole product, which
 *  the draft rules judge. A sale whose colour isn't known could be of any colour, so then nothing is advised. */
export function wastedColours(rows: ProductRow[], title: string, colours: Record<string, string>, sold: Record<string, number>): ProductRow[] {
  const names = Array.from(new Set(Object.values(colours)))
  if (names.length < 2 || names.includes("") || Object.keys(sold).some((v) => sold[v] && !colours[v])) return []
  return names.flatMap((colour) => {
    const ids = Object.keys(colours).filter((v) => colours[v] === colour)
    const own = rows.filter((r) => ids.includes(variantOf(r.itemId))).sort((a, b) => b.spend30 - a.spend30)
    const sum = (f: (r: ProductRow) => number) => cents(own.reduce((n, r) => n + f(r), 0))
    const spend30 = sum((r) => r.spend30), clicks30 = sum((r) => r.clicks30), spend7 = sum((r) => r.spend7), spend14 = sum((r) => r.spend14)
    if (spend30 < COLOUR_SPEND_EUR || own.some((r) => r.conv30) || ids.some((v) => sold[v])) return []
    const id = own[0].itemId.slice(0, own[0].itemId.lastIndexOf("_") + 1)
    return [{
      itemId: own[0].itemId, productId: own[0].productId, title, colour, items: ids.map((v) => id + v),
      spend30, clicks30, conv30: 0, value30: 0, roas30: 0, cpc30: clicks30 ? spend30 / clicks30 : null,
      spend7, roas7: spend7 ? 0 : null, spend14, conv14: 0, roas14: spend14 ? 0 : null, spendLast3: sum((r) => r.spendLast3),
      shopifyUnits30: own[0].shopifyUnits30, reason: `€${spend30.toFixed(2)} on ${colour} in 30 days, 0 sales`,
    }]
  })
}

// The Exclude list for Product Actions (owner, 31 Dec 2026: "these all should be automatically be pushed to product
// actions"): one line per product with its colours. Never on old or half numbers: a list older than a day, or a store whose
// sales or exclusions weren't read, says so instead.
export interface ExcludeInput {
  store: string; product_id: string; title: string
  colours: { name: string; ids: string[]; spend: number; clicks: number }[] // ids = the Item IDs of all its sizes
  limit: number // COLOUR_SPEND_EUR
  from: string; to: string; read_at: string // which days, and when they were read from Google Ads
}
type Saved = { today: string; stores: StoreScaling[]; googleUnread?: string[]; salesUnread?: string[] }
const daysFrom = (d: string, n: number) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10)
const MAX_AGE_MS = 24 * 3600_000
export function excludeList(data: Saved | null, savedAt: string | null, now = Date.now()): { items: ExcludeInput[]; errors: string[] } {
  if (!data || !savedAt) return { items: [], errors: ["Google Ads Scaling has no numbers yet"] }
  if (now - Date.parse(savedAt) > MAX_AGE_MS) return { items: [], errors: [`the numbers are from ${savedAt.slice(0, 10)}, waiting for new ones`] }
  const items: ExcludeInput[] = []
  const errors = [...(data.googleUnread || []).map((s) => `Google Ads of ${s} not read`), ...(data.salesUnread || []).map((s) => `Shopify sales of ${s} not read`)]
  for (const s of data.stores) {
    // SOP 2-3: the test campaign and the first 4 days of the main campaign are left alone
    if (!s.exclude.length || !s.main || s.main.dayN <= LEARNING_DAYS) continue
    if (s.unmarked?.includes("Google Ads")) { errors.push(`what ${s.store} excludes already not read`); continue }
    const by = new Map<string, ExcludeInput>()
    for (const p of s.exclude) {
      const e = by.get(p.productId) || { store: s.store, product_id: p.productId, title: p.title, colours: [], limit: COLOUR_SPEND_EUR, from: daysFrom(data.today, -30), to: daysFrom(s.today, -1), read_at: savedAt }
      e.colours.push({ name: p.colour || "", ids: p.items || [], spend: p.spend30, clicks: p.clicks30 })
      by.set(p.productId, e)
    }
    items.push(...Array.from(by.values()))
  }
  return { items, errors }
}
