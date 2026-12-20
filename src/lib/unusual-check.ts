// Unusual yesterday: the morning run (rules and texts: lib/unusual.ts). Runs with the coach report cron (runs 8 to 10,
// 09:42-09:54 Amsterdam, long after the night's data refresh), once a day: the first run that works records itself as
// automation "unusual" (sidebar Automations, to-do when it fails or doesn't run) and the later runs skip.
import { getServiceClient } from "@/lib/supabase"
import { recordRun } from "@/lib/cron-health"
import { dropStopped, storeLabel } from "@/lib/constants"
import { amsterdamToday } from "@/lib/todo-rules"
import { findUnusual, sameWeekdays, todoRow, type StoreData } from "@/lib/unusual"

export const UNUSUAL_JOB = "unusual"

const dayIn = (tz: string, iso: string) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso))
const dayBefore = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) - 86400000).toISOString().slice(0, 10)
const num = (v: unknown): number | undefined => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? undefined : Number(v))

// Reads yesterday and the same weekday of the 4 weeks before, and adds a To-do line for each number that is clearly off
export async function checkUnusual(today = amsterdamToday()) {
  const db = getServiceClient()
  const day = dayBefore(today)
  const dates = [day, ...sameWeekdays(day)]
  // One read per table, so a data refresh that clears and rewrites the orders at this moment can't give half a picture
  const [rev, ses, sp, times] = await Promise.all([
    db.from("daily_revenue").select("date,store,orders").in("date", dates).limit(5000),
    db.from("daily_sessions").select("date,store,sessions").in("date", dates).limit(5000),
    db.from("daily_spend").select("date,channel,store,spend").in("date", dates).limit(5000),
    db.from("sync_status").select("result").eq("key", "order-times").maybeSingle(),
  ])
  for (const q of [rev, ses, sp]) if (q.error) throw new Error(q.error.message)

  const stores = new Map<string, StoreData>()
  const get = (store: string) => {
    let s = stores.get(store)
    if (!s) stores.set(store, (s = { store, name: storeLabel(store), sessions: {}, orders: {}, spend: {} }))
    return s
  }
  for (const r of dropStopped(ses.data)) {
    const v = num(r.sessions)
    if (v !== undefined) get(r.store).sessions[r.date] = v
  }
  for (const r of dropStopped(rev.data)) {
    const v = num(r.orders)
    if (v !== undefined) get(r.store).orders[r.date] = v
  }
  for (const r of dropStopped(sp.data)) {
    const v = num(r.spend)
    if (v === undefined || !r.channel) continue
    const ch = (get(r.store).spend[r.channel] ||= {})
    ch[r.date] = (ch[r.date] || 0) + v // a store's accounts in one channel together
  }
  // A day without orders has no daily_revenue row. Yesterday counts as 0 orders only when the store's orders were read
  // (live Shopify sync, sync_status "order-times") after yesterday had ended in the store's own timezone; else missing.
  const read = ((times.data?.result as Record<string, { tz?: string; at?: string }> | null) || {})
  for (const s of Array.from(stores.values())) {
    const t = read[s.store]
    if (s.orders[day] === undefined && t?.tz && t.at && dayIn(t.tz, t.at) > day) s.orders[day] = 0
  }

  const found = findUnusual(day, Array.from(stores.values()))
  let added = 0
  for (const f of found) {
    // A line already there (same day, store and number) is a duplicate key: left as it is, ticked or not
    const { error } = await db.from("todos").insert(todoRow(f, today))
    if (!error) added++
  }
  return { day, stores: stores.size, found: found.length, added, lines: found.map((f) => f.title) }
}

// Once a day: skips when today's check already worked
export async function checkUnusualOnce(): Promise<Record<string, unknown>> {
  const today = amsterdamToday()
  const { data: last } = await getServiceClient().from("sync_status").select("ok,result").eq("key", `cron:${UNUSUAL_JOB}`).maybeSingle()
  const lastOk = (last?.result as { last_ok_at?: string } | null)?.last_ok_at
  if (lastOk && dayIn("Europe/Amsterdam", lastOk) === today) return { skipped: "already checked today" }
  try {
    const r = await checkUnusual(today)
    await recordRun(UNUSUAL_JOB, true, null, `${r.day}: ${r.found} unusual number${r.found === 1 ? "" : "s"}, ${r.added} new on the To-do`).catch(() => null)
    return r
  } catch (e) {
    const msg = (e instanceof Error ? e.message : String(e)).slice(0, 300)
    await recordRun(UNUSUAL_JOB, false, msg).catch(() => null)
    return { error: msg }
  }
}
