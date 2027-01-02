// Where a listing stands on its way to live. One rule for Product Launch, the 12:00 put-live reminder and Put live on
// the server, so their counts and checks always match. Pure, so npm test can run it (audit, 22 Dec 2026).
export type StepJob = {
  status: string
  price?: number | null
  published_at?: string | null
  notes?: string | null
  quote?: { status: string; sale: number | null } | null
  shop_price?: { min: number; max: number } | null
}
export type Step = "ready" | "price" | "no_stock" | "draft" | "check" | "writing" | "error" | "was_live"

// The Shopify sync writes this on a product that was live and is a draft in Shopify now
export const BACK_TO_DRAFT = "Back to draft in Shopify."
// Live before, a draft now: the owner drafted it by hand, or Product Actions did because it lost money. Never "ready to go
// live" by itself (owner, 14 Dec 2026: "if i manually put it in draft dont turn it live again"). The date it went live is
// the mark; older rows without that date have the sync's note.
export const wasLive = (j: Pick<StepJob, "status" | "published_at" | "notes">): boolean =>
  j.status === "in_shopify" && (!!j.published_at || String(j.notes || "").startsWith(BACK_TO_DRAFT))
// Done for Product Ideas and its planner: live now, or live before (owner, 2 Jan 2027: "go fix all")
export const everLive = (j: Pick<StepJob, "status" | "published_at" | "notes">): boolean => j.status === "published" || wasLive(j)
export const WAS_LIVE_REFUSED = "It was live before and was put back to draft. Tick it by hand on Product Launch (Was live before) to put it live again."
// Put live on the server: only when the request says this product was ticked by hand in its own group
export const mayGoLive = (j: Pick<StepJob, "status" | "published_at" | "notes"> & { id: number }, handTicked: unknown): boolean =>
  !wasLive(j) || (Array.isArray(handTicked) && handTicked.map(Number).includes(j.id))

// The price the Shopify draft really has (read from Shopify on every load); the dashboard's own copy only when Shopify
// couldn't be read
export const priceNow = (j: StepJob): number | null => j.shop_price?.min ?? j.price ?? null
// A draft made before USAdrop quoted it has the competitor-based price. Once quoted, the draft must have exactly the
// quote price (28-32% COGS, nearest 4.95/9.95) before it goes live (owner, 17 Dec 2026: "add a resync saleprice if we
// got the usadrop quote but only if they're still in draft" + "how can i see if they have price already corrected
// based on usadrop quote"). Any other price (also the old rounded-up quote price, or variants with different prices)
// = Resync sale price first, so "Ready to go live" means: the Shopify draft has the quote price.
// ratesUnread: the exchange rates couldn't be read, so no quote price is known. That is no reason to ask for a new price:
// the page says it couldn't check, and Put live checks the price again on the server.
export function needsPrice(j: StepJob, ratesUnread = false): boolean {
  const q = j.quote
  if (j.status !== "in_shopify" || q?.status !== "quoted") return false
  if (q.sale == null) return !ratesUnread
  const now = priceNow(j)
  if (now == null) return true
  if (j.shop_price && j.shop_price.max - j.shop_price.min >= 0.005) return true
  return Math.abs(now - q.sale) >= 0.005
}

export function stepOf(j: StepJob, ratesUnread = false): Step {
  if (wasLive(j)) return "was_live"
  if (j.status === "in_shopify") return j.quote?.status === "no_stock" ? "no_stock" : needsPrice(j, ratesUnread) ? "price" : "ready"
  if (j.status === "approved") return "draft"
  if (j.status === "error") return "error"
  if (j.status === "working") return "writing"
  return "check"
}

// The products ticked for today. By itself only the best of the ready ones (`good`), up to the day's free places; `own` =
// the owner changed the ticks. A product that was live before is only in it when the owner ticked it in its own group
// (`again`), also when it was ticked earlier as a new product. The owner's own ticks have no maximum, because ticked
// products can be deleted too (owner, 22 Dec 2026: "make a delete all button for what i select"); only the first `left` of
// them go live (the page and the server both stop there).
export function pickedIds(a: { ready: number[]; good: number[]; back: number[]; left: number; checked: boolean; own?: number[]; again?: number[] }): number[] {
  const again = (a.again || []).filter((id) => a.back.includes(id))
  if (a.own) return [...again, ...a.own.filter((id) => a.ready.includes(id))]
  return [...again, ...(a.checked ? a.good.slice(0, Math.max(0, a.left - again.length)) : [])]
}
