// How many orders have no supplier cost yet, per "store|date" (audit, 22 Dec 2026). They count €0 (owner, 12 Dec 2026:
// never estimate COGS), so profit is too high until the cost is in and the page has to say so.
// Same count as the Daily Report: ShipGoods orders without a bill (estOrders, lib/cogs-estimate.ts), USAdrop orders
// without a quote or invoice (unpaid), and every order of a day with no supplier row and no saved COGS.
export function missingCogs(p: {
  ordersAt: Map<string, number> // Shopify orders per "store|date"
  supplier: Map<string, { estOrders: number }> // days the supplier answered for
  unpaid: { store: string; date: string; unpaid?: number }[] // the /api/order-cogs rows
  savedDays: Set<string> // "store|date" with a saved daily_cogs row
  from: string
  to: string
}): Map<string, number> {
  const unpaidAt = new Map<string, number>()
  for (const r of p.unpaid) if (r.unpaid) unpaidAt.set(`${r.store}|${r.date}`, (unpaidAt.get(`${r.store}|${r.date}`) || 0) + r.unpaid)
  const out = new Map<string, number>()
  for (const k of Array.from(new Set([...Array.from(p.ordersAt.keys()), ...Array.from(p.supplier.keys())]))) {
    const date = k.slice(k.lastIndexOf("|") + 1)
    if (date < p.from || date > p.to) continue
    const sup = p.supplier.get(k)
    const n = sup ? sup.estOrders + (unpaidAt.get(k) || 0) : p.savedDays.has(k) ? 0 : p.ordersAt.get(k) || 0
    if (n > 0) out.set(k, n)
  }
  return out
}

// Those counts added up per store
export function missingPerStore(missing: Map<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  missing.forEach((n, k) => { const s = k.slice(0, k.lastIndexOf("|")); out[s] = (out[s] || 0) + n })
  return out
}
