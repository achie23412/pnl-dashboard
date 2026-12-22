// Small pure rules behind the money pages (audit, 20 Dec 2026). No imports, so tests/finance-guards.test.mjs can load it.

// ROAS = sales ÷ ad spend, on every page and every report. Refunds are never taken off it: they are their own line and
// come off profit (owner, 22 Dec 2026: "never deduct it from the roas roas is roas and refunds is refunds"). The Profit &
// Loss page, the P&L picture for Kevin / OAK and Insights used (sales − refunds) ÷ ad spend, copied from the Ascend sheet.
export const roasOf = (sales: number, adSpend: number): number | null => (adSpend > 0 ? sales / adSpend : null)

// What the customer really paid for an order, before refunds (owner, 22 Dec 2026: "fix both"). Shopify's order total still
// holds an item that was added after checkout, never paid and taken off again: W&F #1274 counted €128.06, paid €64.35.
// Nothing received yet (payment still pending) keeps the order total, as before.
export const paidForOrder = (total: number, received: number | null | undefined): number => (Number(received) > 0 ? Number(received) : total)

export type CogsDay = { date: string; store: string; cogs: number }

// Daily COGS save (P&L, Cashflow, Real Results read daily_cogs). A store whose USAdrop orders couldn't be read has
// missing or too-low COGS in this run: its saved days stay as they are (no upsert, no cleanup) until a good run.
// The cleanup (a saved day missing from this run is removed) covers the ShipGoods stores and every store switched to
// USAdrop, so Helen Downey (USAdrop only) is cleaned too.
export function cogsSavePlan(cogs: CogsDay[], failed: Set<string>, shipgoodsStores: string[], switchedStores: string[]): { save: CogsDay[]; cleanup: string[] } {
  return {
    save: cogs.filter((c) => !failed.has(c.store)),
    cleanup: Array.from(new Set([...shipgoodsStores, ...switchedStores])).filter((s) => !failed.has(s)),
  }
}

// COGS Invoices tiles: USAdrop billed orders of the last 30 days (paid date, else order date), counted over every billed
// order. The list itself stops at 400 orders, and "above quote" was counted over all uploads ever.
export type BilledSummary = { orders: number; billed_usd: number; above_quote: number }
export function billedSummary(orders: { paid_date: string | null; order_date: string | null; billed_usd: number; status: string }[], since: string): BilledSummary {
  const recent = orders.filter((o) => (o.paid_date || o.order_date || "") >= since)
  return {
    orders: recent.length,
    billed_usd: Math.round(recent.reduce((s, o) => s + (Number(o.billed_usd) || 0), 0) * 100) / 100,
    above_quote: recent.filter((o) => o.status === "over").length,
  }
}

// The shop's own calendar day of a moment (Shopify's ianaTimezone), like the revenue in lib/shopify-direct.ts. A late
// evening US refund belongs to that evening's day, not the next UTC day.
export function shopDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso))
}
