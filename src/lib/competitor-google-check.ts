// The Google ads check of the competitors (owner, 1 Jan 2027: "Build the check"). Server only. Runs inside the
// competitor-visits cron, in the hours the visits aren't read. Every store is checked once; nothing is ever removed here.
//
// Cost (TrendTrack, tested on 1 Jan 2027): a one-word address (bywalnutgrove.com) is found exactly in their Google ads
// library: 1 credit when it has ads, 0 when it hasn't. An address with a hyphen or a country in front also finds other
// stores' ads (margaret-robinson.com: 3,018, of which 14 theirs), so that one is asked as a store: 4 credits.
import { getServiceClient } from "@/lib/supabase"
import { checkOrder, withGoogleAds, CHECKED_MARK, type GoogleResult } from "@/lib/competitor-google"
import { hostOfStore } from "@/lib/competitor-rules"
import { googleLibrary, shopGoogleAds, hasTrendTrackKey, lookupShop, TrendTrackError } from "@/lib/trendtrack"

export const GOOGLE_CHECK_KEY = "competitor-google-ads"
// What the owner said yes to on 1 Jan 2027: "about 5,088 of your 11,903 TrendTrack credits". Per calendar month.
export const CREDIT_CAP = 5088
// Nothing left to check, or stopped (no credits, no access): every 6 hours instead of every 15 minutes, so the list isn't
// read for nothing. A newly added store waits that long at most.
const REST_MS = 6 * 3600_000

const BUSY = /is busy/

export type GoogleCheck = { ok: boolean; checked: number; left: number; month: string; spent: number; stopped?: string; errors: string[]; skipped?: true }
type Row = { id: number; domain: string; notes: string | null; trendtrack_id: string | null; status: string | null; last_full_month_visits: number | null }

// Stores without a dated line, in pages (the database gives at most 1,000 rows at a time)
async function waiting(): Promise<Row[]> {
  const out: Row[] = []
  for (const empty of [false, true]) {
    for (let from = 0; ; from += 1000) {
      const q = getServiceClient().from("competitors").select("id,domain,notes,trendtrack_id,status,last_full_month_visits")
      const { data, error } = await (empty ? q.is("notes", null) : q.not("notes", "ilike", `%${CHECKED_MARK}%`)).order("id", { ascending: true }).range(from, from + 999)
      if (error) throw new Error(`competitors: ${error.message}`)
      out.push(...((data || []) as Row[]))
      if (!data || data.length < 1000) break
    }
  }
  return out
    .filter((c) => hostOfStore(c.domain) && c.status !== "removed" && c.status !== "rejected" && checkOrder(c.notes) != null)
    .sort((a, b) => checkOrder(a.notes)! - checkOrder(b.notes)! || (b.last_full_month_visits ?? -1) - (a.last_full_month_visits ?? -1))
}

const oneWord = (host: string) => /^[a-z0-9]+\.(com?\.)?[a-z]+$/.test(host)

export async function googleAdsOfStore(domain: string, known: boolean, spend: (credits: number) => void): Promise<GoogleResult> {
  const host = hostOfStore(domain)!
  if (oneWord(host)) {
    const live = await googleLibrary(host, "active", spend)
    if (live && hostOfStore(live.domain) === host) return { state: "running", active: live.active }
    if (!live) {
      const ever = await googleLibrary(host, "all", spend)
      if (ever && hostOfStore(ever.domain) === host) return { state: "earlier", active: 0 }
      // No ads in their library says something only about a store TrendTrack follows
      if (!ever) return known || (await lookupShop(host)) ? { state: "none", active: 0 } : { state: "unknown", active: null }
    }
  }
  const shop = await shopGoogleAds(host, spend)
  if (!shop || shop.live == null) return { state: "unknown", active: null }
  return shop.live > 0 ? { state: "running", active: shop.live } : { state: shop.ever ? "earlier" : "none", active: 0 }
}

export async function checkCompetitorGoogleAds({ budgetMs = 45000 } = {}): Promise<GoogleCheck> {
  const started = Date.now()
  const day = new Date().toISOString().slice(0, 10)
  const month = day.slice(0, 7)
  const db = getServiceClient()
  const { data: last, error } = await db.from("sync_status").select("ran_at,result").eq("key", GOOGLE_CHECK_KEY).maybeSingle()
  if (error) throw new Error(`Google ads check: ${error.message}`) // without the month's count no credits are used
  const before = (last?.result || null) as GoogleCheck | null
  const resting = before?.month === month && (before.left === 0 || (!!before.stopped && !BUSY.test(before.stopped)))
  if (before && resting && last?.ran_at && started - Date.parse(last.ran_at) < REST_MS) return { ...before, checked: 0, skipped: true }
  const out: GoogleCheck = { ok: true, checked: 0, left: 0, month, spent: before?.month === month ? before.spent || 0 : 0, errors: [] }
  const todo = await waiting()
  if (!hasTrendTrackKey()) out.stopped = "TRENDTRACK_API_KEY is not set in Vercel"
  let i = 0, failed = 0
  const spend = (credits: number) => { out.spent += credits }
  // 2 at a time, like the visits: with 4, TrendTrack's rate limit stopped a run
  await Promise.all([0, 1].map(async () => {
    while (i < todo.length && !out.stopped && Date.now() - started < budgetMs) {
      // 10 = the most two stores at the same time can still cost (1 in the library + 4 for the store, each)
      if (out.spent + 10 > CREDIT_CAP) { out.stopped = `${CREDIT_CAP} TrendTrack credits used this month`; break }
      const c = todo[i++]
      try {
        const r = await googleAdsOfStore(c.domain, !!c.trendtrack_id, spend)
        const { error: e } = await db.from("competitors").update({ notes: withGoogleAds(c.notes, r, day) }).eq("id", c.id)
        if (e) throw new Error(e.message)
        out.checked++
      } catch (e) {
        failed++
        const status = e instanceof TrendTrackError ? e.status : 0
        if (status === 429) { out.stopped = "TrendTrack is busy, goes on by itself"; break }
        if (status === 401 || status === 402 || status === 403) { out.stopped = e instanceof Error ? e.message : String(e); break }
        if (out.errors.length < 10) out.errors.push(`${c.domain}: ${e instanceof Error ? e.message : String(e)}`)
        if (failed >= 10 && !out.checked) out.stopped = "10 stores in a row failed"
      }
    }
  }))
  out.left = todo.length - out.checked
  // A busy moment or a full month isn't a fault; nothing read at all is
  out.ok = out.checked > 0 || !(failed || out.stopped) || BUSY.test(out.stopped || "") || /credits used/.test(out.stopped || "")
  await db.from("sync_status").upsert({ key: GOOGLE_CHECK_KEY, ran_at: new Date().toISOString(), ok: out.ok, result: out }, { onConflict: "key" })
  return out
}
