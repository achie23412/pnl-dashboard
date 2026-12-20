// Cmd+K search (owner, 20 Dec 2026): which pages, products and order fit what was typed, best first.
// Plain functions only (no React, no fetch), so tests/command-search.test.mjs runs them in Node.
//   - Pages: the sidebar's own list (NavBar), matched on the name first, then the section and its search words.
//   - Products: the product catalog the product pages already load (/api/product-catalog?store=all, saved on the
//     server for 15 minutes), so the search adds no Shopify calls.
//   - Order numbers (#1234 or 1234): "Find an order" on Supplier Chats, which looks the order up in every store.

export type PageEntry = { href: string; label: string; section: string; words?: string }
// spend: null = the store has no ad spend per product (Meta stores); a number = Google spend per product
export type ProductEntry = { store: string; name: string; id: string | null; spend: number | null; units: number }
export type HitKind = "order" | "page" | "product"
export type Hit = { kind: HitKind; key: string; title: string; hint: string; where?: string; href: string; tip: string; store?: string }
export type Group = { kind: HitKind; label: string; hits: Hit[] }
export type Can = { orders: boolean; products: boolean }

// A page that is already open gets told about a new address (same page, other tab or search) with this event.
export const OPEN_HERE_EVENT = "pnl-open-here"
// The menu's folded search icon and other buttons open the Cmd+K box with this event.
export const OPEN_SEARCH_EVENT = "pnl-open-search"

export const MAX_PAGES = 6
export const MAX_PRODUCTS = 6

// "Lumé" = "lume", "Price-Ladder" = "price ladder"
export const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
const wordsOf = (s: string) => fold(s).split(/[^a-z0-9]+/).filter(Boolean)

// The same order numbers the order lookup understands: 3 to 7 digits, with or without "#"
export const orderNumberOf = (q: string): string | null => q.trim().match(/^#?\s*(\d{3,7})$/)?.[1] || null

// A typed word fits a word of the name when it starts it; "refunds" also fits "refund"
const startsWord = (word: string, typed: string) =>
  word.startsWith(typed) || (typed.length > 3 && typed.endsWith("s") && word.startsWith(typed.slice(0, -1)))

// The letters in the same order, e.g. "prcldr" in "priceladder"
const inOrder = (typed: string, text: string) => {
  let i = 0
  for (const ch of text) if (ch === typed[i]) i++
  return i === typed.length
}

// Lower is better, null = no match:
// 0 the name itself, 1 the name starts with it, 2 every word starts a word of the name, 3 inside the name,
// 4 the section or the page's search words, 5 the letters in order ("prcldr").
export function pageScore(q: string, p: PageEntry): number | null {
  const typed = wordsOf(q)
  if (!typed.length) return null
  const name = wordsOf(p.label)
  const whole = typed.join(" ")
  const joined = name.join(" ")
  if (joined === whole || name.join("") === typed.join("")) return 0 // "todo" = "To-do"
  if (joined.startsWith(whole) || name.join("").startsWith(typed.join(""))) return 1
  if (typed.every((t) => name.some((w) => startsWord(w, t)))) return 2
  if (typed.every((t) => joined.includes(t))) return 3
  const more = wordsOf(`${p.section} ${p.words || ""} ${p.href}`)
  if (typed.every((t) => name.some((w) => startsWord(w, t)) || more.some((w) => startsWord(w, t)))) return 4
  if (typed.length === 1 && whole.length >= 3 && whole[0] === joined[0] && inOrder(whole, name.join(""))) return 5
  return null
}

// Best first; the same score keeps the sidebar's order
export function rankPages(q: string, pages: PageEntry[], max = MAX_PAGES): PageEntry[] {
  return pages
    .map((p, i) => ({ p, i, s: pageScore(q, p) }))
    .filter((x): x is { p: PageEntry; i: number; s: number } => x.s !== null)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .slice(0, max)
    .map((x) => x.p)
}

// 0 the name itself, 1 the name starts with it, 2 every word starts a word of the name ("puff jack" = Puffer Jacket),
// 3 every word (3+ letters) is inside the name ("coat" = Overcoat). null = no match.
export function productScore(q: string, name: string): number | null {
  const typed = wordsOf(q)
  if (!typed.length) return null
  const words = wordsOf(name)
  const whole = typed.join(" ")
  const joined = words.join(" ")
  if (joined === whole) return 0
  if (joined.startsWith(whole)) return 1
  if (typed.every((t) => words.some((w) => startsWord(w, t)))) return 2
  if (typed.every((t) => t.length >= 3 && joined.includes(t))) return 3
  return null
}

// Best match first, then the product that sold most (30 days), then A to Z
export function rankProducts(q: string, list: ProductEntry[], max = MAX_PRODUCTS): ProductEntry[] {
  return list
    .map((p) => ({ p, s: productScore(q, p.name) }))
    .filter((x): x is { p: ProductEntry; s: number } => x.s !== null)
    .sort((a, b) => a.s - b.s || b.p.units - a.p.units || a.p.name.localeCompare(b.p.name))
    .slice(0, max)
    .map((x) => x.p)
}

type CatalogRow = { product_name?: string; store?: string; product_ids?: string[]; ad_spend?: number | null; units_sold?: number }

// The catalog's rows → one entry per product per store. Rows without a real name ("Product 123": Google spend on a
// product whose title wasn't known) are left out: nobody searches for those.
export function productEntries(rows: CatalogRow[]): ProductEntry[] {
  const byKey = new Map<string, ProductEntry>()
  for (const r of rows || []) {
    const name = String(r.product_name || "").trim()
    const store = String(r.store || "")
    if (!name || !store || /^product \d+$/i.test(name)) continue
    const key = `${store}|${fold(name)}`
    const spend = typeof r.ad_spend === "number" ? r.ad_spend : null
    const cur = byKey.get(key)
    if (!cur) {
      byKey.set(key, { store, name, id: r.product_ids?.[0] ? String(r.product_ids[0]) : null, spend, units: Number(r.units_sold) || 0 })
      continue
    }
    cur.units += Number(r.units_sold) || 0
    if (spend !== null) cur.spend = (cur.spend || 0) + spend
    if (!cur.id && r.product_ids?.[0]) cur.id = String(r.product_ids[0])
  }
  return Array.from(byKey.values())
}

// Where a product is handled. Google stores (spend per product): Product Actions → ROAS trend with the product in its
// search box and its store picked. Stores without spend per product (Lumé) aren't on that tab: Product Actions →
// Numbers (that tab has no product filter).
export function productTarget(p: ProductEntry): { href: string; where: string } {
  if (p.spend !== null) {
    const qs = new URLSearchParams({ tab: "trend", q: p.name, store: p.store })
    return { href: `/product-actions?${qs.toString()}`, where: "ROAS trend" }
  }
  return { href: "/product-actions?tab=numbers", where: "Numbers" }
}

export function orderTarget(num: string): string {
  return `/supplier-chats?order=${encodeURIComponent(`#${num}`)}`
}

// Everything for one search, in the order it shows (the arrow keys follow this order)
export function buildResults(
  q: string,
  pages: PageEntry[],
  products: ProductEntry[],
  can: Can,
  storeName: (store: string) => string = (s) => s,
): Group[] {
  const text = q.trim()
  if (!text) return []
  const groups: Group[] = []
  const num = orderNumberOf(text)
  if (num && can.orders) {
    groups.push({
      kind: "order",
      label: "Order",
      hits: [{ kind: "order", key: `order:${num}`, title: `Order #${num}`, hint: "Supplier Chats", href: orderTarget(num), tip: `Find order #${num} in every store: store, supplier, Slack chat and its cases` }],
    })
  }
  const pageHits = rankPages(text, pages).map((p): Hit => ({
    kind: "page", key: `page:${p.href}`, title: p.label, hint: p.section, href: p.href, tip: `Open ${p.label}`,
  }))
  if (pageHits.length) groups.push({ kind: "page", label: "Pages", hits: pageHits })
  if (!num && can.products) {
    const productHits = rankProducts(text, products).map((p): Hit => {
      const t = productTarget(p)
      return {
        kind: "product", key: `product:${p.store}|${p.name}`, title: p.name, hint: storeName(p.store), where: t.where, href: t.href, store: p.store,
        tip: `${p.name} · ${storeName(p.store)} · opens Product Actions → ${t.where}`,
      }
    })
    if (productHits.length) groups.push({ kind: "product", label: "Products", hits: productHits })
  }
  return groups
}

// Should products be loaded for this search? Not for an order number or a single letter.
export const wantsProducts = (q: string) => q.trim().length >= 2 && !orderNumberOf(q)
