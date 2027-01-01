// Put live on Product Launch as a server job (owner, 1 Jan 2027: "make it so i can leave this page"). Before, the page
// itself sent the products in groups of 5, so leaving it stopped the rest. This file: the run as it is saved and shown,
// without the database (tests/live-run.test.mjs). The server side is lib/live-run-server.ts.
export type LiveItem = {
  id: number; title: string; img?: string; price: number | null
  again?: boolean // it was live before and the owner ticked it by hand: the server asks for this
  state: "waiting" | "going" | "live" | "failed"; detail?: string
  tries: number // how many times it was started
}
export type LiveRun = { store: string; currency: string; items: LiveItem[]; finished: boolean; closed?: boolean; started_at: string; updated_at: string; save_id?: string }

export const LIVE_GROUP = 5 // products per call, as the page did: the list shows progress after each group
export const LIVE_TRIES = 2
// The run is saved right before and right after each call (at most 125 s): longer without news = its worker is gone
export const LIVE_STALL_MS = 180_000
// A run that stopped goes on by itself for 3 hours (the hourly job sees it at least twice); after that it ends, so
// products never go live at a moment nobody expects
export const LIVE_GIVE_UP_MS = 3 * 3_600_000
const KEEP_MS = 24 * 3_600_000 // the result stays on the page for a day, or until Close

export const stalledRun = (r: LiveRun, now: number) => !r.finished && now - Date.parse(r.updated_at) > LIVE_STALL_MS
export const tooOld = (r: LiveRun, now: number) => now - Date.parse(r.started_at) > LIVE_GIVE_UP_MS
export const showRun = (r: LiveRun, now: number) => !r.closed && (!r.finished || now - Date.parse(r.updated_at) < KEEP_MS)
export const countRun = (r: LiveRun) => ({
  ok: r.items.filter((x) => x.state === "live").length, bad: r.items.filter((x) => x.state === "failed").length, all: r.items.length,
})

// The next products to send: the ones not tried yet first, then what gets its second try
export function nextGroup(r: LiveRun): LiveItem[] {
  const open = r.items.filter((x) => x.state === "waiting" || x.state === "going")
  const fresh = open.filter((x) => !x.tries)
  return (fresh.length ? fresh : open).slice(0, LIVE_GROUP)
}

export type PublishResult = { id: number; ok: boolean; error?: string; on?: string[]; missing?: string[]; price?: { min: number; max: number } | null; expected?: number | null; fixed?: string }
const money = (n: number, currency: string) => new Intl.NumberFormat("en-GB", { style: "currency", currency }).format(n)
// Shopify or the connection was only busy: one more try by itself, the owner isn't there to click again. A real "no" (not
// in stock, 10 a day reached, the feed's 20% reached) isn't tried again
const BUSY = /Shopify (?:429|5\d\d)|THROTTLED|timeout|timed out|aborted|fetch failed|ECONN|Try again in a minute/i

// What the server said about a group, per product. error = no usable answer for the whole group
export function applyResults(r: LiveRun, ids: number[], res: PublishResult[] | { error: string }): LiveRun {
  const items = r.items.map((it): LiveItem => {
    if (!ids.includes(it.id)) return it
    const x = Array.isArray(res) ? res.find((y) => y.id === it.id) : null
    if (!x || !x.ok) {
      const why = x?.error || (Array.isArray(res) ? "the server said nothing about this product" : res.error)
      return (!x || BUSY.test(why)) && it.tries < LIVE_TRIES ? { ...it, state: "waiting", detail: `Tried again in a moment: ${why}` } : { ...it, state: "failed", detail: why }
    }
    if (x.error === "was already live") return { ...it, state: "live", detail: "was already live" }
    const p = x.price
    const off = p && x.expected != null && (Math.abs(p.min - x.expected) >= 0.005 || Math.abs(p.max - x.expected) >= 0.005)
    return {
      ...it, state: "live",
      detail: [
        `Active in Shopify, on ${x.on?.length ? x.on.length : "its"} channel${x.on?.length === 1 ? "" : "s"}`,
        x.missing?.length ? `NOT on: ${x.missing.join(", ")}` : "",
        x.fixed || "", // set just before it went live: USAdrop's price, sizes, product type
        p ? (off ? `price in Shopify ${money(p.min, r.currency)}${p.max !== p.min ? `-${money(p.max, r.currency)}` : ""} (expected ${money(x.expected!, r.currency)})` : `price ${money(p.min, r.currency)}`) : "",
      ].filter(Boolean).join(" · "),
    }
  })
  return { ...r, items }
}

// What is still open when a run ends early. Nothing is claimed: the list on the page is read from Shopify
export const endRun = (r: LiveRun, why: string): LiveRun => ({
  ...r, finished: true, items: r.items.map((x) => (x.state === "waiting" || x.state === "going" ? { ...x, state: "failed", detail: why } : x)),
})
