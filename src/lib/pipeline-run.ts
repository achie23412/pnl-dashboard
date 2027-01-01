// Full process from Product Launch (owner, 17 Dec 2026: "make a button on this page that does the full process … Seasons →
// Product Ideas → Product Importer → Ready for Quotation → Product Launch for all stores and I can choose how many
// batches"). All of it runs on the server, so the page can be closed right after the click (owner, 1 Jan 2027):
//   0. plans each store (pipeline-plan.ts): the planner's own rules (sales mix, season, every product link checked live at
//      the competitor), the picks approved and sent to the Product Importer; a store that fails is tried once more
//   1. writes each listing (the same step as the Product Importer: competitor's price, USAdrop quote asked, GMC check)
//   2. approves it when the GMC check passes, which makes the Shopify DRAFT (price, sizes, size chart, collections);
//      a listing with a critical GMC issue stays on "Ready to check" for the owner
//   3. puts every product waiting for a quote in USAdrop's sheet straight away (Ready for Quotation)
// Nothing goes live here: Put live on Product Launch does that, 10 a day per store (Drafting SOP + the feed limit).
// The run keeps going in ~4-minute rounds that start each other; if a round is cut off, the page's check, the
// 10-minute cron starts it again. Only one round works at a time (active_round).
// Rounds that start each other are a chain of the dashboard calling itself, and Vercel blocks such a chain after a few
// (HTTP 508). On 25 Dec 2026 that failed 27 of 63 listings in 15 seconds, after 36 good ones. A blocked listing now goes
// back in the queue and the run is handed over: the page's check (every 4 s) or the 10-minute cron starts a new chain.
import { getServiceClient } from "@/lib/supabase"
import { createSession, SESSION_COOKIE } from "@/lib/session"
import { normLink } from "@/lib/opportunity-links"
import { loadQuotes, quoteKey } from "@/lib/product-quotes"
import { addToQuoteSheet, STORE_COUNTRY } from "@/lib/usadrop-quote-sheet"
import { selectAll } from "@/lib/opportunity-db"
import { isKeyError, KEY_REFUSED } from "@/lib/claude-key"
import { ownApi, planStore, type StorePlan } from "@/lib/pipeline-plan"
import { storeLabel } from "@/lib/constants"

export const RUN_KEY = "pipeline-run"
const ROUND_MS = 110_000 // a round stops starting new listings after this: writing (~60 s) + approving with the draft (~30 s)
// of the last one still fit in the route's 300 s
const PARALLEL = 3
const PLAN_MS = 120_000 // no new store is planned after this: one takes about a minute, and the route has 300 s
const PLAN_TRIES = 2 // a store is planned at most twice
const NO_ROUND_MS = 30_000 // a run being planned that no round works on: its start got lost
const STALE_MS = 6 * 60_000 // no word from a round for this long = it was cut off
const MAX_BLOCKED = 3 // blocked this often in a row without one listing done = said on the page, not tried for ever
export const BLOCKED = "Vercel blocked the run 3 times in a row (HTTP 508), so this one wasn't written. Try again later."
class Blocked extends Error {}

export type ItemState = "waiting" | "writing" | "draft" | "approved" | "needs_check" | "error"
export type RunItem = {
  opp_id: number; store: string; url: string; title: string; date?: string
  job_id?: number; state: ItemState; note?: string; at?: string
}
export type PipelineRun = {
  id: string; started_at: string; stores: string[]; batches: number
  phase: "planning" | "working" | "done" | "stopped"
  items: RunItem[]
  plan: Record<string, StorePlan>
  coming?: Record<string, number> // per store: on its way already when Run was clicked (the store card's own count)
  step?: string // what is being planned now
  tries?: Record<string, number> // how often a store's planning was started
  sent?: Record<string, number[]> // the ideas picked for a store, saved before they are approved: a cut-off round goes on with them
  warn?: string[]
  heartbeat?: string; round?: number; finished_at?: string; sheet?: { added: number; error?: string }
  blocked?: number // rounds in a row that Vercel blocked before one listing was done
  active_round?: string | null // the round working now (only one at a time: the page, the cron and the chain can all start one)
}

const db = () => getServiceClient()
const now = () => new Date().toISOString()
export const DONE: ItemState[] = ["draft", "approved", "needs_check", "error"]

export async function loadRun(): Promise<PipelineRun | null> {
  const { data, error } = await db().from("sync_status").select("result").eq("key", RUN_KEY).maybeSingle()
  // Not read = an error, never "no run" (audit, 22 Dec 2026): a second run could start, or a finished listing's result got lost
  if (error) throw new Error(`Couldn't read the run: ${error.message}`)
  return (data?.result as PipelineRun | null) || null
}
export async function saveRun(r: PipelineRun) {
  const { error } = await db().from("sync_status").upsert({ key: RUN_KEY, ran_at: now(), ok: r.phase !== "stopped", result: r }, { onConflict: "key" })
  if (error) throw new Error(`Couldn't save the run: ${error.message}`)
}
// A round runs 3 listings at once: every read-change-save of the run goes through this lock, so one lane never saves
// over another lane's change
let chain: Promise<unknown> = Promise.resolve()
// One failed read of the run is tried once more: it stopped the whole round (audit, 22 Dec 2026)
const readAgain = () => loadRun().catch(() => new Promise((ok) => setTimeout(ok, 1500)).then(loadRun))
function withRun<T>(fn: (r: PipelineRun | null) => Promise<T> | T): Promise<T> {
  const next = chain.then(async () => fn(await readAgain()))
  chain = next.catch(() => null)
  return next
}
// Change one item in the saved run
function patchItem(oppId: number, store: string, p: Partial<RunItem>) {
  return withRun(async (r) => {
    if (!r) return
    const it = r.items.find((x) => x.opp_id === oppId && x.store === store)
    if (!it) return
    Object.assign(it, p, { at: now() })
    r.heartbeat = now()
    await saveRun(r)
  })
}

export const isActive = (r: PipelineRun | null) => !!r && (r.phase === "planning" || r.phase === "working")
// Also when every listing is done but the round was cut off before it could finish the run (audit, 22 Dec 2026): it said
// "working" for ever and no new run could start
export const isStalled = (r: PipelineRun | null) =>
  !!r && isActive(r) && Date.now() - Date.parse(r.heartbeat || r.started_at) > (r.phase === "planning" && !r.active_round ? NO_ROUND_MS : STALE_MS)

// The failed listings of a finished run go back in the queue; doItem writes each one again on its own listing, so none is
// made twice. Listings of the same stores that failed on the Claude key outside the run (Add a batch, the Product
// Importer) go with them. One that was rejected or deleted since stays away. How many = 0: nothing left to write again.
export async function retryFailed(r: PipelineRun): Promise<number> {
  const jobs = await selectAll<{ id: number; store: string; source_url: string; status: string; error: string | null }>(db(), "listing_jobs", "id,store,source_url,status,error", (q) => q.in("store", r.stores), "id")
  const byId = new Map(jobs.map((j) => [j.id, j]))
  r.items = r.items.filter((i) => i.state !== "error" || !i.job_id || (byId.has(i.job_id) && byId.get(i.job_id)!.status !== "rejected"))
  // A listing read from another store's link meanwhile: the run looks it up by its link, so by the new one
  for (const i of r.items) if (i.state === "error" && i.job_id) i.url = byId.get(i.job_id)!.source_url
  const have = new Set(r.items.map((i) => `${i.store}|${normLink(i.url)}`))
  for (const j of jobs) {
    if (j.status !== "error" || have.has(`${j.store}|${normLink(j.source_url)}`) || !(isKeyError(j.error) || j.error === KEY_REFUSED)) continue
    r.items.push({ opp_id: -j.id, store: j.store, url: j.source_url, title: "", job_id: j.id, state: "error" }) // -id: its idea isn't known here
  }
  const failed = r.items.filter((i) => i.state === "error")
  if (!failed.length) { await saveRun(r); return 0 }
  for (const i of failed) { i.state = "waiting"; delete i.note }
  r.phase = "working"
  r.active_round = null
  delete r.finished_at
  r.heartbeat = now()
  await saveRun(r)
  return failed.length
}

type Job = { id: number; status: string; error?: string | null; after?: { title?: string } | null; existing?: boolean; notes?: string | null }

// One listing: write it (or pick up the job that already exists), then approve it, which makes the Shopify draft
async function doItem(origin: string, cookie: string, it: RunItem): Promise<Partial<RunItem>> {
  const call = (method: string, body: unknown, ms: number) => fetch(`${origin}/api/listing-workflow`, {
    method, headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(ms),
  }).then(async (x) => {
    if (x.status === 508) throw new Blocked("HTTP 508")
    return { status: x.status, j: (await x.json().catch(() => ({}))) as Job & { error?: string } }
  })
  let job: Job | null = null
  // A round that was cut off may have left the job half-way: find it by store + product link first (the newest one). Every
  // listing of the store, page by page (a plain read stops at 1,000); not read = stop, never a second listing (audit, 22 Dec 2026)
  const prev = await selectAll<Job & { updated_at: string; source_url: string }>(db(), "listing_jobs", "id,status,error,updated_at,source_url", (q) => q.eq("store", it.store), "id")
    .catch((e) => { throw new Error(`Couldn't check if this product is already listed (${e instanceof Error ? e.message : String(e)}), so nothing was written`) })
  const found = prev.filter((p) => normLink(p.source_url) === normLink(it.url) && p.status !== "rejected").pop()
  // An error (also a listing the importer marked "Writing was cut off" after 10 minutes) is retried on the same job, not
  // written again as a second job for the same store + link (audit, 20 Dec 2026)
  if (found && (found.status === "error" || (found.status === "working" && Date.now() - Date.parse(found.updated_at) > 8 * 60_000))) {
    const r = await call("PATCH", { id: found.id, action: "retry" }, 125_000)
    job = r.j?.id ? r.j : { ...found, status: "error", error: r.j?.error || `HTTP ${r.status}` }
  } else if (found && found.status !== "error") {
    job = found
  } else {
    const r = await call("POST", { url: it.url, store: it.store }, 125_000)
    if (!r.j?.id) return { state: "error", note: String(r.j?.error || `HTTP ${r.status}`).slice(0, 300) }
    job = r.j
  }
  const title = job.after?.title || it.title
  if (job.status === "error") return { job_id: job.id, title, state: "error", note: String(job.error || "the listing couldn't be written").slice(0, 300) }
  if (job.status === "working") return { job_id: job.id, title, state: "writing", note: "still being written" }
  if (job.status === "in_shopify" || job.status === "published") return { job_id: job.id, title, state: "draft", note: job.status === "published" ? "already live" : undefined }
  if (job.status === "approved") return { job_id: job.id, title, state: "approved", note: job.error || "approved; the hourly draft job makes its Shopify draft" }
  if (job.status !== "review") return { job_id: job.id, title, state: "error", note: `status ${job.status}` }
  const a = await call("PATCH", { id: job.id, action: "approve" }, 125_000)
  if (a.j?.error && !a.j?.id) {
    const gmc = /critical GMC/i.test(String(a.j.error))
    return { job_id: job.id, title, state: gmc ? "needs_check" : "error", note: gmc ? "critical GMC issue: check it on the Product Importer (Ready to check)" : String(a.j.error).slice(0, 300) }
  }
  if (a.j?.status === "in_shopify") return { job_id: job.id, title, state: "draft" }
  return { job_id: job.id, title, state: "approved", note: String(a.j?.error || "approved, no draft yet").slice(0, 300) }
}

// One round: up to PARALLEL listings at a time until ROUND_MS, then the next round is started (self-call)
export async function workRound(origin: string, auth: string): Promise<{ done: number; left: number; phase: string }> {
  const t0 = Date.now()
  let r = await loadRun()
  if (!r || !isActive(r)) return { done: 0, left: 0, phase: r?.phase || "none" }
  if (r.active_round && Date.now() - Date.parse(r.heartbeat || r.started_at) < STALE_MS) return { done: 0, left: -1, phase: "busy" }
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  r.active_round = token
  r.heartbeat = now()
  r.round = (r.round || 0) + 1
  if (r.phase === "planning") { await saveRun(r); return planRound(origin, auth, token, t0) }
  // Items a cut-off round left on "writing": back to waiting (doItem finds the job by its link)
  for (const it of r.items) if (it.state === "writing" && Date.now() - Date.parse(it.at || r.started_at) > STALE_MS) it.state = "waiting"
  await saveRun(r)
  const cookie = `${SESSION_COOKIE}=${await createSession("owner")}`
  let done = 0, blocked = false
  const lane = async () => {
    for (;;) {
      if (blocked || Date.now() - t0 > ROUND_MS) return
      const next = await withRun(async (cur) => {
        if (!cur || cur.phase !== "working" || cur.active_round !== token) return null
        const it = cur.items.find((i) => i.state === "waiting")
        if (!it) return null
        it.state = "writing"; it.at = now(); cur.heartbeat = now()
        await saveRun(cur)
        return { ...it }
      })
      if (!next) return
      const res = await doItem(origin, cookie, next).catch((e) => {
        if (e instanceof Blocked) blocked = true
        return e instanceof Blocked ? null : { state: "error" as const, note: (e instanceof Error ? e.message : String(e)).slice(0, 300) }
      })
      if (!res) { await patchItem(next.opp_id, next.store, { state: "waiting" }); return } // carries on where it was, on the same listing
      // "still being written" by another call: try again next round
      await patchItem(next.opp_id, next.store, res.state === "writing" ? { ...res, state: "waiting" } : res)
      done++
    }
  }
  await Promise.all(Array.from({ length: PARALLEL }, lane))
  await chain
  r = await readAgain()
  if (!r) return { done, left: 0, phase: "none" }
  if (r.active_round !== token) return { done, left: -1, phase: "taken over" }
  r.active_round = null
  r.blocked = blocked && !done ? (r.blocked || 0) + 1 : 0
  if (r.blocked >= MAX_BLOCKED) {
    for (const i of r.items) if (!DONE.includes(i.state)) Object.assign(i, { state: "error", note: BLOCKED, at: now() })
    r.blocked = 0
  }
  const left = r.items.filter((i) => !DONE.includes(i.state)).length
  if (!left && r.phase === "working") {
    // Ready for Quotation: every product of this run that waits for a quote goes into USAdrop's sheet now
    let quotesErr: string | undefined // not read = said on the page; the 2-hourly run puts them in the sheet (audit, 22 Dec 2026)
    const quotes = await loadQuotes().catch((e) => { quotesErr = e instanceof Error ? e.message : String(e); return [] })
    const keys = new Set(r.items.map((i) => quoteKey(i.store, i.url)))
    const want = quotes.filter((q) => q.status === "waiting" && keys.has(q.id)).map((q) => ({ link: q.source_url, country: STORE_COUNTRY[q.store] })).filter((x) => x.country)
    r.sheet = want.length ? await addToQuoteSheet(want).then((s) => ({ added: s.added, ...(s.error ? { error: s.error } : {}) })).catch((e) => ({ added: 0, error: e instanceof Error ? e.message : String(e) })) : { added: 0, ...(quotesErr ? { error: quotesErr } : {}) }
    r.phase = "done"
    r.finished_at = now()
    r.heartbeat = now()
    await saveRun(r)
    return { done, left: 0, phase: "done" }
  }
  if (blocked) r.heartbeat = handOver()
  await saveRun(r)
  if (left && r.phase === "working" && !blocked && (await kick(origin, auth)) === 508) await handRunOver()
  return { done, left, phase: r.phase }
}
// Plans the stores one by one. Every change is only saved while this round still has the run (not stopped, not taken over).
async function planRound(origin: string, auth: string, token: string, t0: number): Promise<{ done: number; left: number; phase: string }> {
  const chain = { blocked: false }
  const api = ownApi(origin, `${SESSION_COOKIE}=${await createSession("owner")}`, chain)
  const change = <T>(fn: (cur: PipelineRun) => T | Promise<T>) => withRun(async (cur) => {
    if (!cur || cur.phase !== "planning" || cur.active_round !== token) return null
    const out = await fn(cur)
    cur.heartbeat = now()
    await saveRun(cur)
    return out
  })
  let done = 0
  while (!chain.blocked && Date.now() - t0 < PLAN_MS) {
    const next = await change((cur) => {
      // Not planned yet, the fewest tries first: one that failed comes back after the others
      const st = cur.stores.filter((s) => !cur.plan[s]).sort((x, y) => (cur.tries?.[x] || 0) - (cur.tries?.[y] || 0))[0]
      if (!st) return null
      const tries = (cur.tries?.[st] || 0) + 1
      if (cur.coming?.[st] == null || tries > PLAN_TRIES) {
        cur.plan[st] = { picked: 0, error: cur.coming?.[st] == null ? "Started before an update of the dashboard. Run it again." : `Its planning was cut off ${PLAN_TRIES} times. Run it again.` }
        return { st: "", run: cur }
      }
      cur.tries = { ...cur.tries, [st]: tries }
      cur.step = `${storeLabel(st)}: reading our products and Product Ideas…`
      return { st, run: structuredClone(cur) }
    })
    if (!next) break
    if (!next.st) continue
    const { st, run } = next
    const sentIds = Object.values(run.sent || {}).flat()
    const res = await planStore({
      store: st, coming: run.coming![st], batches: run.batches, api, chain, last: run.tries![st] >= PLAN_TRIES,
      mine: run.sent?.[st] || [], tried: sentIds,
      // In this run for another store: it may go in this one too, on the same quote
      shared: new Map(run.items.filter((i) => i.store !== st && sentIds.includes(i.opp_id)).map((i) => [i.opp_id, i.url])),
      step: (text) => { change((cur) => { cur.step = `${storeLabel(st)}: ${text}` }).catch(() => null) },
      picked: async (ids) => {
        if ((await change((cur) => { cur.sent = { ...cur.sent, [st]: Array.from(new Set([...(cur.sent?.[st] || []), ...ids])) }; return true })) !== true) throw new Error("Stopped")
      },
    }).catch((e) => ({ failed: e instanceof Error ? e.message : String(e) }))
    await change((cur) => {
      if (chain.blocked) { cur.tries![st]--; return } // not the store's fault: it is planned again
      if ("failed" in res && cur.tries![st] >= PLAN_TRIES) { cur.plan[st] = { picked: 0, error: res.failed.slice(0, 400) }; return }
      if ("failed" in res) { cur.step = `${storeLabel(st)}: ${res.failed.slice(0, 160)}. It is tried once more…`; return }
      cur.items.push(...res.items.map((i) => ({ ...i, title: i.title.slice(0, 200), store: st, state: "waiting" as const })))
      cur.plan[st] = res.plan
      if (res.warn) cur.warn = [...(cur.warn || []), res.warn]
      done++
    })
  }
  const end = await change((cur) => {
    cur.active_round = null
    cur.blocked = chain.blocked && !done ? (cur.blocked || 0) + 1 : 0
    if (cur.blocked >= MAX_BLOCKED) { for (const s of cur.stores) cur.plan[s] ||= { picked: 0, error: "Vercel blocked the planning 3 times in a row (HTTP 508). Run it again later." }; cur.blocked = 0 }
    const left = cur.stores.filter((s) => !cur.plan[s]).length
    if (!left) {
      delete cur.step
      cur.phase = cur.items.some((i) => !DONE.includes(i.state)) ? "working" : "done"
      if (cur.phase === "done") cur.finished_at = now()
    }
    return { left, phase: cur.phase, kick: cur.phase !== "done" && !chain.blocked }
  })
  if (!end) return { done, left: -1, phase: "taken over" }
  if (end.phase !== "done" && (!end.kick || (await kick(origin, auth)) === 508)) await handRunOver()
  return { done, left: end.left, phase: end.phase }
}
// Nobody works on the run now and Vercel blocks this chain: the page's check or the cron starts the next round
const handRunOver = () => withRun(async (cur) => { if (cur && !cur.active_round && isActive(cur)) { cur.heartbeat = handOver(); await saveRun(cur) } })
// Counts as stalled at once, so the page's check or the cron starts the next round
const handOver = () => new Date(Date.now() - STALE_MS - 60_000).toISOString()

// Start the next round on the server (only the start is awaited, like the competitor scan)
export async function kick(origin: string, auth: string): Promise<number | null> {
  return fetch(`${origin}/api/pipeline?work=1`, { method: "POST", headers: { authorization: auth, "Content-Type": "application/json" }, body: "{}", cache: "no-store", signal: AbortSignal.timeout(4000) }).then((r) => r.status, () => null)
}
