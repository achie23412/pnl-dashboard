// Put-live reminder (owner, 17 Dec 2026: "a reminder that links to dashboard if we haven't done yet"; picked: to-do +
// sidebar, from 12:00 Amsterdam). Per store: how many new listings went live today, how many Shopify drafts made here are
// waiting (not "not in stock" at USAdrop), and the feed room left. A store is due when it has drafts waiting, fewer than
// 10 live today and feed room left, from 12:00 on. Approved listings without a Shopify draft count too (17 Dec 2026: C&C
// and S&A had 21 of those and 0 drafts, so the reminder stayed quiet): the hourly job makes their drafts.
import { getServiceClient } from "@/lib/supabase"
import { WORKFLOW_STORES } from "@/lib/listing-workflow"
import { loadQuotes, quoteKey } from "@/lib/product-quotes"
import { feedRoomToday, isGoogleStore } from "@/lib/gmc-health"

export const PUT_LIVE_PER_DAY = 10
export const REMIND_FROM_HOUR = 12

export type LaunchStatus = { store: string; liveToday: number; drafts: number; approved: number; feedLeft: number | null; due: boolean }

const amsDay = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
const amsHour = () => Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", hourCycle: "h23" }).format(new Date()))
function amsDayStart(): string {
  const d = amsDay()
  const off = new Intl.DateTimeFormat("en-US", { timeZone: "Europe/Amsterdam", timeZoneName: "shortOffset" })
    .formatToParts(new Date(`${d}T12:00:00Z`)).find((p) => p.type === "timeZoneName")?.value || "GMT+1"
  const m = off.match(/GMT([+-])(\d{1,2})/)
  return new Date(`${d}T00:00:00${m ? m[1] : "+"}${m ? m[2].padStart(2, "0") : "01"}:00`).toISOString()
}

export async function launchStatus(): Promise<LaunchStatus[]> {
  const db = getServiceClient()
  const [drafts, approved, live, quotes, rooms] = await Promise.all([
    db.from("listing_jobs").select("store,source_url").eq("status", "in_shopify").limit(5000),
    db.from("listing_jobs").select("store,source_url").eq("status", "approved").limit(5000),
    db.from("listing_jobs").select("store").gte("published_at", amsDayStart()).limit(5000),
    loadQuotes().catch(() => []),
    feedRoomToday().catch(() => null),
  ])
  if (drafts.error) throw new Error(`listing_jobs: ${drafts.error.message}`)
  const noStock = new Set(quotes.filter((q) => q.status === "no_stock" || q.in_stock === false).map((q) => q.id))
  const after = amsHour() >= REMIND_FROM_HOUR
  return WORKFLOW_STORES.map((store) => {
    const count = (rows: unknown) => ((rows || []) as { store: string; source_url: string }[]).filter((j) => j.store === store && !noStock.has(quoteKey(j.store, j.source_url))).length
    const n = count(drafts.data)
    const a = count(approved.data)
    const liveToday = ((live.data || []) as { store: string }[]).filter((j) => j.store === store).length
    const feedLeft = isGoogleStore(store) ? rooms?.[store]?.hardLeft ?? null : null
    return { store, liveToday, drafts: n, approved: a, feedLeft, due: after && n + a > 0 && liveToday < PUT_LIVE_PER_DAY && (feedLeft === null || feedLeft > 0) }
  })
}
