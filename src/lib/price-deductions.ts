// Price Deductions: shared settings (page + server). Units per product from ShipGoods (last 30 days);
// at 20 units ask the supplier for a volume price (tier 1), at 60 a better one (tier 2).
export const PRICE_TIERS = [20, 60] // units per 30 days (Supplier Costs uses 20 as "request volume discount")
export const PRICE_REPLY_HOURS = 48 // same as the pinned post in #price-deductions
export const PRICE_CHANNEL_SHIPGOODS = "C0CQDM4V7JP" // SHIPGOODS → #price-deductions
export const PRICE_CHANNEL_USADROP = "C0CQQG3LPJ7" // USADROP → #usadrop-price-deductions (after the supplier switch)

export const tierOf = (qty: number) => (qty >= PRICE_TIERS[1] ? 2 : qty >= PRICE_TIERS[0] ? 1 : 0)

// What the Slack job stores in cs_product_flags.data for kind "price" (the page adds qty30/avg_cost/tier/agreed_price)
export type PriceData = {
  qty30?: number; avg_cost?: number; tier?: number; agreed_price?: number
  product_id?: string; asked_tier?: number; slack_channel?: string; slack_ts?: string; requested_at?: string
  replies?: number; last_reply?: string | null; last_reply_at?: string | null; reminders?: number; last_reminder_at?: string
  offered_old?: number | null; offered_new?: number | null; offered_by?: string | null; valid_from?: string | null; done_by?: "slack" | "page"
}

// Supplier's reply in the thread: "Old price | New price | Valid from" (the pinned format; the old 4-part one still works).
// Reads the first line with a "|" and a new price; "$12.50", "12,50" and "USD 12.5" all work.
export function parsePriceReply(text: string): { old: number | null; next: number; supplier: string | null; validFrom: string | null } | null {
  const num = (s: string | undefined) => {
    const m = String(s || "").replace(/,/g, ".").match(/\d+(?:\.\d+)?/)
    return m ? Number(m[0]) : null
  }
  for (const line of text.split(/\n/)) {
    if (!line.includes("|")) continue
    const parts = line.split("|").map((x) => x.replace(/[*_`]/g, "").trim())
    if (parts.length < 2 || /old\s*price/i.test(parts[0])) continue // skip the header line if they copied it
    const next = num(parts[1])
    if (next == null || !(next > 0)) continue
    // Pinned format (13 Dec 2026): "Old price | New price | Valid from" (3 parts). The old 4-part format with the supplier's
    // name in the 3rd place still works.
    if (parts.length === 3) return { old: num(parts[0]), next, supplier: null, validFrom: parts[2] || null }
    return { old: num(parts[0]), next, supplier: parts[2] || null, validFrom: parts[3] || null }
  }
  return null
}
