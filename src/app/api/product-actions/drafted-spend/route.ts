// GET → products that are drafts (or archived) in Shopify but still got Google Shopping spend after the day they went
// off, last 7 days, per Google store (src/lib/drafted-spend.ts). Read only. Spend in EUR (all ad accounts bill in EUR).
import { NextResponse } from "next/server"
import { unstable_cache } from "next/cache"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { amsterdamDay, addDays, GMC_STORES } from "@/lib/gmc-health"
import { googleAdsDirectConfigured, fetchGoogleProductRowsDirect, googleFailText, type GoogleAccountFail } from "@/lib/google-ads-direct"
import { WINDSOR_ACCOUNT_MAP, STORE_TIMEZONE } from "@/lib/constants"
import { draftedSpend, type OffProduct, type SpendRow } from "@/lib/drafted-spend"

export const dynamic = "force-dynamic"
export const maxDuration = 60
const DAYS = 7

async function build(from: string, to: string) {
  const failed: GoogleAccountFail[] = []
  const [raw, off] = await Promise.all([
    fetchGoogleProductRowsDirect(from, to, failed),
    selectAll<{ store: string; product_id: string; title: string | null; status: string; status_changed_at: string | null }>(getServiceClient(), "feed_snapshot",
      "store,product_id,title,status,status_changed_at", (q) => q.in("status", ["draft", "archived"]).in("store", GMC_STORES), "product_id"),
  ])
  const rows: SpendRow[] = []
  for (const r of raw) {
    const store = WINDSOR_ACCOUNT_MAP[String(r.account_name)]?.store
    const pid = String(r.product_item_id || "").match(/^shopify_[a-z]+_(\d+)_/i)?.[1]
    if (!store || !pid) continue
    rows.push({ date: String(r.date), store, pid, tz: String(r.ad_tz || STORE_TIMEZONE[store] || "Europe/Amsterdam"), title: r.product_title ? String(r.product_title).split(" – ")[0] : null,
      spend: Number(r.spend) || 0, clicks: Number(r.clicks) || 0, conversions: Number(r.conversions) || 0 })
  }
  const list = draftedSpend(off.map((o): OffProduct => ({ store: o.store, pid: o.product_id, title: o.title, status: o.status, since: o.status_changed_at })), rows)
  // A store Google refused isn't "no spend on drafts" (audit, 22 Dec 2026): named in `note` next to the other stores' list,
  // or as the error when there is no list (the panel hides itself then)
  const note = failed.map(googleFailText).join("; ")
  return { from, to, checked_at: new Date().toISOString(), total: Math.round(list.reduce((a, p) => a + p.spend, 0) * 100) / 100, products: list, ...(note ? (list.length ? { note } : { error: note }) : {}) }
}

export async function GET() {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  if (!(await googleAdsDirectConfigured().catch(() => false))) return NextResponse.json({ error: "Google Ads isn't connected, so Google's spend per product can't be read", products: [] })
  const to = amsterdamDay(), from = addDays(to, -(DAYS - 1))
  try {
    // Read again once an hour at most (was 15 minutes; 18 Dec 2026: Google's daily limit on reads)
    const bucket = Math.floor(Date.now() / 3_600_000)
    return NextResponse.json(await unstable_cache(() => build(from, to), [`drafted-spend-v2-${to}-${bucket}`], { revalidate: 3600 })())
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e), products: [] }, { status: 200 })
  }
}
