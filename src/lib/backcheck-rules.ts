// The back-check rules: is one change really in the live Shopify product? Pure (no imports), so npm test can run them.
// Used by the read-back right after every change (src/lib/backcheck.ts) and the Product Actions back-check.
// Same values as SIZE_OPTION (size-format.ts) and MAX_OFF (sale-cap.ts); tests/backcheck-rules.test.mjs checks that.
export const SIZE_OPTION = /size|größe|maat|taille/i
export const MAX_OFF = 0.7
export const READ_BACK = "Read back from Shopify: "
// "Fix listing" (Google couldn't open the product page, the product is sent to Google again): a feed change, logged as
// kind "settings" because the feed_changes table allows no other kind, told apart by its reason (owner, 19 Dec 2026:
// "feed & change is not working", 4 applied in Walsh & Farley and the bar said 0)
export const RECRAWL_REASON = "Fix listing: "
export const isRecrawl = (c: { kind: string; reason?: string | null }) => c.kind === "settings" && (c.reason || "").startsWith(RECRAWL_REASON)

// A product type set from the title (owner, 23 Dec 2026: full batches) is kind "settings" too, told apart the same way
export const TYPE_REASON = "Product type: "
export const isTypeChange = (c: { kind: string; reason?: string | null }) => c.kind === "settings" && (c.reason || "").startsWith(TYPE_REASON)
// A colour or size the out-of-stock automation turned off or on (stock-auto-rules.ts writes these reasons)
export const isStockChange = (c: { kind: string; reason?: string | null }) => c.kind === "settings" && /^(?:Supplier out of stock|Back in stock at the supplier): /.test(c.reason || "")

export type Change = { store: string; product_id: string; title: string | null; kind: string; new_value: string | null; reason: string | null; applied_at: string | null; created_by?: string | null }
export type Live = { id: string; title: string; status: string; onlineStoreUrl: string | null; descriptionHtml: string | null; productType?: string | null; options: { name: string; values: string[] }[]; variants: { nodes: { price: string; compareAtPrice: string | null }[] } }
// notThere: Shopify doesn't show the change at all, so the Google feed didn't change
export type Verdict = { ok: boolean; problem: string | null; live: string; notThere?: boolean }

const num = (v: unknown) => Number(v) || 0
export const money = (n: number) => n.toFixed(2)
// Size labels put into the store's one format are logged as kind "title" (apply-items); a listing fix changes the real title
const isSizeLabels = (c: Pick<Change, "reason">) => /^size labels/i.test(c.reason || "")
// A draft that takes the product off the feed (an issue fix that only sold out some sizes is logged as "draft" too)
const takesOff = (c: Pick<Change, "kind" | "new_value">) => c.kind === "draft" && (!c.new_value || /^(draft|archived|deleted)$/i.test(c.new_value))

export function checkChange(c: Change, p: Live | null): Verdict {
  if (!p) return takesOff(c) ? { ok: true, problem: null, live: "deleted" } : { ok: false, problem: "product not found in Shopify", live: "-" }
  const vs = p.variants.nodes
  const prices = Array.from(new Set(vs.map((v) => money(num(v.price)))))
  const cmps = Array.from(new Set(vs.map((v) => (num(v.compareAtPrice) > 0 ? money(num(v.compareAtPrice)) : "none"))))
  const status = p.status.toLowerCase()
  if (c.kind === "price") {
    const want = money(num(c.new_value))
    const live = `${prices.join(" / ")}${cmps[0] !== "none" || cmps.length > 1 ? ` (compare-at ${cmps.join(" / ")})` : ""} · ${status}`
    if (prices.indexOf(want) < 0) return { ok: false, problem: `live price ${prices.join(" / ")}, expected ${want}`, live, notThere: true }
    if (prices.length > 1) return { ok: false, problem: `variants have different prices: ${prices.join(", ")}`, live }
    if (cmps.length > 1) return { ok: false, problem: `variants have different compare-ats: ${cmps.join(", ")}`, live }
    const c0 = num(cmps[0])
    if (c0 > 0 && c0 <= num(want) + 0.005) return { ok: false, problem: `compare-at ${money(c0)} is not above the price ${want}`, live }
    if (c0 > 0 && 1 - num(want) / c0 > MAX_OFF + 0.005) return { ok: false, problem: `${Math.round((1 - num(want) / c0) * 100)}% off, more than 70%`, live }
    return { ok: true, problem: null, live }
  }
  if (isTypeChange(c)) {
    const type = (p.productType || "").trim()
    if (type === (c.new_value || "").trim()) return { ok: true, problem: null, live: type }
    return { ok: false, problem: `product type is "${type || "empty"}", expected "${c.new_value}"`, live: type || "-", notThere: true }
  }
  if (c.kind === "title" && isSizeLabels(c)) {
    const o = p.options.find((x) => SIZE_OPTION.test(x.name))
    const want = (c.new_value || "").split(",").map((x) => x.trim()).filter(Boolean)
    const live = o ? o.values.join(", ") : "no size option"
    if (!o) return { ok: false, problem: "no size option", live }
    if (o.values.join("|") !== want.join("|")) return { ok: false, problem: `sizes are ${live}, expected ${want.join(", ")}`, live }
    return { ok: true, problem: null, live }
  }
  if (c.kind === "title") {
    if (!c.new_value || p.title === c.new_value) return { ok: true, problem: null, live: p.title }
    return { ok: false, problem: `title is "${p.title}", expected "${c.new_value}"`, live: p.title, notThere: true }
  }
  if (c.kind === "draft") {
    // Sold-out sizes were read back by the issue fix itself (Shopify's "available for sale")
    if (!takesOff(c)) return { ok: true, problem: null, live: `${status} · ${c.new_value}` }
    return status === "draft" || status === "archived" ? { ok: true, problem: null, live: status } : { ok: false, problem: `status is ${status}, expected draft`, live: status, notThere: true }
  }
  if (c.kind === "publish") {
    // Old duplicates (before 16 Dec 2026) were made as drafts on purpose; from now on an approved duplicate must be live
    if (/duplicate made \(draft\)$/i.test(c.reason || "")) return { ok: true, problem: null, live: `${status} (duplicate, made as draft)` }
    if (status !== "active") return { ok: false, problem: `status is ${status}, expected live`, live: status, notThere: true }
    if (!p.onlineStoreUrl) return { ok: false, problem: "active but not on the Online Store sales channel", live: status }
    return { ok: true, problem: null, live: status }
  }
  return { ok: true, problem: null, live: status }
}

// A clean title and description (AI listing text that was not read right shows up as "**", "Title:", "File Names")
export function listingProblem(p: Live): string | null {
  const t = p.title || ""
  const d = (p.descriptionHtml || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
  if (!/[a-z]{3}/i.test(t)) return `title is "${t}"`
  if (/\*\*|^title:/i.test(t)) return `title has leftover AI text: "${t}"`
  if (!d) return "description is empty"
  if (/\*\*/.test(d)) return "description has ** (leftover AI formatting)"
  if (/file names:|^title:|^description:/i.test(d)) return "description has leftover AI text (Title / Description / File Names)"
  return null
}
