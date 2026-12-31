// Product Ideas: an idea's product link is checked live before it goes into a batch or to the Product Importer
// (owner, 17 Dec 2026: "why did you choose these two if they're unavailable … make product ideas bulletproof").
// The daily scan reads each competitor's newest 60 products and 30 best sellers, so a product that drops out of that
// window can't be told apart from one the competitor deleted (monvaline.com's loafers were last seen 7 Dec and were
// still an idea on 17 Dec). Only the product page itself says whether it's still there.
// - linksOf: the idea's links, the chosen one first, then its strong competitors' bestsellers, best first (owner, 22 Dec
//   2026: never a small store's product instead). An idea from before that rule: the most recently seen first
// - checkIdeaLinks: the first live link per idea; an idea whose every link is gone is set to Rejected with the reason
//   (it comes back by itself when 2+ more competitors list it: shouldResurface in opportunity-db.ts)
import { getServiceClient } from "@/lib/supabase"
import { checkProductLink, type LinkState } from "@/lib/listing-workflow"
import { setStatus } from "@/lib/opportunity-db"
import type { OppStatus } from "@/lib/opportunity-engine"

type Ev = { url?: string | null; price?: number | null; currency?: string | null; currency_assumed?: boolean; last_seen?: string | null; bestseller_rank?: number | null; visits?: number }
type IdeaRow = { id: number; status: OppStatus; title: string; source_url: string | null; evidence: Ev[] | null }
export type LinkCheck = { domain: string; state: LinkState; status: number }
export type IdeaLink = { id: number; title: string; state: "live" | "gone" | "unknown"; url: string | null; checked: LinkCheck[]; rejected?: boolean; price?: { amount: number; currency: string } | null }

export const normLink = (u: string | null | undefined) => (u || "").trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")
const hostOf = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return u } }

const MAX_LINKS = 6 // links tried per idea (most ideas are live on the first)
// Ideas whose status may be set to Rejected when every link is gone (not Saved, and nothing already in the importer)
const REJECTABLE: OppStatus[] = ["new", "under_review", "approved", "failed"]

export function linksOf(o: { source_url: string | null; evidence: Ev[] | null }): string[] {
  const all = (o.evidence || []).filter((e) => e?.url)
  const strong = all.filter((e) => e.visits != null)
  const ev = strong.length ? strong : all.slice().sort((a, b) => String(b.last_seen || "").localeCompare(String(a.last_seen || "")) || (a.bestseller_rank ?? 999) - (b.bestseller_rank ?? 999))
  const seen = new Set<string>()
  const out: string[] = []
  for (const u of [o.source_url, ...ev.map((e) => e.url)]) {
    if (!u) continue
    const k = normLink(u)
    if (seen.has(k)) continue
    seen.add(k)
    out.push(u)
  }
  return out
}

// Try the links in order until one is live. Gone = every link tried answered 404/410 or its store is closed, and there
// were no more links. Unknown = a store didn't answer clearly: its link is kept (the importer tries again).
export async function firstLiveLink(urls: string[]): Promise<{ state: IdeaLink["state"]; url: string | null; checked: LinkCheck[] }> {
  const checked: LinkCheck[] = []
  let unknownUrl: string | null = null
  for (const url of urls.slice(0, MAX_LINKS)) {
    const r = await checkProductLink(url)
    checked.push({ domain: hostOf(url), state: r.state, status: r.status })
    if (r.state === "live") return { state: "live", url, checked }
    if (r.state === "unknown" && !unknownUrl) unknownUrl = url
  }
  if (!unknownUrl && urls.length > MAX_LINKS) unknownUrl = urls[MAX_LINKS]
  return unknownUrl ? { state: "unknown", url: unknownUrl, checked } : { state: "gone", url: null, checked }
}

export const goneReason = (checked: LinkCheck[]) =>
  checked.map((c) => `${c.domain} (${c.state === "closed" ? "store closed" : c.status || "no answer"})`).join(", ") || "no product link"

export async function checkIdeaLinks(ids: number[], opts: { reject?: boolean; budgetMs?: number } = {}): Promise<IdeaLink[]> {
  const db = getServiceClient()
  const rows: IdeaRow[] = []
  const uniq = Array.from(new Set(ids.map(Number).filter((n) => n > 0)))
  for (let i = 0; i < uniq.length; i += 200) {
    const { data, error } = await db.from("opportunities").select("id,status,title,source_url,evidence").in("id", uniq.slice(i, i + 200))
    if (error) throw new Error(error.message)
    rows.push(...((data || []) as IdeaRow[]))
  }
  const started = Date.now()
  const budget = opts.budgetMs ?? 90000
  const day = new Date().toISOString().slice(0, 10)
  const out: IdeaLink[] = []
  let next = 0
  const worker = async () => {
    while (next < rows.length) {
      const o = rows[next++]
      const urls = linksOf(o)
      // Out of time: not checked, so not gone (the importer checks it again)
      if (Date.now() - started > budget) { out.push({ id: o.id, title: o.title, state: urls.length ? "unknown" : "gone", url: urls[0] || null, checked: [] }); continue }
      const r = urls.length ? await firstLiveLink(urls) : { state: "gone" as const, url: null, checked: [] }
      // Its price there, from the last competitor scan; a currency the scan only assumed is no price
      const ev = r.url ? (o.evidence || []).find((e) => normLink(e.url) === normLink(r.url)) : null
      const item: IdeaLink = { id: o.id, title: o.title, ...r, price: ev && Number(ev.price) > 0 && ev.currency && !ev.currency_assumed ? { amount: Number(ev.price), currency: ev.currency } : null }
      if (r.state === "gone" && opts.reject !== false && REJECTABLE.includes(o.status)) {
        try {
          await setStatus(db, o.id, "rejected", `Gone: every product link is offline (checked ${day}): ${goneReason(r.checked)}.`, {}, [o.status])
          item.rejected = true
        } catch { /* its status changed meanwhile */ }
      }
      out.push(item)
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, rows.length) }, worker))
  return out
}
