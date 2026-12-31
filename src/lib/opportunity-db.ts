// Server-side helpers for the Product Opportunities workflow (service key).
import { getServiceClient } from "@/lib/supabase"
import { HARDCODED_EVENTS } from "@/lib/calendar-hardcoded"
import {
  buildOpportunities,
  patternSummary,
  shouldResurface,
  type CompetitorProduct,
  type OwnProduct,
  type EventLite,
  type OppStatus,
} from "@/lib/opportunity-engine"
import { resurfaceIdeas, fillStores, removeStaleIdeas, markNotStrong } from "@/lib/idea-rebuild"
import { strongStores, type StoreVisits } from "@/lib/competitor-rules"

export type Db = ReturnType<typeof getServiceClient>

// Competitor products considered "current" for recommendations.
export const ACTIVE_WINDOW_DAYS = 45
// A place in a store's bestsellers counts for this many days after it was read
export const RANK_DAYS = 4
// Rebuild the ideas only when the bestsellers of at least this share of the strong competitors are read (93% could be
// read in the test of 22 Dec 2026)
export const MIN_RANKED = 0.5
// The scan reads the stores once more when a rebuild stops on this (api/cron/opportunities)
export class TooFewRead extends Error {}

// `key` = a unique column (e.g. "id") to page in a fixed order: without one the database may return
// rows in a different order per page, so some are skipped and others counted twice.
export async function selectAll<T>(db: Db, table: string, columns: string, apply?: (q: any) => any, key?: string, pageSize = 1000): Promise<T[]> {
  const out: T[] = []
  const PAGE = pageSize
  // Unique "id" key: page by "id > last seen id" instead of skipping rows (offset). Skipping 9,000 filtered rows made
  // Product Ideas time out in the database (owner, 11 Dec 2026: "make all pages work bulletproof"). Other keys can
  // repeat (e.g. product_id across stores), so they keep the old way.
  if (key === "id") {
    const cols = columns === "*" || columns.split(",").map((c) => c.trim()).includes("id") ? columns : `${columns},id`
    let last: unknown = null
    for (let n = 0; n < 200; n++) {
      let q = db.from(table).select(cols)
      if (apply) q = apply(q)
      if (last !== null) q = q.gt("id", last)
      let lim = PAGE
      let { data, error } = await q.order("id").limit(lim)
      // A busy database (e.g. during the full competitor scan) can time a page out: try that page once more
      if (error && /statement timeout/i.test(error.message)) {
        let q2 = db.from(table).select(cols)
        if (apply) q2 = apply(q2)
        if (last !== null) q2 = q2.gt("id", last)
        lim = Math.max(50, Math.floor(PAGE / 4))
        ;({ data, error } = await q2.order("id").limit(lim))
      }
      if (error) throw new Error(`${table}: ${error.message}`)
      const rows = (data || []) as T[]
      for (const r of rows) out.push(r) // one by one: spreading a big array as arguments overflows the call stack
      if (rows.length < lim) break
      last = (rows[rows.length - 1] as Record<string, unknown>).id
    }
    return out
  }
  for (let offset = 0; offset < 100000; offset += PAGE) {
    let q = db.from(table).select(columns).range(offset, offset + PAGE - 1)
    if (apply) q = apply(q)
    if (key) q = q.order(key)
    const { data, error } = await q
    if (error) throw new Error(`${table}: ${error.message}`)
    const rows = (data || []) as T[]
    for (const r of rows) out.push(r)
    if (rows.length < PAGE) break
  }
  return out
}

export async function loadEvents(db: Db): Promise<EventLite[]> {
  const events: EventLite[] = HARDCODED_EVENTS.map((e) => ({ date: e.date, label: e.label, type: e.type, store: e.store || null, note: e.note || null }))
  const { data } = await db.from("calendar_events").select("date,label,type,store,note")
  for (const e of (data || []) as EventLite[]) events.push(e)
  return events
}

export interface OppRow {
  id: number
  cluster_key: string
  status: OppStatus
  evidence: { key: string }[]
  competitor_count: number
  competitor_count_at_decision: number | null
  target_store: string | null
  notes: string | null
}

export async function addHistory(db: Db, opportunityId: number, from: string | null, to: string | null, note: string) {
  await db.from("opportunity_history").insert({ opportunity_id: opportunityId, from_status: from, to_status: to, note })
}

// Set status with history. `expectFrom` guards against stale updates.
export async function setStatus(db: Db, id: number, to: OppStatus, note: string, extra: Record<string, unknown> = {}, expectFrom?: OppStatus[]) {
  const { data: row, error } = await db.from("opportunities").select("id,status,competitor_count").eq("id", id).single()
  if (error || !row) throw new Error(`Opportunity ${id} not found`)
  if (expectFrom && !expectFrom.includes(row.status)) {
    throw new Error(`Opportunity ${id} is "${row.status}", expected ${expectFrom.join(" / ")}`)
  }
  const patch: Record<string, unknown> = { status: to, updated_at: new Date().toISOString(), ...extra }
  if (to === "rejected" || to === "approved" || to === "saved") patch.competitor_count_at_decision = row.competitor_count
  let q = db.from("opportunities").update(patch).eq("id", id)
  if (expectFrom) q = q.in("status", expectFrom)
  const { error: upErr } = await q
  if (upErr) throw new Error(upErr.message)
  await addHistory(db, id, row.status, to, note)
}

// Rebuild opportunities from the latest scan. Existing rows keep their status,
// notes and store choice; only evidence, scores and timing are refreshed.
export async function recomputeOpportunities(db: Db, onPhase?: (phase: string) => Promise<void> | void): Promise<{ created: number; updated: number; resurfaced: number; removed: number; total: number; validated: number }> {
  // Phase marks (saved by the caller) show where a slow rebuild spends its time (16 Dec 2026: it ran past 300 s)
  const t0 = Date.now()
  const mark = async (phase: string) => { try { await onPhase?.(`${phase} (${Math.round((Date.now() - t0) / 1000)} s)`) } catch { /* marks are optional */ } }
  const since = new Date(Date.now() - ACTIVE_WINDOW_DAYS * 86400000).toISOString().slice(0, 10)
  const [products, own, events, existing, stores_] = await Promise.all([
    selectAllFast<CompetitorProduct>(db, "competitor_products", "*", (q) => q.gte("last_seen", since)),
    selectAll<OwnProduct>(db, "own_products", "store,shopify_product_id,title,product_type", undefined, "id"),
    loadEvents(db),
    selectAll<OppRow>(db, "opportunities", "id,cluster_key,status,evidence,competitor_count,competitor_count_at_decision,target_store,notes", undefined, "id"),
    selectAll<StoreVisits & { domain: string | null; store_url: string | null; status: string | null }>(db, "competitors", "domain,store_url,status,monthly_visits,last_full_month_visits,prior_month_visits", undefined, "id"),
  ])
  // Ideas come only from strong competitors' bestsellers. Too few of those read (first run, or the stores block us) = the
  // list stays as it is and the run says why, instead of emptying it
  const strong = strongStores(stores_)
  const fresh = new Date(Date.now() - RANK_DAYS * 86400000).toISOString().slice(0, 10)
  const ranked = new Set(products.filter((p) => p.bestseller_rank != null && p.last_seen >= fresh && strong.has(p.competitor_domain)).map((p) => p.competitor_domain))
  if (!strong.size) throw new Error("No competitor has 20K+ visits saved with growth, or 100K+ visits, so there is nothing to pick from. The ideas stay as they were; check the TrendTrack sync on Competitors.")
  if (ranked.size < strong.size * MIN_RANKED) throw new TooFewRead(`Bestsellers read for only ${ranked.size} of ${strong.size} validated competitors. The ideas stay as they were; the next full scan reads the rest.`)
  // The Product Ideas page shows a summary of all ~74k competitor products: saved here once per rebuild, so the page
  // reads one row instead of every product (that took over 60 s after each deploy; owner, 11 Dec 2026: "bulletproof")
  await mark(`read ${products.length} competitor products`)
  await savePatternSummary(db, products).catch(() => {})
  const drafts = buildOpportunities({ products: products.map((p) => (p.bestseller_rank != null && p.last_seen < fresh ? { ...p, bestseller_rank: null } : p)), own, events, strong })
  await mark(`built ${drafts.length} ideas`)
  const comeBack = new Map<number, string>() // rejected ideas that come back, with the line for their history
  const stores: { id: number; store: string }[] = []
  const claimed = new Set<number>()
  const usedKeys = new Set(existing.map((e) => e.cluster_key))
  const now = new Date().toISOString()
  const updates: { id: number; patch: Record<string, unknown> }[] = []
  const inserts: Record<string, unknown>[] = []
  const history: { opportunity_id: number; from_status: string | null; to_status: string | null; note: string }[] = []

  // Lookup instead of comparing every new idea with every existing one (47k x 1.6k after the full scan of 16 Dec
  // 2026 ran past the time limit). Same result as findExisting: the first unclaimed existing idea (in list order)
  // with the same cluster key or a shared evidence key.
  const byKey = new Map<string, number[]>()
  const byEv = new Map<string, number[]>()
  existing.forEach((e, pos) => {
    const k = byKey.get(e.cluster_key)
    if (k) k.push(pos)
    else byKey.set(e.cluster_key, [pos])
    for (const x of e.evidence || []) {
      const l = byEv.get(x.key)
      if (l) { if (l[l.length - 1] !== pos) l.push(pos) } else byEv.set(x.key, [pos])
    }
  })
  const findMatch = (d: { cluster_key: string; evidence: { key: string }[] }) => {
    let best = Infinity
    const consider = (list?: number[]) => {
      if (!list) return
      for (const pos of list) {
        if (pos >= best) break
        if (!claimed.has(existing[pos].id)) { best = pos; break }
      }
    }
    consider(byKey.get(d.cluster_key))
    for (const x of d.evidence) consider(byEv.get(x.key))
    return best === Infinity ? null : existing[best]
  }
  for (const d of drafts) {
    const match = findMatch(d)
    const fields = {
      title: d.title,
      category: d.category,
      gender: d.gender,
      image: d.image,
      evidence: d.evidence,
      competitor_count: d.competitor_count,
      observations: d.observations,
      inferences: d.inferences,
      data_gaps: d.data_gaps,
      season: d.season,
      event_label: d.event_label,
      event_date: d.event_date,
      launch_by: d.launch_by,
      timing_source: d.timing_source,
      timing_note: d.timing_note,
      markets: d.markets,
      catalogue_match: d.catalogue_match,
      evidence_score: d.evidence_score,
      commercial_score: d.commercial_score,
      priority: d.priority,
      priority_reason: d.priority_reason,
      first_observed: d.first_observed,
      last_observed: d.last_observed,
      // Light copies for the Product Ideas list, so it doesn't have to load every idea's evidence (47k ideas)
      competitor_domains: Array.from(new Set(d.evidence.map((e) => e.competitor_domain))),
      first_source_url: d.evidence[0]?.url || null,
      updated_at: now,
    }
    if (match) {
      claimed.add(match.id)
      // Every update row carries the same columns (saved in bulk below): id and its own cluster key. Not its status and
      // store: those were read minutes ago, and writing them back undid what was decided meanwhile (audit, 22 Dec 2026)
      const patch: Record<string, unknown> = { ...fields, cluster_key: match.cluster_key }
      if (!match.target_store && d.target_store) stores.push({ id: match.id, store: d.target_store })
      // Rejected items stay hidden unless at least 2 more competitors now list it.
      if (match.status === "rejected" && shouldResurface(match.competitor_count_at_decision, d.competitor_count)) {
        comeBack.set(match.id, `Resurfaced: now ${d.competitor_count} competitors (was ${match.competitor_count_at_decision} when rejected).`)
      }
      updates.push({ id: match.id, patch })
    } else {
      // Two drafts can produce the same key; make it unique rather than overwrite.
      let key = d.cluster_key
      for (let n = 2; usedKeys.has(key); n++) key = `${d.cluster_key}#${n}`
      usedKeys.add(key)
      inserts.push({ ...fields, cluster_key: key, target_store: d.target_store, status: "new", created_at: now })
    }
  }

  await mark(`matched: ${updates.length} to update, ${inserts.length} new`)
  // Updates: saved in bulk on id, 250 rows per request, 4 requests at a time. One request per idea did ~170 a second,
  // too slow for the ~41k ideas after the full scan (16 Dec 2026). Same values; columns not sent (notes, decisions,
  // created_at …) are left as they are.
  const updateBatches: Record<string, unknown>[][] = []
  for (let i = 0; i < updates.length; i += 250) updateBatches.push(updates.slice(i, i + 250).map((u) => ({ id: u.id, ...u.patch })))
  for (let i = 0; i < updateBatches.length; i += 4) {
    if (i && i % 20 === 0) await mark(`updated ${i * 250} of ${updates.length}`)
    const res = await Promise.all(updateBatches.slice(i, i + 4).map((b) => db.from("opportunities").upsert(b, { onConflict: "id" })))
    const failed = res.find((r) => r.error)
    if (failed?.error) throw new Error(failed.error.message)
  }
  await fillStores(db, stores)
  const resurfaced = await resurfaceIdeas(db, Array.from(comeBack.keys()), now)
  for (const id of resurfaced) history.push({ opportunity_id: id, from_status: "rejected", to_status: "new", note: comeBack.get(id) || "" })
  await mark(`updated ${updates.length}`)
  // Inserts: batches of 200, 4 batches at a time, then one history row each (also 4 at a time)
  const insertBatches: Record<string, unknown>[][] = []
  for (let i = 0; i < inserts.length; i += 200) insertBatches.push(inserts.slice(i, i + 200))
  for (let i = 0; i < insertBatches.length; i += 4) {
    if (i && i % 40 === 0) await mark(`saved ${i * 200} of ${inserts.length} new`)
    const res = await Promise.all(insertBatches.slice(i, i + 4).map((b) => db.from("opportunities").insert(b).select("id")))
    for (const { data, error } of res) {
      if (error) throw new Error(error.message)
      for (const r of (data || []) as { id: number }[]) {
        history.push({ opportunity_id: r.id, from_status: null, to_status: "new", note: "Created from competitor scan." })
      }
    }
  }
  await mark(`saved ${inserts.length} new`)
  const histBatches: typeof history[] = []
  for (let i = 0; i < history.length; i += 500) histBatches.push(history.slice(i, i + 500))
  for (let i = 0; i < histBatches.length; i += 4) {
    await Promise.all(histBatches.slice(i, i + 4).map((b) => db.from("opportunity_history").insert(b)))
  }

  // Untouched "new" items that no longer qualify (product gone, pattern faded)
  // are removed so the list stays current. Anything you acted on stays.
  const stale = existing.filter((e) => !claimed.has(e.id) && e.status === "new" && !(e.notes || "").trim()).map((e) => e.id)
  const removed = await removeStaleIdeas(db, stale)
  // Everything else that isn't a strong bestseller (approved, in the importer, a draft …) stays, and says so: Product
  // Launch puts it last
  const gone = new Set(stale)
  await markNotStrong(db, existing.filter((e) => !claimed.has(e.id) && !gone.has(e.id) && e.status !== "rejected").map((e) => e.id))
  return { created: inserts.length, updated: updates.length, resurfaced: resurfaced.length, removed: removed.length, total: drafts.length, validated: new Set(drafts.flatMap((d) => d.evidence.filter((e) => e.visits != null).map((e) => e.competitor_domain))).size }
}

export const PATTERN_KEY = "opportunity-patterns"
export async function savePatternSummary(db: Db, products: CompetitorProduct[]) {
  const last = products.reduce((m, p) => (String(p.last_seen || "") > m ? String(p.last_seen) : m), "")
  const result = {
    patterns: patternSummary(products),
    scan: { products_in_window: products.length, competitors_in_window: new Set(products.map((p) => p.competitor_domain)).size, last_scan: last || null },
  }
  await db.from("sync_status").upsert({ key: PATTERN_KEY, ran_at: new Date().toISOString(), ok: true, result }, { onConflict: "key" })
  return result
}

// Big tables (74k competitor products): split the id range into blocks of 2,000 and read 8 blocks at a time. One batch
// after another took over 60 s on Vercel (owner, 11 Dec 2026: "bulletproof").
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function selectAllFast<T>(db: Db, table: string, columns: string, apply?: (q: any) => any): Promise<T[]> {
  const ends = await Promise.all([
    db.from(table).select("id").order("id", { ascending: true }).limit(1),
    db.from(table).select("id").order("id", { ascending: false }).limit(1),
  ])
  const lo = Number(ends[0].data?.[0]?.id), hi = Number(ends[1].data?.[0]?.id)
  if (!isFinite(lo) || !isFinite(hi)) return selectAll<T>(db, table, columns, apply, "id")
  // 8 lanes over the id range, each paging through its own rows by "id > last seen" (1,000 at a time). Before this,
  // fixed 2,000-id slices were read: every daily upsert uses new ids, so the range grew to millions of ids with few
  // rows each, and the product-ideas rebuild ran past the 300 s limit (16 Dec 2026). A page that times out (busy
  // database) is tried again with 250 rows after a short pause.
  // The rows aren't spread evenly over the ids: old products keep their low id while every daily save uses up new ones,
  // so more and more rows ended up in one or two lanes and were read page after page while the others were done. A lane
  // that is done now takes over the second half of the ids the widest lane still has to read (31 Dec 2026)
  const LANES = 8
  // Paging needs the id of each row
  const cols = columns === "*" || columns.split(",").map((c) => c.trim()).includes("id") ? columns : `${columns},id`
  const span = Math.ceil((hi - lo + 1) / LANES)
  type Part = { start: number; last: number; end: number; rows: T[]; done?: boolean }
  const parts: Part[] = Array.from({ length: LANES }, (_, k) => ({ start: lo + k * span, last: lo + k * span - 1, end: Math.min(hi + 1, lo + (k + 1) * span), rows: [] }))
  const read = async (p: Part): Promise<void> => {
    for (let n = 0; n < 2000; n++) {
      const { last, end } = p
      let size = 1000
      let data: unknown[] | null = null
      for (let attempt = 0; attempt < 4; attempt++) {
        let q = db.from(table).select(cols).gt("id", last).lt("id", end)
        if (apply) q = apply(q)
        const r = await q.order("id").limit(size)
        if (!r.error) { data = r.data || []; break }
        if (!/statement timeout|timed out|fetch failed/i.test(r.error.message) || attempt === 3) throw new Error(`${table}: ${r.error.message}`)
        size = 250
        await new Promise((res) => setTimeout(res, 1500))
      }
      const got = (data || []) as T[]
      const id = (r: T) => Number((r as Record<string, unknown>).id)
      for (const g of got) if (id(g) < p.end) p.rows.push(g) // p.end: another lane may have taken the rest while this page was read
      if (got.length < size) break
      p.last = id(got[got.length - 1])
      if (p.last >= p.end - 1) break
    }
    p.done = true
  }
  await Promise.all(parts.slice().map(async (own) => {
    await read(own)
    for (;;) {
      const left = (p: Part) => (p.done ? 0 : p.end - p.last)
      const widest = parts.reduce((a, b) => (left(b) > left(a) ? b : a))
      if (left(widest) < 4000) return // about to finish by itself
      const mid = widest.last + Math.ceil(left(widest) / 2)
      const half: Part = { start: mid, last: mid - 1, end: widest.end, rows: [] }
      widest.end = mid
      parts.push(half)
      await read(half)
    }
  }))
  parts.sort((a, b) => a.start - b.start) // the rows in the order of their id, as before
  const out: T[] = []
  // One by one: pushing a whole lane as arguments overflowed the call stack once a lane passed ~100k rows
  // ("Maximum call stack size exceeded", Product Ideas rebuild, 18 Dec 2026)
  for (const p of parts) for (const r of p.rows) out.push(r)
  return out
}
