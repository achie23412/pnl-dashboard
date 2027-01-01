// The server side of Put live (lib/live-run.ts): one saved run per store in sync_status ("live-run:<store>"), done by a
// worker that calls the same publish step the page called (api/listing-workflow, publish_batch), so every check stays as it
// was: Shopify draft, in stock, the quote price first, 10 a day, the feed's 20% max, read back from Shopify.
// Every save only goes through when nobody else saved in between: two workers can never do the same run.
import { getServiceClient } from "@/lib/supabase"
import { applyResults, endRun, nextGroup, stalledRun, tooOld, LIVE_TRIES, type LiveRun, type PublishResult } from "@/lib/live-run"

const PREFIX = "live-run:"
const CALL_MS = 125_000 // publish_batch itself stops at 120 s
const WORK_MS = 140_000 // no new group after this: the worker has 300 s in all, the next worker does the rest
const TRY_AGAIN_MS = 15_000
const said = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200)

export async function readRuns(store?: string): Promise<LiveRun[]> {
  const q = getServiceClient().from("sync_status").select("key,result")
  const { data, error } = await (store ? q.eq("key", PREFIX + store) : q.like("key", `${PREFIX}%`))
  if (error) throw new Error(`Put live couldn't be read: ${error.message}`)
  return ((data || []) as { result: LiveRun | null }[]).map((x) => x.result).filter((x): x is LiveRun => !!x?.items)
}

// The saved run, or null when someone else changed it since `prev` was read. Throws when the database doesn't answer
export async function saveRun(next: LiveRun, prev: LiveRun | null): Promise<LiveRun | null> {
  const db = getServiceClient(), key = PREFIX + next.store
  // Always a later time than the one it replaces: the time is what tells two savers apart
  const at = new Date(Math.max(Date.now(), prev ? Date.parse(prev.updated_at) + 1 : 0)).toISOString()
  const run: LiveRun = { ...next, updated_at: at, save_id: crypto.randomUUID() }
  const row = { ran_at: at, ok: !run.items.some((x) => x.state === "failed"), result: run }
  if (!prev) {
    const { error } = await db.from("sync_status").insert({ key, ...row })
    if (!error) return run
    if (/duplicate|unique/i.test(error.message)) return null
    throw new Error(`Put live couldn't be saved: ${error.message}`)
  }
  const go = () => db.from("sync_status").update(row).eq("key", key).eq("ran_at", prev.updated_at).select("key")
  let { data, error } = await go()
  if (error) { await new Promise((r) => setTimeout(r, 1500)); ({ data, error } = await go()) }
  if (error) throw new Error(`Put live couldn't be saved: ${error.message}`)
  if (data?.length) return run
  // The first try may have been saved although its answer got lost
  return (await readRuns(next.store))[0]?.save_id === run.save_id ? run : null
}

// Starts a worker without waiting for it (the call is received, then we let go)
export function kickLive(origin: string, store: string) {
  return fetch(`${origin}/api/listing-workflow/live?store=${encodeURIComponent(store)}`, {
    method: "PUT", headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, cache: "no-store", signal: AbortSignal.timeout(2500),
  }).then(() => undefined, () => undefined)
}

async function publish(origin: string, ids: number[], again: number[]): Promise<PublishResult[] | { error: string }> {
  try {
    const r = await fetch(`${origin}/api/listing-workflow`, {
      method: "PATCH", headers: { authorization: `Bearer ${process.env.CRON_SECRET}`, "Content-Type": "application/json" }, cache: "no-store",
      body: JSON.stringify({ action: "publish_batch", ids, again }), signal: AbortSignal.timeout(CALL_MS),
    })
    const j = await r.json().catch(() => null) as { results?: PublishResult[]; error?: string } | null
    return Array.isArray(j?.results) ? j!.results! : { error: j?.error || `no usable answer from the server (${r.status})` }
  } catch (e) { return { error: `no answer from the server (${said(e)})` } }
}

// The worker: group after group until everything is done. Returns what it did, for the log
export async function workRun(origin: string, store: string, pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<{ done: boolean; left: number }> {
  const t0 = Date.now()
  let run: LiveRun | null = (await readRuns(store))[0] || null
  while (run && !run.finished) {
    // Started twice and no answer both times (its worker stopped): it ends here instead of trying for ever
    run = { ...run, items: run.items.map((x) => (x.state === "going" && x.tries >= LIVE_TRIES ? { ...x, state: "failed" as const, detail: "Not confirmed: it stopped twice at this product. The list below shows what Shopify has." } : x)) }
    const group = nextGroup(run)
    if (!group.length) { run = await saveRun({ ...run, finished: true }, run); break }
    if (Date.now() - t0 > WORK_MS) { await kickLive(origin, store); return { done: false, left: group.length } }
    if (group[0].tries) await pause(TRY_AGAIN_MS)
    const ids = group.map((x) => x.id)
    // Saved first that these are being done; not saved (someone else has the run) = not done
    const going: LiveRun | null = await saveRun({ ...run, items: run.items.map((x) => (ids.includes(x.id) ? { ...x, state: "going", detail: undefined, tries: x.tries + 1 } : x)) }, run)
    if (!going) return { done: false, left: group.length }
    const res = await publish(origin, ids, group.filter((x) => x.again).map((x) => x.id))
    const after = applyResults(going, ids, res)
    run = await saveRun({ ...after, finished: !nextGroup(after).length }, going)
  }
  return { done: !!run?.finished, left: 0 }
}

// Runs whose worker is gone go on by themselves: when a page looks, and every hour (cron/listing-drafts)
export async function resumeRuns(origin: string, runs?: LiveRun[]): Promise<number> {
  const now = Date.now()
  let n = 0
  for (const r of (runs || await readRuns()).filter((x) => stalledRun(x, now))) {
    if (tooOld(r, now)) { await saveRun(endRun(r, "Stopped before its turn. Tick it again to put it live."), r); continue }
    if (!(await saveRun(r, r))) continue // somebody else just took it
    await kickLive(origin, r.store)
    n++
  }
  return n
}
