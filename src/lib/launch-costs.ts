// The 1688 look-ups behind the estimated COGS on Product Launch (server only; the rules are in launch-cost.ts). Every 10
// minutes (/api/cron/launch-costs) the products that wait to go live without a USAdrop quote are searched on 1688, a few at
// a time, and saved per product link in sync_status "launch-costs": the same product in another store isn't searched again.
// Reads 1688 and writes that one row; nothing in Shopify or Slack.
import { getServiceClient } from "./supabase"
import { linkKey, loadQuotes, quoteKey } from "./product-quotes"
import { findMatch } from "./links-1688"
import { bestSupplier, canEstimate } from "./launch-cost"
import { fresh, isMatch, type Found } from "./cheaper-rules"

const KEY = "launch-costs"
const RETRY_MS = 6 * 3_600_000 // a search that failed isn't tried again before this
const KEEP_MS = 60 * 86_400_000
const AT_ONCE = 3
const START_WITHIN_MS = 110_000 // one search takes at most ~165 s and the run may take 300 s
const LOOK_AT = 16

type Saved = { found?: Record<string, Found>; failed?: Record<string, { at: string; why: string }> }
async function read(): Promise<Saved> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KEY).maybeSingle()
  if (error) throw new Error(`Estimated COGS: ${error.message}`)
  return (data?.result || {}) as Saved
}
export const loadLaunchCosts = async (): Promise<Record<string, Found>> => (await read()).found || {}

type Row = { id: number; store: string; source_url: string | null; status: string; published_at: string | null; title: string | null; src_title: string | null; images: unknown }
export async function findLaunchCosts(): Promise<{ searched: number; matched: number; waiting: number; failed: string[]; error?: string }> {
  const t = Date.now(), db = getServiceClient()
  const rows: Row[] = []
  for (let from = 0; from < 10_000; from += 1000) {
    const { data, error } = await db.from("listing_jobs").select("id,store,source_url,status,published_at,title:after->>title,src_title:before->>title,images:before->images")
      .in("status", ["in_shopify", "approved"]).order("id", { ascending: false }).range(from, from + 999)
    if (error) throw new Error(`listing_jobs: ${error.message}`)
    rows.push(...((data || []) as unknown as Row[]))
    if ((data || []).length < 1000) break
  }
  const quoted = new Set((await loadQuotes()).filter((q) => q.status !== "waiting").map((q) => q.id))
  const s = await read()
  const failed = s.failed || {}
  const found = Object.fromEntries(Object.entries(s.found || {}).filter(([, f]) => t - Date.parse(f.on) < KEEP_MS))
  const todo = new Map<string, { key: string; title: string; images: string[] }>()
  // The Shopify drafts first: those are on the list to go live
  for (const j of rows.sort((a, b) => Number(b.status === "in_shopify") - Number(a.status === "in_shopify"))) {
    if (!j.source_url || j.published_at || !canEstimate(j.store) || quoted.has(quoteKey(j.store, j.source_url))) continue
    const key = linkKey(j.source_url), images = (Array.isArray(j.images) ? j.images : []).filter((x): x is string => typeof x === "string" && /^https:\/\//.test(x)).slice(0, 2)
    if (todo.has(key) || !images.length || (found[key] && fresh(found[key].on, t)) || (failed[key] && t - Date.parse(failed[key].at) < RETRY_MS)) continue
    todo.set(key, { key, title: j.title || j.src_title || "", images })
  }
  const list = Array.from(todo.values())
  if (!list.length) return { searched: 0, matched: 0, waiting: 0, failed: [] }
  if (!process.env.ANTHROPIC_API_KEY) return { searched: 0, matched: 0, waiting: list.length, failed: [], error: "Estimated COGS: ANTHROPIC_API_KEY is not set" }

  let at = 0, searched = 0, matched = 0, inARow = 0
  const why: string[] = []
  const worker = async () => {
    // Three failures in a row = AlphaShop or Claude can't be reached: stop, the next run tries the rest
    while (at < list.length && inARow < 3 && Date.now() - t < START_WITHIN_MS) {
      const p = list[at++]
      try {
        const f = await findMatch(p, bestSupplier, LOOK_AT)
        found[p.key] = f
        delete failed[p.key]
        searched++; inARow = 0
        if (isMatch(f)) matched++
      } catch (e) {
        const text = (e instanceof Error ? e.message : String(e)).slice(0, 200)
        failed[p.key] = { at: new Date().toISOString(), why: text }
        why.push(`${p.title}: ${text}`); inARow++
      }
      await save()
    }
  }
  // One save after the other, so an older one never lands last
  let last: Promise<void> = Promise.resolve()
  const save = () => (last = last.catch(() => undefined).then(async () => {
    const { error } = await db.from("sync_status").upsert({ key: KEY, ran_at: new Date().toISOString(), ok: inARow < 3, result: { found, failed } }, { onConflict: "key" })
    if (error) throw new Error(`Estimated COGS: ${error.message}`)
  }))
  await Promise.all(Array.from({ length: AT_ONCE }, worker))
  return { searched, matched, waiting: list.length - searched, failed: why, ...(inARow >= 3 ? { error: `Estimated COGS: 1688 couldn't be searched (${why[why.length - 1]})` } : {}) }
}
