// Small pure rules behind the supplier cost pages (audit, 22 Dec 2026). No imports, so the tests can load it.

// The database says a column isn't there yet (its .sql not run). Any other error is a failed read.
export const isMissingColumn = (e: { code?: string | null; message?: string | null }) =>
  e.code === "42703" || /column .* does not exist/i.test(e.message || "")

// USAdrop invoice rows → one list of row numbers per order. W&F, C&C and Helen Downey all use 4-digit order numbers, so
// the same number can be two stores' orders: the ship-to country (else the address itself) keeps them apart. A row
// without an address belongs to the last order with that number.
export function groupInvoiceRows(rows: { order: string; address: string; market: string | null }[]): { order: string; rows: number[] }[] {
  const byNumber = new Map<string, { order: string; to: string; rows: number[] }[]>()
  const out: { order: string; to: string; rows: number[] }[] = []
  rows.forEach((r, i) => {
    if (!r.order) return // the "Total amount" row and empty rows
    const same = byNumber.get(r.order) || []
    const to = r.market || r.address.trim().toLowerCase()
    let g = to ? same.find((x) => x.to === to) || same.find((x) => !x.to) : same[same.length - 1]
    if (!g) { g = { order: r.order, to, rows: [] }; same.push(g); out.push(g); byNumber.set(r.order, same) }
    if (!g.to) g.to = to
    g.rows.push(i)
  })
  return out.map(({ order, rows: list }) => ({ order, rows: list }))
}

// Is this invoice credit saved already? Same file, order, kind and store (a credit saved without a store counts for any)
export const creditSaved = (saved: { file: string; order: string; kind: string; store: string | null }[], file: string, c: { order: string; kind: string; store: string | null }) =>
  saved.some((s) => s.file === file.slice(0, 200) && s.order === c.order && s.kind === c.kind && (!s.store || !c.store || s.store === c.store))

// Units of an order line USAdrop has to buy: what is left on the order, or what is in a fulfilment when that is more (an
// item sent back after shipping was bought). Shopify's `quantity` still counts units taken off before shipping, so
// W&F #1274 kept the cost of an item that was never sent. No currentQuantity in the answer: `quantity`, as before.
export const unitsToBuy = (ordered: number, current: number | null | undefined, inFulfilment = 0): number =>
  current == null ? ordered : Math.min(ordered, Math.max(current, inFulfilment))

export type ShopFulfilment = { status?: string | null; fulfillmentLineItems: { nodes: { quantity: number; lineItem: { id: string } | null }[] } }
export function unitsInFulfilment(list: ShopFulfilment[]): Map<string, number> {
  const out = new Map<string, number>()
  for (const f of list) {
    if (/CANCELLED|FAILURE|ERROR/i.test(f.status || "")) continue
    for (const l of f.fulfillmentLineItems.nodes) if (l.lineItem) out.set(l.lineItem.id, (out.get(l.lineItem.id) || 0) + (Number(l.quantity) || 0))
  }
  return out
}

// A "cost too high" case closes only when its price could really be checked this run. unread = stores whose products,
// orders or exchange rate couldn't be read. A failed read used to close it with "cost share now 32% or less".
export type CostRead = { usadropOk: boolean; pricesOk: boolean; ratesOk: boolean; shipgoodsOk: boolean; unread: Set<string> }
export function costCaseChecked(c: { supplier: string; store: string | null; mode?: string }, read: CostRead): boolean {
  if (c.supplier === "shipgoods") return read.shipgoodsOk
  if (c.store && read.unread.has(c.store)) return false
  return c.mode === "shipgoods" ? read.pricesOk && read.ratesOk : read.usadropOk && read.pricesOk
}

// Was this invoice, order or quote dated on or after the day its price was agreed? An older one was billed at the price
// of that time: nothing to ask back. No date = unknown = not asked back. A full time stamp is compared to the second.
export function afterAgreed(agreedAt: string | null | undefined, date: string | null | undefined): boolean {
  if (!agreedAt || !date) return false
  return date.length > 10 ? Date.parse(date) >= Date.parse(agreedAt) : date >= agreedAt.slice(0, 10)
}

// Cashflow: stores whose orders came from neither Shopify nor Windsor. Their sales are missing from "money in", which is
// not the same as no sales. A stopped store (Blinky) never counts, else its dead login would always be on the list.
export const unreadStores = (failed: string[], filled: string[], storeOf: Record<string, string>, stopped: Record<string, unknown>): string[] =>
  failed.filter((a) => !filled.includes(a)).map((a) => storeOf[a] || a).filter((s) => !(s in stopped))

// ShipGoods bill rows: an order charge is a cost. Any other row (row_type "refund") is money that comes back when its
// amount is above 0, so it counts with a minus and never as units or as a quote check. A charge is always a cost.
export const isOrderCharge = (rowType: string | null | undefined) => !rowType || rowType === "order_charge"
export const chargedUsd = (amount: number | null | undefined, rowType: string | null | undefined): number =>
  isOrderCharge(rowType) ? Math.abs(Number(amount) || 0) : 0 - (Number(amount) || 0)

// What ShipGoods charged for one order (Home, Daily Report): a refunded order counts what is left, also $0. Without a
// refund row a bill of $0 isn't a price yet, so the order's own price counts, as before.
export const orderCost = (billed: number | undefined, refunded: boolean, price: number | null): number | null =>
  billed != null && (billed > 0 || refunded) ? billed : price

// Supplier Costs' saved copy: 70 minutes when everything was read, 10 minutes when a store or the prices weren't
export const copyLifeMs = (errors: unknown): number => (Array.isArray(errors) && errors.length ? 10 : 70) * 60_000

// A store that couldn't be read keeps its lines from the last good copy (at most 24 hours old), instead of missing
// products or "no USAdrop price". unread = store → when the shown lines were read, null = no older lines to show.
export type LastCopy<P> = { products?: P[]; generated_at?: string; usadrop_errors?: string[]; usadrop_unread?: Record<string, string | null> }
export function keepUnreadStores<P extends { store: string }>(products: P[], failed: string[], last: LastCopy<P> | null, now: number): { products: P[]; unread: Record<string, string | null> } {
  const unread: Record<string, string | null> = {}
  const old = last?.products || []
  for (const s of failed) {
    // Was the store unread in that copy too? Then its lines are as old as that copy says, not as old as the copy.
    // A copy with errors from before this fix doesn't say which store it missed: not used.
    const was = last?.usadrop_unread ? last.usadrop_unread[s] : last?.usadrop_errors?.length ? null : undefined
    const at = was === undefined ? last?.generated_at : was
    unread[s] = at && now - Date.parse(at) < 24 * 3600_000 && old.some((p) => p.store === s) ? at : null
  }
  return { products: [...products.filter((p) => !unread[p.store]), ...old.filter((p) => unread[p.store])], unread }
}

// Supplier Cases: why the prices behind the overcharged products are missing, null = they were read. A failed read used to
// look like "nobody charges too much" (31 Dec 2026)
export const pricesUnread = (ok: boolean, status: number, data: { products?: unknown; error?: string } | null): string | null =>
  ok && Array.isArray(data?.products) ? null : data?.error || (ok ? "no products in the answer" : `HTTP ${status}`)

// Live reload of a list that reads every live product from Shopify (Ready for Quotation, Supplier Costs' price status):
// when you come back to the tab and after a data sync, not on every 3-minute tick or every single save. A save of that
// list reloads it by itself, so each typed quote read all stores twice (audit, 22 Dec 2026)
export const reloadHeavy = (reason: string) => reason !== "tick" && reason !== "change"
