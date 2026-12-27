export const STORES = [
  "Overall",
  "LUMEGLASSES",
  "Walsh & Farley",
  "Carter & Collins",
  "Susan & Allen",
  "Helen Downey",
] as const

export type StoreName = (typeof STORES)[number]

// Stores that stopped trading → the first day they are hidden. Their numbers still count up to
// the day before (past months stay as they were); from this date on their rows are left out
// everywhere, and they're no longer in the store lists. Data in Supabase is not deleted.
export const STOPPED_STORES: Record<string, string> = {
  Blinky: "2026-11-26",
}

export function isHiddenRow(store?: string | null, date?: string | null): boolean {
  const from = store ? STOPPED_STORES[store] : undefined
  return !!from && (!date || String(date).slice(0, 10) >= from)
}

export function dropStopped<T extends { store?: string | null; date?: string | null }>(rows: T[] | null | undefined): T[] {
  return (rows || []).filter((r) => !isHiddenRow(r.store, r.date))
}

// Stopped stores that still have rows in these lists (a past period), to show them there
export function stoppedWithData(...lists: { store?: string | null }[][]): string[] {
  return Object.keys(STOPPED_STORES).filter((s) => lists.some((l) => l.some((r) => r.store === s)))
}

export const STORE_COLORS: Record<string, string> = {
  LUMEGLASSES: "#4E6AA7",
  Blinky: "#5B9EC7",
  "Walsh & Farley": "#4CA082",
  "Carter & Collins": "#8B6BB0",
  "Susan & Allen": "#D47B6A",
  "Helen Downey": "#C9A24D",
}

// The name to show. Shopify calls the Lumé store "LUMEGLASSES". "Helen Downey" was renamed to Maeve & Shelby
// (maeveandshelby.com, 26 Dec 2026): the old name stays the key in the code and the database, so all saved rows keep
// matching; only what people and shoppers read is the new name. Show a store with storeLabel, never the bare key.
export const storeLabel = (store: string | null | undefined): string => (store === "LUMEGLASSES" ? "Lumé" : store === "Helen Downey" ? "Maeve & Shelby" : store === "mhqm15-gi" ? "Eleanor Brighton" : store || "")

export const CHANNEL_COLORS: Record<string, string> = {
  Meta: "#4E6AA7",
  TikTok: "#E8456B",
  Google: "#34A853",
}

export const WINDSOR_ACCOUNT_MAP: Record<string, { channel: string; store: string }> = {
  LUMEGLASSES: { channel: "Meta", store: "LUMEGLASSES" },
  "Blinky 1": { channel: "Meta", store: "Blinky" },
  "Lumé_udxtx5": { channel: "TikTok", store: "LUMEGLASSES" },
  "Blinky ad acc": { channel: "TikTok", store: "Blinky" },
  "Carter & Collins": { channel: "Google", store: "Carter & Collins" },
  "Susan & Allen": { channel: "Google", store: "Susan & Allen" },
  "Walsh & Farley": { channel: "Google", store: "Walsh & Farley" },
  "Helen Downey": { channel: "Google", store: "Helen Downey" },
}

export const SHOPIFY_ACCOUNT_MAP: Record<string, string> = {
  "xq9pn7-dw.myshopify.com": "LUMEGLASSES",
  "ghvi5a-s0.myshopify.com": "Blinky",
  "qqs4yc-x4.myshopify.com": "Walsh & Farley",
  "96bchi-7v.myshopify.com": "Carter & Collins",
  "k8zygw-y0.myshopify.com": "Susan & Allen",
  "0cy1u0-zh.myshopify.com": "Helen Downey",
}

export const SHOPIFY_STORES: Record<string, { domain: string; envKey: string }> = {
  LUMEGLASSES: { domain: "xq9pn7-dw.myshopify.com", envKey: "SHOPIFY_TOKEN_LUMEGLASSES" },
  Blinky: { domain: "ghvi5a-s0.myshopify.com", envKey: "SHOPIFY_TOKEN_BLINKY" },
  "Walsh & Farley": { domain: "qqs4yc-x4.myshopify.com", envKey: "SHOPIFY_TOKEN_WALSH_FARLEY" },
  "Carter & Collins": { domain: "96bchi-7v.myshopify.com", envKey: "SHOPIFY_TOKEN_CARTER_COLLINS" },
  "Susan & Allen": { domain: "k8zygw-y0.myshopify.com", envKey: "SHOPIFY_TOKEN_SUSAN_ALLEN" },
  "Helen Downey": { domain: "0cy1u0-zh.myshopify.com", envKey: "SHOPIFY_TOKEN_HELEN_DOWNEY" },
}

export const SHIPGOODS_SHOP_MAP: Record<number, string> = {
  16918: "LUMEGLASSES",
  18132: "Blinky",
  18253: "Walsh & Farley",
  18254: "Carter & Collins",
  18255: "Susan & Allen",
}

// ShipGoods shops that aren't P&L stores: named on Supply Chain only, never counted in COGS
export const SHIPGOODS_OTHER_SHOPS: Record<number, string> = {
  17480: "Eleanor Brighton (not on P&L)", // mhqm15-gi, "SG_Keano4" in ShipGoods
}

// Owner, 12 Dec 2026: "never guess never use estimates only real facts and real numbers". There is no average COGS per
// order any more: a day or order without a real supplier cost (ShipGoods bill, USAdrop invoice or USAdrop price) counts
// as missing (EUR 0), never as a store average. Kept as an empty map so old call sites read 0.
export const AVG_COGS_PER_ORDER: Record<string, number> = {}

// Stores whose AVG_COGS_PER_ORDER is a placeholder, not their own average: show it as an estimate
export const AVG_COGS_IS_ESTIMATE: Record<string, boolean> = {
  "Helen Downey": true,
}

export const COGS_SHEET_ID = "1AIROoLY9Is6y4YI-c3I9kFkd4Clm5PymCy4leGR1fYQ"

// ShipGoods quotation sheet ("keano2-shipgoods-quotation-sheet", tab "Quotation"): one row per
// product link with the supplier's quoted price in USD (column I). This quote is the standard COGS
// for the Google stores; what ShipGoods bills is only used for items without a quote here.
export const SG_QUOTE_SHEET_ID = "1YO5CzUa1rdDcYQOrdKmLazhkQ_6Ve7jrYi_JD8dmckQ"
export const SG_QUOTE_SHEET_GID = "1035494221"

export const STORE_SHEET_TAB: Record<string, string> = {
  "Carter & Collins": "Launch Sheet - UK",
  "Susan & Allen": "Launch Sheet - US",
  "Walsh & Farley": "Launch Sheet - Irland",
  "Helen Downey": "Launch Sheet - AUSTRALIA",
  Blinky: "Launch Sheet - EUROPE",
}

// The time zone set in each Shopify shop: sales are counted on the shop's own day, so ad spend must use the same one.
// Susan & Allen's shop is on Mountain time (Shopify ianaTimezone). It said New York here until 22 Dec 2026, so two hours
// of ad spend a day landed on the day before (21 Dec: €365.75 instead of €380.21).
export const STORE_TIMEZONE: Record<string, string> = {
  LUMEGLASSES: "America/New_York",
  Blinky: "Europe/Amsterdam",
  "Walsh & Farley": "Europe/Dublin",
  "Carter & Collins": "Europe/London",
  "Susan & Allen": "America/Denver",
  "Helen Downey": "Australia/Sydney",
}

export const STORE_MARKET: Record<string, string> = {
  LUMEGLASSES: "US",
  Blinky: "NL/EU",
  "Walsh & Farley": "IE",
  "Carter & Collins": "UK",
  "Susan & Allen": "US",
  "Helen Downey": "AU",
}

// Fees follow the Ascend profit sheet (Setup tab): Google stores pay a 6% transaction
// fee on gross revenue and a 10% media buyer fee on ad spend. Meta stores: no media buyer.
export const TRANSACTION_FEE_RATE: Record<string, number> = {
  LUMEGLASSES: 0.029,
  Blinky: 0.029,
  "Walsh & Farley": 0.06,
  "Carter & Collins": 0.06,
  "Susan & Allen": 0.06,
  "Helen Downey": 0.06,
}

// Not used for profit any more: the media buyer fee now comes from Store Settings (with a start date).
export const MEDIA_BUYER_FEE_RATE: Record<string, number> = {
  LUMEGLASSES: 0,
  Blinky: 0,
  "Walsh & Farley": 0.1,
  "Carter & Collins": 0.1,
  "Susan & Allen": 0.1,
  "Helen Downey": 0.1,
}

// Break-even ROAS when profit = revenue − COGS − ad spend − media buyer fee − transaction fee:
// R(1 − cogs% − txn%) = A(1 + mb%)  →  BE ROAS = (1 + mb%) / (1 − cogs% − txn%)
export function breakEvenRoas(cogsRatio: number, txnRate: number, mediaBuyerRate: number): number {
  const margin = 1 - cogsRatio - txnRate
  return margin > 0 ? (1 + mediaBuyerRate) / margin : Infinity
}

export const DATE_PRESETS = [
  { label: "Today", value: "today" },
  { label: "Yesterday", value: "yesterday" },
  { label: "Last 7 days", value: "last_7d" },
  { label: "Last 14 days", value: "last_14d" },
  { label: "Last 30 days", value: "last_30d" },
  { label: "Last 90 days", value: "last_90d" },
  { label: "Last 12 months", value: "last_1y" },
  { label: "This month", value: "this_month" },
  { label: "Last month", value: "last_month" },
  { label: "All time", value: "all_time" },
] as const

// USAdrop takes over fulfilment for the Google stores from this order date (store's local day).
// Orders before it stay on ShipGoods. Change the list if a store switches later (or not at all).
// USAdrop switch: set per store on Store Settings (the first USAdrop order number), see src/lib/usadrop-switch.ts.
// Until then every order is ShipGoods.
// Google Sheet with the USAdrop quotes (product + shipping, USD). Share it as "anyone with the link
// can view". Columns: A Store · B Product link (…/products/<handle>) · C Variant (blank = all) · D Quote ($).
export const USADROP_QUOTE_SHEET_ID = ""
export const USADROP_QUOTE_SHEET_GID = "0"
