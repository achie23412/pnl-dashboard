"use client"
import type { LaunchIdea } from "@/lib/launch-rank"
import { useLiveReload } from "@/lib/live"
import { useCallback, useEffect, useMemo, useState } from "react"
import { safeHref } from "@/lib/safe-href"
import { checkListing, isReady, type GmcIssue } from "@/lib/gmc-check"
import type { SourceProduct, GeneratedListing } from "@/lib/listing-workflow"
import { PillSelect } from "@/components/PillSelect"
import { pickChecked, type PlannerOpp } from "@/components/UploadPlanner"

export type Job = {
  id: number
  created_at: string
  store: string
  source_url: string
  status: "working" | "review" | "approved" | "rejected" | "in_shopify" | "published" | "error"
  before: SourceProduct | null
  after: GeneratedListing | null
  price: number | null
  error: string | null
  shopify_admin_url: string | null
  published_at: string | null
  notes: string | null
  // The price from its USAdrop quote (server, same rule as the draft step): 28-32% COGS, 4.95/9.95, max 70% off
  planned_live?: string // the day the planner set for it to go live (Product Ideas → Plan the next upload)
  launch_compare_at?: number | null // compare-at for the competitor-based price (server)
  idea?: LaunchIdea | null // the Product Ideas record (Product Launch ranks with it)
  quote?: { status: "waiting" | "quoted" | "no_stock"; unit_usd: number | null; sale: number | null; compare_at: number | null; currency: string | null; cogs_pct: number | null }
}

const STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
// Drafts in Shopify and live products are on Product Launch (owner, 17 Dec 2026: "this all here is cluttery";
// the importer only writes and checks listings and makes the Shopify drafts)
const STAGES: { key: string; label: string; statuses: Job["status"][] }[] = [
  { key: "review", label: "Check", statuses: ["review", "working", "error"] },
  { key: "approved", label: "Approved", statuses: ["approved"] },
  { key: "rejected", label: "Rejected", statuses: ["rejected"] },
]
const STATUS_STYLE: Record<Job["status"], { label: string; color: string }> = {
  working: { label: "Working…", color: "#409cff" },
  review: { label: "Ready to check", color: "#facc15" },
  approved: { label: "Approved", color: "#30d158" },
  rejected: { label: "Rejected", color: "#94a3b8" },
  in_shopify: { label: "Draft in Shopify", color: "#0ea5e9" },
  published: { label: "Live", color: "#22c55e" },
  error: { label: "Error", color: "#ff453a" },
}
const box = { background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }
const input = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }

export type WorkflowStats = { review: number; approved: number; inShopify: number; publishedToday: number }

// One card per job (owner, 16 Dec 2026: a product showed twice and "Select all" left the copy unticked). A job that is
// in the list twice (same id) gets the same React key twice, and React then leaves a stale copy on screen.
function uniqJobs(list: Job[]): Job[] {
  const seen = new Set<string>()
  return (list || []).filter((j) => { const k = String(j.id); if (seen.has(k)) return false; seen.add(k); return true })
}

// Listing written, price set and no red GMC items: can be approved
// Quoted by USAdrop and in stock: the draft gets the quote price
function quoteReady(j: Job): boolean {
  return j.quote?.status === "quoted" && j.quote.sale != null
}
// Can go into Shopify as a draft (owner, 17 Dec 2026: "make me able to put them in draft and still resync cog later"):
// quoted = the quote price; not quoted yet = the competitor-based price, and Resync USAdrop quotes sets the quote price
// on the draft later. Not in stock or no price at all = no draft.
function draftReady(j: Job): boolean {
  if (j.quote?.status === "no_stock") return false
  return quoteReady(j) || !!j.price
}

function gmcReady(j: Job): boolean {
  if (!j.before || !j.after || !j.price) return false
  const issues = checkListing(
    { ...j.after, price: j.price, images: j.before.images, variants: j.before.variants },
    `${j.before.title} ${j.before.description} ${j.before.productType} ${j.before.tags.join(" ")}`,
  )
  return isReady(issues)
}
// The selection bar works on these tabs; Shopify drafts and live products are never bulk-deleted
const SELECT_STAGES = ["review", "approved", "rejected"]
const DELETABLE: Job["status"][] = ["working", "review", "approved", "rejected", "error"]

export function ListingWorkflow({ onStats }: { onStats?: (s: WorkflowStats) => void }) {
  const [jobs, setJobs] = useState<Job[]>([])
  const [publishedToday, setPublishedToday] = useState<Record<string, number>>({})
  const [limit, setLimit] = useState(10)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [urls, setUrls] = useState("")
  const [store, setStore] = useState(STORES[0])
  const [notes, setNotes] = useState("")
  const [running, setRunning] = useState<{ done: number; total: number } | null>(null)
  const [stage, setStage] = useState("review")
  // ?stage=review / approved (links from Product Launch: "to write or check", "need a Shopify draft")
  useEffect(() => {
    const st = new URLSearchParams(window.location.search).get("stage")
    if (st && STAGES.some((x) => x.key === st)) setStage(st)
  }, [])
  const [openId, setOpenId] = useState<number | null>(null)
  const [approving, setApproving] = useState<{ done: number; total: number } | null>(null)
  const [pushingAll, setPushingAll] = useState<{ done: number; total: number } | null>(null)
  // Ideas sent from Product Ideas that have no listing yet, per store
  const [waiting, setWaiting] = useState<Record<string, { id: number; url: string }[]>>({})
  const loadWaiting = useCallback(async (autoFill = false) => {
    try {
      const j = await fetch("/api/opportunities/to-importer", { cache: "no-store" }).then((r) => r.json())
      const w = (j?.waiting || {}) as Record<string, { id: number; url: string }[]>
      setWaiting(w)
      const first = Object.entries(w)[0]
      if (autoFill && first) { setStore(first[0]); setUrls(first[1].map((x) => x.url).join("\n")) }
    } catch { /* the box still works by hand */ }
  }, [])
  useEffect(() => { loadWaiting(new URLSearchParams(window.location.search).get("from") === "ideas") }, [loadWaiting])

  const [syncMsg, setSyncMsg] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const load = useCallback(async (forceSync = false) => {
    try {
      const res = await fetch(`/api/listing-workflow${forceSync ? "?sync=1" : ""}`, { cache: "no-store" })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      if (data.sync) setSyncMsg(`Checked with Shopify ${new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}: ${data.sync.changed ? `${data.sync.changed} updated (live, archived or deleted in Shopify)` : "everything matches"}${data.sync.errors?.length ? ` · could not check ${data.sync.errors.join("; ")}` : ""}`)
      setJobs(uniqJobs(data.jobs))
      setPublishedToday(data.publishedToday)
      setLimit(data.limit)
      setLoadError(null)
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e))
    }
  }, [])
  useEffect(() => { load() }, [load])
  // While the page is open: reload (and so re-check Shopify) on every live tick
  useLiveReload(() => load())
  const syncNow = async () => { setSyncing(true); await load(true); setSyncing(false) }

  useEffect(() => {
    const pubToday = Object.values(publishedToday).reduce((a, b) => a + b, 0)
    onStats?.({
      review: jobs.filter((j) => j.status === "review").length,
      approved: jobs.filter((j) => j.status === "approved").length,
      inShopify: jobs.filter((j) => j.status === "in_shopify").length,
      publishedToday: pubToday,
    })
  }, [jobs, publishedToday, onStats])

  const replace = (j: Job) => setJobs((xs) => xs.map((x) => (x.id === j.id ? j : x)))

  const run = async (over?: { list: string[]; store: string }) => {
    const list = over ? over.list : urls.split(/\s+/).map((u) => u.trim()).filter((u) => /^https?:\/\//.test(u))
    const forStore = over ? over.store : store
    if (!list.length) return
    setRunning({ done: 0, total: list.length })
    setStage("review")
    // One at a time so each product gets the full time budget
    for (let i = 0; i < list.length; i++) {
      try {
        const res = await fetch("/api/listing-workflow", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url: list[i], store: forStore, notes: notes || undefined }),
        })
        const job = await res.json()
        if (res.ok && job?.id) setJobs((xs) => uniqJobs([job, ...xs.filter((x) => String(x.id) !== String(job.id))]))
      } catch { /* the job row shows the error */ }
      setRunning({ done: i + 1, total: list.length })
    }
    setRunning(null)
    setUrls("")
    load()
    loadWaiting()
  }

  // Refill (owner, 17 Dec 2026: "2 products failed so add a refill button that adds the rest till we have enough for
  // the batches we wanted"): the planned batch (Product Ideas → Plan the next upload → saved days) lost products that
  // failed or were rejected. Refill picks that many new ones with the planner's own rules (the store's sales mix, season,
  // every product link checked live at the competitor), approves them, sends them here, gives them the go-live days of
  // the ones they replace and writes their listings. Nothing goes to Shopify until you approve it.
  type Gap = { opp_id: number; title: string; date: string; why: string }
  const [short, setShort] = useState<Record<string, { wanted: number; items: Gap[] }>>({})
  const loadShort = useCallback(async () => {
    try { const j = await fetch("/api/upload-schedule", { cache: "no-store" }).then((r) => r.json()); setShort(j?.short || {}) } catch { /* no banner */ }
  }, [])
  useEffect(() => { loadShort() }, [loadShort])
  const [refilling, setRefilling] = useState<string | null>(null)
  const [refillMsg, setRefillMsg] = useState<{ store: string; text: string; error?: boolean } | null>(null)
  const refill = async (st: string) => {
    const gaps = (short[st]?.items || []).slice().sort((a, b) => a.date.localeCompare(b.date))
    if (!gaps.length || refilling) return
    setRefilling(st)
    setRefillMsg({ store: st, text: "Reading Product Ideas…" })
    try {
      const text = await fetch("/api/opportunities", { cache: "no-store" }).then((r) => r.text())
      let ideas: { opportunities?: PlannerOpp[]; error?: string } = {}
      try { ideas = JSON.parse(text) } catch { throw new Error("Product Ideas didn't load (the database may be busy). Nothing was changed; try again in a minute.") }
      if (!Array.isArray(ideas.opportunities)) throw new Error(`Product Ideas didn't load: ${ideas.error || "no list"}. Nothing was changed.`)
      const days = Array.from(new Set(gaps.map((g) => g.date)))
      const plan = await pickChecked({ opps: ideas.opportunities, store: st, days: days.length, windowEnd: days[days.length - 1], amount: gaps.length, onStep: (t) => setRefillMsg({ store: st, text: t }) })
      if (!plan.picks.length) throw new Error(`No strong candidates left for ${st}. Run a new competitor scan on Product Ideas, then Refill again.`)
      setRefillMsg({ store: st, text: `Approving ${plan.picks.length}…` })
      const post = (url: string, body: unknown) => fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json()).catch((e) => ({ error: String(e) }))
      const ap = await post("/api/opportunities/bulk", { ids: plan.picks.map((p) => p.id), to: "approved", target_store: st })
      const approved = ((ap.results || []) as { id: number; ok: boolean }[]).filter((r) => r.ok).map((r) => r.id)
      if (!approved.length) throw new Error(`Not approved: ${(ap.results || [])[0]?.error || ap.error || "no answer"}. Nothing was changed.`)
      setRefillMsg({ store: st, text: `Sending ${approved.length} to the Product Importer…` })
      const sent = await post("/api/opportunities/to-importer", { ids: approved })
      const links = ((sent.byStore || {})[st] || []) as { id: number; url: string }[]
      if (!links.length) throw new Error(`Not sent: ${((sent.results || []) as { ok: boolean; error?: string }[]).find((r) => !r.ok)?.error || sent.error || "no answer"}`)
      // The new products take the go-live days of the ones they replace; those leave the batch
      const replaced = gaps.slice(0, links.length)
      const title = new Map(plan.picks.map((p) => [p.id, p.title]))
      const saved = await post("/api/upload-schedule", { store: st, items: links.map((l, i) => ({ opp_id: l.id, title: title.get(l.id) || "", date: replaced[i].date })), remove: replaced.map((g) => g.opp_id) })
      const left = gaps.length - links.length
      setRefillMsg({ store: st, text: `Added ${links.length} to the ${st} batch: ${links.map((l) => (title.get(l.id) || "").slice(0, 45)).join(" · ")}.${saved.error ? ` Their go-live days weren't saved: ${saved.error}.` : ""}${left ? ` Still ${left} short: no more strong candidates (run a new scan).` : ""} Writing their listings now; they appear under Check.` })
      setRefilling(null)
      await run({ list: links.map((l) => l.url), store: st })
      loadShort()
      return
    } catch (e) {
      setRefillMsg({ store: st, text: e instanceof Error ? e.message : String(e), error: true })
    }
    setRefilling(null)
    loadShort()
  }

  const approvable = useMemo(() => jobs.filter((j) => j.status === "review" && gmcReady(j)), [jobs])

  const approveAll = async () => {
    if (!approvable.length) return
    setApproving({ done: 0, total: approvable.length })
    for (let i = 0; i < approvable.length; i++) {
      try {
        const res = await fetch("/api/listing-workflow", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: approvable[i].id, action: "approve" }),
        })
        const data = await res.json()
        if (res.ok && data?.id) replace(data)
      } catch { /* individual card shows errors on reload */ }
      setApproving({ done: i + 1, total: approvable.length })
    }
    setApproving(null)
    load()
  }

  const approvedJobs = useMemo(() => uniqJobs(jobs).filter((j) => j.status === "approved"), [jobs])
  const draftable = approvedJobs.filter(draftReady)
  const unquotedDraftable = draftable.filter((j) => !quoteReady(j)).length
  const [pushMsg, setPushMsg] = useState<string | null>(null)

  const pushAllDrafts = async () => {
    if (!draftable.length) return
    setPushMsg(null)
    setPushingAll({ done: 0, total: draftable.length })
    let ok = 0
    const fails: string[] = []
    for (let i = 0; i < draftable.length; i++) {
      const j = draftable[i]
      try {
        const res = await fetch("/api/listing-workflow", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: j.id, action: "draft" }),
        })
        const data = await res.json()
        if (res.ok && data?.id) { replace(data); ok++ }
        else fails.push(`${(j.after?.title || j.before?.title || "product").slice(0, 50)}: ${data?.error || `HTTP ${res.status}`}`)
      } catch (e) { fails.push(`${(j.after?.title || "product").slice(0, 50)}: ${e instanceof Error ? e.message : String(e)}`) }
      setPushingAll({ done: i + 1, total: draftable.length })
    }
    setPushingAll(null)
    setPushMsg(`${ok} of ${draftable.length} put in Shopify as draft${ok ? ": they are on Product Launch now" : ""}.${fails.length ? ` Not done: ${fails.join(" · ")}` : ""}`)
    load()
  }

  const counts = useMemo(() => {
    const c: Record<string, number> = {}
    for (const s of STAGES) c[s.key] = jobs.filter((j) => s.statuses.includes(j.status)).length
    return c
  }, [jobs])
  const current = STAGES.find((s) => s.key === stage) || STAGES[0]
  const visible = uniqJobs(jobs).filter((j) => current.statuses.includes(j.status))

  // ---- Selection (select all / some, then delete or run the tab's action on them) ----
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [bulk, setBulk] = useState<{ label: string; done: number; total: number } | null>(null)
  const [bulkMsg, setBulkMsg] = useState<string | null>(null)
  useEffect(() => { setSelected(new Set()); setBulkMsg(null) }, [stage])
  const canSelect = SELECT_STAGES.includes(stage)
  const picked = visible.filter((j) => selected.has(j.id))
  const allPicked = visible.length > 0 && picked.length === visible.length
  const pick = (pred: (j: Job) => boolean) => setSelected(new Set(visible.filter(pred).map((j) => j.id)))
  const toggleOne = (id: number) => setSelected((s) => {
    const n = new Set(s)
    if (n.has(id)) n.delete(id)
    else n.add(id)
    return n
  })
  const storesHere = Array.from(new Set(visible.map((j) => j.store)))

  const deleteSelected = async () => {
    const ids = picked.filter((j) => DELETABLE.includes(j.status)).map((j) => j.id)
    if (!ids.length) return
    if (!confirm(`Delete ${ids.length} product${ids.length === 1 ? "" : "s"} from this list? Nothing changes in Shopify.`)) return
    setBulk({ label: "Deleting", done: 0, total: ids.length })
    let deleted = 0
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200)
      try {
        const res = await fetch(`/api/listing-workflow?ids=${chunk.join(",")}`, { method: "DELETE" })
        const data = await res.json().catch(() => ({}))
        if (res.ok) deleted += data.deleted ?? chunk.length
      } catch { /* counted below */ }
      setBulk({ label: "Deleting", done: Math.min(i + 200, ids.length), total: ids.length })
    }
    setBulk(null)
    setSelected(new Set())
    setBulkMsg(deleted === ids.length ? `Deleted ${deleted}.` : `Deleted ${deleted} of ${ids.length}. Reload the page to see what is left.`)
    load()
  }

  // Same PATCH as the buttons on each product, one after another
  const runSelected = async (action: "approve" | "reject" | "draft" | "reopen", label: string, doneLabel: string, only: (j: Job) => boolean = () => true) => {
    const list = picked.filter(only)
    if (!list.length) return
    setBulk({ label, done: 0, total: list.length })
    let ok = 0
    for (let i = 0; i < list.length; i++) {
      try {
        const res = await fetch("/api/listing-workflow", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: list[i].id, action }),
        })
        const data = await res.json()
        if (res.ok && data?.id) { replace(data); ok++ }
      } catch { /* the product shows its error after reload */ }
      setBulk({ label, done: i + 1, total: list.length })
    }
    setBulk(null)
    setSelected(new Set())
    setBulkMsg(`${doneLabel}: ${ok} of ${list.length}${list.length < picked.length ? ` (${picked.length - list.length} skipped: not ready)` : ""}.`)
    load()
  }
  const pickedReady = picked.filter(gmcReady).length
  const pickedDeletable = picked.filter((j) => DELETABLE.includes(j.status)).length
  const chip = (active: boolean) => ({
    background: active ? "rgba(10,132,255,0.2)" : "rgba(255,255,255,0.04)",
    color: active ? "#cfe6ff" : "var(--text-muted)",
    border: `1px solid ${active ? "rgba(10,132,255,0.4)" : "rgba(255,255,255,0.08)"}`,
  })

  return (
    <div className="space-y-4">
      {/* Step strip */}
      <div className="glass rounded-2xl p-4">
        <div className="flex flex-wrap items-center gap-2 text-[11.5px] mb-3" style={{ color: "var(--text-dim)" }}>
          {["1 Paste product links", "2 Write new listing (GMC SEO prompt)", "3 GMC check + auto-fix", "4 You compare before and after", "5 Shopify draft", "6 Publish (max 10/day)"].map((s, i) => (
            <span key={i} className="flex items-center gap-2">
              <span className="px-2 py-1 rounded-md" style={{ background: "rgba(10,132,255,0.1)", color: "#64b5ff" }}>{s}</span>
              {i < 5 && <span>→</span>}
            </span>
          ))}
        </div>
        <div className="text-[13.5px] font-semibold mb-2" style={{ color: "var(--text)" }}>New products</div>
        {Object.entries(short).filter(([, x]) => x.items.length).map(([st, x]) => (
          <div key={st} className="rounded-lg px-3 py-2 mb-2 text-[12.5px] flex flex-wrap items-center gap-2" style={{ background: "rgba(255,159,10,0.08)", border: "1px solid rgba(255,159,10,0.35)", color: "var(--text-muted)" }}>
            <span><b style={{ color: "var(--text)" }}>{st} batch: {x.items.length} of {x.wanted} dropped out</b> ({x.items.map((g) => `${g.title.slice(0, 40)}: ${g.why}`).join(" · ")})</span>
            <button onClick={() => refill(st)} disabled={!!refilling || !!running}
              className="px-3 py-1 rounded-md font-semibold disabled:opacity-50" style={{ background: "#ff9f0a", color: "#111" }}>
              {refilling === st ? "Refilling…" : `Refill ${x.items.length}`}
            </button>
            <span style={{ color: "var(--text-dim)" }}>Picks {x.items.length} new product{x.items.length === 1 ? "" : "s"} for {st} with the batch planner&apos;s rules (links checked live), on the same go-live days, and writes the listings.</span>
          </div>
        ))}
        {refillMsg && (
          <div className="rounded-lg px-3 py-2 mb-2 text-[12.5px]" style={{ background: refillMsg.error ? "rgba(255,69,58,0.08)" : "rgba(48,209,88,0.08)", border: `1px solid ${refillMsg.error ? "rgba(255,69,58,0.35)" : "rgba(48,209,88,0.3)"}`, color: refillMsg.error ? "#ff6961" : "var(--text-muted)" }}>
            {refillMsg.store}: {refillMsg.text}
          </div>
        )}
        {Object.keys(waiting).length > 0 && (
          <div className="rounded-lg px-3 py-2 mb-2 text-[12.5px] flex flex-wrap items-center gap-2" style={{ background: "rgba(48,209,88,0.08)", border: "1px solid rgba(48,209,88,0.3)", color: "var(--text-muted)" }}>
            <span>From Product Ideas, waiting for a listing:</span>
            {Object.entries(waiting).map(([st, items]) => (
              <button key={st} onClick={() => { setStore(st); setUrls(items.map((x) => x.url).join("\n")) }}
                className="px-2.5 py-1 rounded-md font-semibold" style={{ background: store === st && urls ? "rgba(48,209,88,0.25)" : "rgba(255,255,255,0.06)", color: "var(--text)" }}>
                {items.length} for {st}
              </button>
            ))}
            <span style={{ color: "var(--text-dim)" }}>Click to put them in the box, then click Write listings. One store at a time.</span>
          </div>
        )}
        <textarea
          rows={3}
          value={urls}
          onChange={(e) => setUrls(e.target.value)}
          placeholder={"Paste Shopify product links, one per line\nhttps://store.com/products/linen-midi-dress"}
          className="w-full rounded-lg px-3 py-2 text-[12.5px] resize-y mb-2"
          style={input}
        />
        <div className="flex flex-wrap gap-2">
          <PillSelect label="Store" value={store} onChange={setStore} options={STORES} />
          <input
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional notes for the listing (e.g. real fabric: 100% linen)"
            className="flex-1 min-w-[200px] px-3 py-2 rounded-lg text-[12.5px]"
            style={input}
          />
          <button
            onClick={() => run()}
            disabled={!!running || !urls.trim()}
            className="px-4 py-2 rounded-lg text-[12.5px] font-semibold disabled:opacity-50"
            style={{ background: "linear-gradient(135deg, #0a84ff, #8b5cf6)", color: "#fff" }}
          >
            {running ? `Working… ${running.done}/${running.total}` : "Write listings"}
          </button>
        </div>
        <div className="text-[11.5px] mt-2" style={{ color: "var(--text-dim)" }}>
          Nothing goes to Shopify until you approve it. Approved products go in as a draft first. Putting drafts live is on <a href="/product-launch" className="underline">Product Launch</a>, max {limit} per store per day.
        </div>
      </div>

      {loadError && (
        <div className="rounded-lg px-3 py-2 text-[12.5px]" style={{ background: "rgba(255,69,58,0.1)", color: "#ff453a" }}>
          Could not load the list: {loadError}
        </div>
      )}

      {/* Queue */}
      <div className="glass rounded-2xl p-4">
        <div className="flex flex-wrap items-center gap-1.5 mb-3">
          {STAGES.map((s) => (
            <button
              key={s.key}
              onClick={() => setStage(s.key)}
              className="px-3 py-1.5 rounded-lg text-[12.5px] font-medium"
              style={{
                background: stage === s.key ? "rgba(10,132,255,0.2)" : "rgba(255,255,255,0.03)",
                color: stage === s.key ? "#cfe6ff" : "var(--text-muted)",
                border: `1px solid ${stage === s.key ? "rgba(10,132,255,0.4)" : "rgba(255,255,255,0.06)"}`,
              }}
            >
              {s.label} <span style={{ opacity: 0.6 }}>{counts[s.key]}</span>
            </button>
          ))}
          {stage === "review" && approvable.length > 0 && (
            <button
              onClick={approveAll}
              disabled={!!approving}
              className="px-3 py-1.5 rounded-lg text-[12.5px] font-semibold disabled:opacity-50"
              style={{ background: "#10b981", color: "#fff" }}
            >
              {approving ? `Approving… ${approving.done}/${approving.total}` : `Approve all (${approvable.length})`}
            </button>
          )}
          {stage === "approved" && approvedJobs.length > 0 && (
            <button
              onClick={pushAllDrafts}
              disabled={!!pushingAll || !draftable.length}
              title="Quoted products go in at the quote price (28-32% COGS). Not quoted yet: the competitor's price on the card; once USAdrop quotes it, the quote is its COGS and Resync USAdrop quotes puts the quote price on the draft. It goes live once quoted."
              className="px-3 py-1.5 rounded-lg text-[12.5px] font-semibold disabled:opacity-50"
              style={{ background: "#0ea5e9", color: "#fff" }}
            >
              {pushingAll ? `Pushing… ${pushingAll.done}/${pushingAll.total}` : `Put in Shopify as draft (${draftable.length})`}
            </button>
          )}
          {stage === "approved" && (unquotedDraftable > 0 || approvedJobs.length > draftable.length) && (
            <span className="text-[11.5px]" style={{ color: "#facc15" }}>
              {unquotedDraftable > 0 && `${unquotedDraftable} not quoted yet: they go in at the competitor's price; once USAdrop quotes them, the quote is their COGS and Resync USAdrop quotes puts the quote price on the draft (they go live once quoted).`}
              {approvedJobs.length > draftable.length && ` ${approvedJobs.length - draftable.length} can't go in: not in stock at USAdrop or no price.`}
            </span>
          )}
          {stage === "approved" && <QuoteResync onDone={() => load()} />}
          {pushMsg && <div className="w-full text-[11.5px]" style={{ color: pushMsg.includes("Not done") ? "#ff9f0a" : "#30d158" }}>{pushMsg}</div>}
          <div className="ml-auto flex items-center gap-2 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            <button onClick={syncNow} disabled={syncing} className="px-2.5 py-1 rounded-md font-semibold disabled:opacity-50" style={{ background: "rgba(255,255,255,0.06)", color: "var(--text)" }}
              title="Check every product here against its real status in Shopify (live, draft, archived or deleted). It also checks by itself every time the list loads, every 3 minutes while this page is open, and every hour in the background.">
              {syncing ? "Checking Shopify…" : "Sync with Shopify"}
            </button>
            <a href="/product-launch" className="px-3 py-1.5 rounded-lg text-[12px] font-semibold" style={{ background: "rgba(48,209,88,0.15)", color: "#30d158" }}
              title="Ready products and the batches per store and go-live day, with Publish">Product Launch →</a>
          </div>
        </div>
        {syncMsg && <div className="text-[11.5px] mb-2" style={{ color: "var(--text-dim)" }}>{syncMsg}</div>}
        {/* Selection bar: pick all or some, then delete or run this tab's action on them */}
        {canSelect && visible.length > 0 && (
          <div className="rounded-lg px-3 py-2 mb-3 flex flex-wrap items-center gap-2 text-[12.5px]" style={box}>
            <label className="flex items-center gap-2 cursor-pointer font-medium" style={{ color: "var(--text)" }}>
              <input type="checkbox" checked={allPicked} ref={(el) => { if (el) el.indeterminate = picked.length > 0 && !allPicked }} onChange={() => (allPicked ? setSelected(new Set()) : pick(() => true))} />
              Select all ({visible.length})
            </label>
            <span style={{ color: "var(--text-dim)" }}>or pick:</span>
            {storesHere.length > 1 && storesHere.map((s) => (
              <button key={s} onClick={() => pick((j) => j.store === s)} className="px-2 py-0.5 rounded-md" style={chip(false)}>
                {s} ({visible.filter((j) => j.store === s).length})
              </button>
            ))}
            {stage === "review" && (
              <>
                <button onClick={() => pick(gmcReady)} className="px-2 py-0.5 rounded-md" style={chip(false)}>GMC ok ({visible.filter(gmcReady).length})</button>
                <button onClick={() => pick((j) => !gmcReady(j))} className="px-2 py-0.5 rounded-md" style={chip(false)}>To fix / errors ({visible.filter((j) => !gmcReady(j)).length})</button>
              </>
            )}
            {picked.length > 0 && (
              <button onClick={() => setSelected(new Set())} className="px-2 py-0.5 rounded-md" style={chip(false)}>Clear</button>
            )}

            <div className="ml-auto flex flex-wrap items-center gap-2">
              <span style={{ color: picked.length ? "#cfe6ff" : "var(--text-dim)" }}>{picked.length} selected</span>
              {bulk ? (
                <span className="font-semibold" style={{ color: "#64b5ff" }}>{bulk.label}… {bulk.done}/{bulk.total}</span>
              ) : picked.length > 0 && (
                <>
                  {stage === "review" && (
                    <>
                      <button onClick={() => runSelected("approve", "Approving", "Approved", gmcReady)} disabled={!pickedReady} title={!pickedReady ? "None of the selected products pass the GMC check and have a price" : ""} className="px-3 py-1 rounded-lg font-semibold disabled:opacity-40" style={{ background: "#10b981", color: "#fff" }}>
                        Approve ({pickedReady})
                      </button>
                      <button onClick={() => runSelected("reject", "Rejecting", "Rejected")} className="px-3 py-1 rounded-lg font-medium" style={{ background: "rgba(148,163,184,0.12)", color: "#cbd5e1" }}>
                        Reject ({picked.length})
                      </button>
                    </>
                  )}
                  {stage === "approved" && (
                    <button onClick={() => runSelected("draft", "Pushing", "Put in Shopify as draft", draftReady)} className="px-3 py-1 rounded-lg font-semibold" style={{ background: "#0ea5e9", color: "#fff" }}>
                      Put in Shopify as draft ({picked.filter(draftReady).length})
                    </button>
                  )}
                  {(stage === "approved" || stage === "rejected") && (
                    <button onClick={() => runSelected("reopen", "Moving", "Moved back to Check")} className="px-3 py-1 rounded-lg font-medium" style={{ background: "rgba(255,255,255,0.06)", color: "var(--text)" }}>
                      Back to check ({picked.length})
                    </button>
                  )}
                  <button onClick={deleteSelected} disabled={!pickedDeletable} className="px-3 py-1 rounded-lg font-semibold disabled:opacity-40" style={{ background: "rgba(255,69,58,0.15)", color: "#ff453a", border: "1px solid rgba(255,69,58,0.3)" }}>
                    Delete ({pickedDeletable})
                  </button>
                </>
              )}
            </div>
            {bulkMsg && !bulk && <div className="w-full text-[11.5px]" style={{ color: "var(--text-dim)" }}>{bulkMsg} Delete only removes products from this list. Nothing changes in Shopify.</div>}
          </div>
        )}
        {visible.length === 0 && (
          <div className="text-[12.5px] py-4" style={{ color: "var(--text-dim)" }}>Nothing here.</div>
        )}
        <div className="space-y-2">
          {visible.map((j) => (
            <JobCard
              key={j.id}
              job={j}
              open={openId === j.id}
              onToggle={() => setOpenId(openId === j.id ? null : j.id)}
              onChange={replace}
              onReload={load}
              checked={canSelect ? selected.has(j.id) : undefined}
              onCheck={() => toggleOne(j.id)}
            />
          ))}
        </div>
      </div>
    </div>
  )
}

const SYMBOL: Record<string, string> = { EUR: "€", GBP: "£", USD: "$", AUD: "A$" }
const STORE_CUR: Record<string, string> = { "Walsh & Farley": "EUR", "Carter & Collins": "GBP", "Susan & Allen": "USD", "Helen Downey": "AUD" }
// "Resync USAdrop quotes" (owner, 16 Dec 2026): reads USAdrop's quotes again. Approved listings pick up a new quote
// (price + draft button), and Shopify drafts made here are compared with their quote. Price changes on drafts are
// shown first and only go to Shopify when you click Apply (drafts only, read back; live products are never touched).
type ResyncRow = { id: number; store: string; title: string; now_price: number | null; now_compare: number | null; new_price: number | null; new_compare: number | null; status: string; done?: string; error?: string }
export function QuoteResync({ onDone }: { onDone: () => void }) {
  const [busy, setBusy] = useState<"check" | "apply" | null>(null)
  const [res, setRes] = useState<{ asked: number; cogs?: number; approved: number; rows: ResyncRow[] } | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const call = async (apply?: number[]) => {
    setBusy(apply ? "apply" : "check"); setErr(null)
    try {
      const r = await fetch("/api/listing-workflow", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "quote_resync", ...(apply ? { apply } : {}) }) })
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      setRes(j); onDone()
    } catch (e) { setErr(e instanceof Error ? e.message : String(e)) }
    setBusy(null)
  }
  const changes = res?.rows.filter((r) => r.status === "change") || []
  const f = (n: number | null) => (n == null ? "none" : n.toFixed(2))
  return (
    <div className="w-full mt-1">
      <button onClick={() => call()} disabled={!!busy} className="px-3 py-1.5 rounded-lg text-[12.5px] font-semibold disabled:opacity-50" style={{ background: "rgba(250,204,21,0.15)", color: "#facc15", border: "1px solid rgba(250,204,21,0.35)" }}>
        {busy === "check" ? "Reading USAdrop's quotes…" : "Resync USAdrop quotes"}
      </button>
      {err && <span className="text-[12px] ml-2" style={{ color: "#ff453a" }}>{err}</span>}
      {res && (
        <div className="mt-2 text-[12px] rounded-lg p-2.5" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.08)" }}>
          <div style={{ color: "var(--text-dim)" }}>
            Approved: {res.approved} checked{res.asked ? `, ${res.asked} newly put on Ready for quotation` : ""} (their price follows the quote). Drafts in Shopify: {res.rows.length} checked, {changes.length} need the quote price.{res.cogs ? ` ${res.cogs} product${res.cogs === 1 ? "" : "s"} in Shopify got the quote as COGS.` : ""}
          </div>
          {res.rows.filter((r) => r.status !== "matches the quote").map((r) => (
            <div key={r.id} className="py-1 border-t mt-1" style={{ borderColor: "rgba(255,255,255,0.06)" }}>
              {r.store} · {r.title.slice(0, 70)} · now {f(r.now_price)}{r.now_compare ? ` (was ${f(r.now_compare)})` : ""}
              {r.new_price != null && <> → <b>{f(r.new_price)}</b>{r.new_compare ? ` (was ${f(r.new_compare)}, ${Math.round((1 - r.new_price / r.new_compare) * 100)}% off)` : " (no compare-at)"}</>}
              {" · "}<span style={{ color: r.error ? "#ff453a" : r.status === "changed" ? "#30d158" : r.status === "change" ? "#facc15" : "var(--text-dim)" }}>{r.error || r.done || r.status}</span>
            </div>
          ))}
          {changes.length > 0 && (
            <button onClick={() => call(changes.map((r) => r.id))} disabled={!!busy} className="mt-2 px-3 py-1.5 rounded-lg font-semibold disabled:opacity-50" style={{ background: "#0ea5e9", color: "#fff" }}>
              {busy === "apply" ? "Changing drafts…" : `Apply the quote price to these ${changes.length} draft${changes.length === 1 ? "" : "s"}`}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

function PlannedDay({ date }: { date: string }) {
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" })
  const label = new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
  const [txt, color] = date < today ? [`go live: ${label} (overdue)`, "#ff453a"] : date === today ? ["go live: today", "#30d158"] : [`go live: ${label}`, "#64b5ff"]
  return <span className="font-semibold" style={{ color }}>{txt} · </span>
}

const offOf = (price: number, compareAt: number) => Math.round((1 - price / compareAt) * 100)

// The compare-at the draft will get, with its % off, next to the price (owner, 16 Dec 2026: "show compare price here
// and also the %"). Quoted by USAdrop: the quote's price and compare-at; before that: the competitor-based ones.
function CompareAt({ job }: { job: Job }) {
  const q = job.quote?.status === "quoted" && job.quote.sale != null ? job.quote : null
  const c = SYMBOL[(q?.currency || STORE_CUR[job.store]) ?? ""] || ""
  const price = q ? q.sale : job.price
  const cmp = q ? q.compare_at : job.launch_compare_at ?? null
  const b = job.before
  const theirs = b?.compareAt && (b.srcPrice ?? b.price) ? offOf(Number(b.srcPrice ?? b.price), b.compareAt) : null
  return (
    <div className="flex items-center gap-2 mt-2 text-[12px]">
      <span className="text-[10.5px] uppercase tracking-wide" style={{ color: "var(--text-dim)" }}>Compare-at</span>
      <span className="rounded-md px-2 py-1 font-medium" style={{ background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.08)", color: cmp ? "var(--text)" : "var(--text-dim)" }}>
        {cmp && price ? `${c}${cmp.toFixed(2)}` : "none"}
      </span>
      <span className="font-semibold" style={{ color: cmp ? "#30d158" : "var(--text-dim)" }}>{cmp && price ? `${offOf(price, cmp)}% off` : "no sale"}</span>
      <span className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>
        competitor: {theirs != null ? `${theirs}% off` : "no sale"} · picked at random from none / 40 / 50 / 60 / 70%, leaning to the competitor&apos;s{q ? " · from USAdrop's quote price" : ""}.
      </span>
    </div>
  )
}

function QuotePrice({ job }: { job: Job }) {
  const q = job.quote
  const c0 = SYMBOL[STORE_CUR[job.store] || ""] || ""
  // Before USAdrop quotes: the competitor's price in our currency, …4.95/9.95 (job.price)
  const launch = job.price ? <span style={{ color: "#30d158" }}>price {c0}{job.price.toFixed(2)}{job.launch_compare_at ? ` (was ${c0}${job.launch_compare_at.toFixed(2)}, ${offOf(job.price, job.launch_compare_at)}% off)` : " (no compare-at)"}</span> : <span style={{ color: "#facc15" }}>no price (competitor currency unknown)</span>
  if (q?.status === "no_stock") return <span style={{ color: "#ff453a" }}>USAdrop: not in stock</span>
  if (!q || q.status === "waiting" || q.sale == null) return <>{launch}{q?.status === "waiting" ? <span> · USAdrop quote pending</span> : null}</>
  const c = SYMBOL[q.currency || ""] || ""
  return (
    <span style={{ color: "#30d158" }}>
      price {c}{q.sale.toFixed(2)}{q.compare_at ? ` (was ${c}${q.compare_at.toFixed(2)}, ${offOf(q.sale, q.compare_at)}% off)` : " (no compare-at)"} · {q.cogs_pct}% COGS
    </span>
  )
}

function JobCard({ job, open, onToggle, onChange, onReload, checked, onCheck }: {
  job: Job; open: boolean; onToggle: () => void; onChange: (j: Job) => void; onReload: () => void
  checked?: boolean // undefined = no checkbox on this tab
  onCheck?: () => void
}) {
  const st = STATUS_STYLE[job.status]
  const issues = job.before && job.after
    ? checkListing({ ...job.after, price: job.price, images: job.before.images, variants: job.before.variants },
      `${job.before.title} ${job.before.description} ${job.before.productType} ${job.before.tags.join(" ")}`)
    : []
  const critical = issues.filter((i) => i.level === "critical").length
  const warnings = issues.length - critical

  return (
    <div className="rounded-xl" style={{ ...box, ...(checked ? { border: "1px solid rgba(10,132,255,0.45)", background: "rgba(10,132,255,0.06)" } : {}) }}>
      <div className="flex items-center">
      {checked !== undefined && (
        <label className="pl-3 py-3 cursor-pointer flex items-center" title="Select">
          <input type="checkbox" checked={checked} onChange={onCheck} aria-label={`Select ${job.after?.title || job.before?.title || "product"}`} />
        </label>
      )}
      <button onClick={onToggle} className="flex-1 min-w-0 flex items-center gap-3 p-2.5 text-left" aria-expanded={open}>
        {job.before?.images[0] ? (
          <img src={job.before.images[0]} alt="" className="w-11 h-11 rounded-lg object-cover shrink-0" />
        ) : (
          <div className="w-11 h-11 rounded-lg shrink-0" style={{ background: "rgba(255,255,255,0.05)" }} />
        )}
        <div className="flex-1 min-w-0">
          <div className="text-[13.5px] font-medium truncate" style={{ color: "var(--text)" }}>
            {job.after?.title || job.before?.title || job.source_url}
          </div>
          <div className="text-[11.5px] truncate" style={{ color: "var(--text-dim)" }}>
            {job.planned_live && job.status !== "published" && <PlannedDay date={job.planned_live} />}{job.store} · <QuotePrice job={job} /> · {job.before?.price ? `competitor ${job.before.price}${job.before.currency ? ` ${job.before.currency}` : ""}` : "no competitor price"} · {new URL(job.source_url).hostname}{job.before?.switchedFrom ? <span style={{ color: "#facc15" }}> (the product was gone at {(() => { try { return new URL(job.before!.switchedFrom!).hostname } catch { return job.before!.switchedFrom } })()}, so it was read here)</span> : null}
          </div>
        </div>
        {job.after && (
          <span className="text-[11.5px] px-2 py-0.5 rounded-full shrink-0" style={{
            background: critical ? "rgba(255,69,58,0.15)" : "rgba(48,209,88,0.12)",
            color: critical ? "#ff453a" : "#30d158",
          }}>
            {critical ? `GMC: ${critical} to fix` : warnings ? `GMC ok · ${warnings} tips` : "GMC ok"}
          </span>
        )}
        <span className="text-[11.5px] px-2 py-0.5 rounded-full shrink-0" style={{ background: `${st.color}22`, color: st.color }}>{st.label}</span>
      </button>
      </div>
      {open && <JobDetail job={job} issues={issues} onChange={onChange} onReload={onReload} />}
    </div>
  )
}

function JobDetail({ job, issues, onChange, onReload }: { job: Job; issues: GmcIssue[]; onChange: (j: Job) => void; onReload: () => void }) {
  const [title, setTitle] = useState(job.after?.title || "")
  const [description, setDescription] = useState(job.after?.description || "")
  const [features, setFeatures] = useState((job.after?.features || []).join("\n"))
  const [price, setPrice] = useState(job.price != null ? String(job.price) : "")
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(job.status === "error" ? job.error : null)
  const [regenNotes, setRegenNotes] = useState("")
  // The link's store is closed or the product is gone: the same product on competitor stores that are online
  // (16 Dec 2026: timothyhenry-california.com closed; the blazer was live on aria-boutique.com and valoranewyork.com)
  const closedSource = job.status === "error" && /^(This store is closed|This product is gone)|returned (402|404) for the product/.test(job.error || "")
  const [alts, setAlts] = useState<{ url: string; domain: string; title: string; price: number | null; currency: string | null }[] | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => {
    if (!closedSource) { setAlts(null); return }
    let off = false
    fetch(`/api/listing-workflow?alternatives=${job.id}`, { cache: "no-store" })
      .then((r) => r.json()).then((d) => { if (!off) setAlts(d.alternatives || []) }, () => { if (!off) setAlts([]) })
    return () => { off = true }
  }, [closedSource, job.id, job.source_url])

  useEffect(() => {
    setTitle(job.after?.title || "")
    setDescription(job.after?.description || "")
    setFeatures((job.after?.features || []).join("\n"))
    setPrice(job.price != null ? String(job.price) : "")
  }, [job.after, job.price])

  const draft: GeneratedListing = {
    title,
    description,
    features: features.split("\n").map((f) => f.trim()).filter(Boolean),
    fileNames: job.after?.fileNames || [],
  }
  const dirty = !!job.after && (title !== job.after.title || description !== job.after.description ||
    features !== job.after.features.join("\n") || price !== (job.price != null ? String(job.price) : ""))
  const liveIssues = job.before ? checkListing({ ...draft, price: price ? Number(price) : null, images: job.before.images, variants: job.before.variants },
    `${job.before.title} ${job.before.description} ${job.before.productType} ${job.before.tags.join(" ")}`) : issues
  const ready = isReady(liveIssues)
  const editable = job.status === "review" || job.status === "approved"

  const act = async (action: string, extra: Record<string, unknown> = {}) => {
    setBusy(action)
    setErr(null)
    try {
      const res = await fetch("/api/listing-workflow", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: job.id, action, ...extra }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      onChange(data)
      if (data.status === "error") setErr(data.error)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
    setBusy(null)
  }
  const save = () => act("save", { after: draft, price: price === "" ? null : Number(price) })
  const saveThen = async (next: string) => {
    if (dirty) await save()
    await act(next)
  }
  const remove = async () => {
    if (!confirm("Delete this product from the list? Nothing changes in Shopify.")) return
    await fetch(`/api/listing-workflow?id=${job.id}`, { method: "DELETE" })
    onReload()
  }

  const b = job.before
  const field = "text-[10.5px] font-semibold uppercase tracking-wider mb-1"
  const btn = (bg: string, color: string) => ({ background: bg, color })

  return (
    <div className="px-3 pb-3 text-[12.5px]" style={{ color: "var(--text)" }}>
      {err && <div className="rounded-lg px-3 py-2 mb-3" style={{ background: "rgba(255,69,58,0.1)", color: "#ff453a" }}>{err}</div>}
      {closedSource && (
        <div className="rounded-lg px-3 py-2 mb-3" style={{ background: "rgba(10,132,255,0.07)", border: "1px solid rgba(10,132,255,0.25)" }}>
          {alts === null ? (
            <span style={{ color: "var(--text-dim)" }}>Looking for the same product on stores that are online…</span>
          ) : alts.length === 0 ? (
            <span style={{ color: "var(--text-dim)" }}>Not found on another store in the last 2 days of competitor scans. Paste another store&apos;s link for this product above.</span>
          ) : (
            <>
              <div className="mb-1.5" style={{ color: "var(--text-muted)" }}>Same product on stores that are online (competitor scan). Pick one: the listing is written again from it and its price sets ours.</div>
              {alts.map((a) => (
                <div key={a.url} className="flex flex-wrap items-center gap-2 py-1">
                  <button
                    onClick={() => { setPicked(a.url); act("use_link", { url: a.url }) }}
                    disabled={!!busy}
                    className="px-2.5 py-1 rounded-lg font-medium"
                    style={btn("rgba(10,132,255,0.2)", "#cfe6ff")}
                  >
                    {busy === "use_link" && picked === a.url ? "Writing…" : "Use this link"}
                  </button>
                  <a href={safeHref(a.url)} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--text)" }}>{a.domain}</a>
                  <span style={{ color: "var(--text-dim)" }}>{a.title} · {a.price != null ? `${a.price.toFixed(2)} ${a.currency || ""}` : "no price"}</span>
                </div>
              ))}
            </>
          )}
        </div>
      )}

      {b && (
        <>
          {/* Images */}
          <div className="flex gap-1.5 overflow-x-auto mb-3 pb-1">
            {b.images.slice(0, 12).map((src, i) => (
              <div key={src} className="shrink-0 text-center">
                <img src={src} alt="" className="w-20 h-20 rounded-lg object-cover" />
                <div className="text-[9.5px] mt-0.5 w-20 truncate" style={{ color: "var(--text-dim)" }} title={draft.fileNames[i]}>
                  {draft.fileNames[i] || "—"}
                </div>
              </div>
            ))}
          </div>

          {/* Before / After */}
          <div className="grid md:grid-cols-2 mb-4 gap-std">
            <div className="rounded-lg p-3" style={box}>
              <div className={field} style={{ color: "var(--text-dim)" }}>Before · <a href={safeHref(b.url)} target="_blank" rel="noreferrer" className="underline">source</a></div>
              <div className="font-medium mb-1">{b.title}</div>
              <div className="text-[10.5px] mb-2" style={{ color: "var(--text-dim)" }}>{b.title.length} characters</div>
              <div className="leading-relaxed mb-2 max-h-[180px] overflow-y-auto" style={{ color: "var(--text-muted)" }}>{b.description || "(no description)"}</div>
              <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                Price {b.price ?? "—"}{b.currency ? ` ${b.currency}` : ""} · {b.variants.length} variant{b.variants.length === 1 ? "" : "s"}
                {b.options.length ? ` · ${b.options.map((o) => `${o.name}: ${o.values.slice(0, 6).join(", ")}${o.values.length > 6 ? "…" : ""}`).join(" | ")}` : ""}
              </div>
            </div>

            <div className="rounded-lg p-3" style={{ ...box, border: "1px solid rgba(10,132,255,0.3)" }}>
              <div className={field} style={{ color: "#64b5ff" }}>After · Ascend SOP {editable ? "(you can edit)" : ""}</div>
              {job.after ? (
                <>
                  <input value={title} onChange={(e) => setTitle(e.target.value)} disabled={!editable} className="w-full rounded-md px-2 py-1.5 font-medium mb-1" style={input} />
                  <div className="text-[10.5px] mb-2" style={{ color: title.length > 100 || title.length < 70 ? "#facc15" : "var(--text-dim)" }}>{title.length} characters (SOP 70–100)</div>
                  <textarea value={description} onChange={(e) => setDescription(e.target.value)} disabled={!editable} rows={5} className="w-full rounded-md px-2 py-1.5 leading-relaxed mb-2" style={input} />
                  <div className={field} style={{ color: "var(--text-dim)" }}>Key features (one per line)</div>
                  <textarea value={features} onChange={(e) => setFeatures(e.target.value)} disabled={!editable} rows={3} className="w-full rounded-md px-2 py-1.5 mb-2" style={input} />
                  <div className="flex items-center gap-2">
                    <span className={field} style={{ color: "var(--text-dim)", marginBottom: 0 }}>Your price</span>
                    <input value={price} onChange={(e) => setPrice(e.target.value)} disabled={!editable} inputMode="decimal" className="w-24 rounded-md px-2 py-1" style={input} />
                    <span className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>
                      The competitor's price of this product in our currency (today's ECB rate), rounded up to 4.95 / 9.95. Quoted by USAdrop: the draft gets the quote price (28-32% COGS) instead. Drafted before the quote: Resync USAdrop quotes puts the quote price on the draft later.
                    </span>
                  </div>
                  <CompareAt job={job} />
                </>
              ) : (
                <div style={{ color: "var(--text-dim)" }}>{job.status === "working" ? "Writing the new listing…" : "No listing yet."}</div>
              )}
            </div>
          </div>

          {/* GMC check */}
          {job.after && (
            <div className="rounded-lg p-3 mb-3" style={{ ...box, border: `1px solid ${ready ? "rgba(48,209,88,0.25)" : "rgba(255,69,58,0.3)"}` }}>
              <div className={field} style={{ color: ready ? "#30d158" : "#ff453a" }}>
                GMC check before launch · {ready ? "ready to list" : "fix the red items before you approve"}
              </div>
              {job.after.check && <div className="mb-1" style={{ color: "var(--text-dim)" }}>{job.after.check}</div>}
              {liveIssues.length === 0 ? (
                <div style={{ color: "#30d158" }}>No issues found.</div>
              ) : (
                <ul className="space-y-1">
                  {liveIssues.map((i, k) => (
                    <li key={k} className="flex gap-2">
                      <span style={{ color: i.level === "critical" ? "#ff453a" : "#facc15" }}>{i.level === "critical" ? "●" : "○"}</span>
                      <span><b>{i.field}:</b> {i.message} <span style={{ color: "var(--text-dim)" }}>({i.source})</span></span>
                    </li>
                  ))}
                </ul>
              )}
              <div className="text-[10.5px] mt-2" style={{ color: "var(--text-dim)" }}>
                Checked here: text, title, price, images. Not checked here: GTIN/brand, shipping settings, landing page. Merchant Center checks those after the feed updates.
              </div>
            </div>
          )}
        </>
      )}

      {/* Actions */}
      <div className="flex flex-wrap items-center gap-2">
        {job.status === "error" && (
          <button onClick={() => act("retry")} disabled={!!busy} className="px-3 py-1.5 rounded-lg font-medium" style={btn("rgba(10,132,255,0.2)", "#cfe6ff")}>
            {busy === "retry" ? "Retrying…" : "Retry"}
          </button>
        )}
        {editable && (
          <>
            <button onClick={save} disabled={!dirty || !!busy} className="px-3 py-1.5 rounded-lg font-medium disabled:opacity-40" style={btn("rgba(255,255,255,0.06)", "var(--text)")}>
              {busy === "save" ? "Saving…" : "Save edits"}
            </button>
            <input value={regenNotes} onChange={(e) => setRegenNotes(e.target.value)} placeholder="What to change (optional)" className="px-2 py-1.5 rounded-lg min-w-[160px]" style={input} />
            <button onClick={() => act("regenerate", { notes: regenNotes || undefined })} disabled={!!busy} className="px-3 py-1.5 rounded-lg font-medium" style={btn("rgba(139,92,246,0.15)", "#c4b5fd")}>
              {busy === "regenerate" ? "Rewriting…" : "Rewrite"}
            </button>
          </>
        )}
        {job.status === "review" && (
          <>
            <button onClick={() => act("reject")} disabled={!!busy} className="px-3 py-1.5 rounded-lg font-medium" style={btn("rgba(148,163,184,0.12)", "#cbd5e1")}>Reject</button>
            <button
              onClick={() => saveThen("approve")}
              disabled={!!busy || !ready || !price}
              title={!ready ? "Fix the red GMC items first" : !price ? "Set a price first" : ""}
              className="px-4 py-1.5 rounded-lg font-semibold disabled:opacity-40"
              style={btn("#10b981", "#fff")}
            >
              {busy === "approve" ? "Approving…" : "Approve"}
            </button>
          </>
        )}
        {job.status === "approved" && (
          <>
            <button onClick={() => act("reopen")} disabled={!!busy} className="px-3 py-1.5 rounded-lg font-medium" style={btn("rgba(255,255,255,0.06)", "var(--text)")}>Back to check</button>
            <button onClick={() => saveThen("draft")} disabled={!!busy || !draftReady(job)} title={quoteReady(job) ? "At USAdrop's quote price (28-32% COGS)" : draftReady(job) ? "Not quoted yet: at the competitor's price. Once USAdrop quotes it, the quote is its COGS and Resync USAdrop quotes puts the quote price on the draft. It goes live once quoted." : job.quote?.status === "no_stock" ? "USAdrop says it's not in stock" : "Set a price first"} className="px-4 py-1.5 rounded-lg font-semibold disabled:opacity-50" style={btn("#0ea5e9", "#fff")}>
              {busy === "draft" ? "Creating…" : job.quote?.status === "no_stock" ? "USAdrop: not in stock" : quoteReady(job) ? "Put in Shopify as draft" : "Put in Shopify as draft (competitor price)"}
            </button>
          </>
        )}
        {err && <span className="text-[12px] px-2 py-1 rounded-md" style={{ background: "rgba(255,69,58,0.1)", color: "#ff453a" }}>{err}</span>}
        {job.status === "in_shopify" && (
          <button onClick={() => act("publish")} disabled={!!busy || job.quote?.status === "waiting" || job.quote?.status === "no_stock"}
            title={job.quote?.status === "waiting" ? "Waiting for USAdrop's quote: it goes live once quoted (Resync USAdrop quotes → Apply puts the quote price on the draft first)" : job.quote?.status === "no_stock" ? "USAdrop says it's not in stock" : ""}
            className="px-4 py-1.5 rounded-lg font-semibold disabled:opacity-50" style={btn("#22c55e", "#fff")}>
            {busy === "publish" ? "Publishing…" : job.quote?.status === "waiting" ? "Publish once quoted" : job.quote?.status === "no_stock" ? "USAdrop: not in stock" : "Publish (put live)"}
          </button>
        )}
        {job.status === "rejected" && (
          <button onClick={() => act("reopen")} disabled={!!busy} className="px-3 py-1.5 rounded-lg font-medium" style={btn("rgba(255,255,255,0.06)", "var(--text)")}>Back to check</button>
        )}
        {job.shopify_admin_url && (
          <a href={job.shopify_admin_url} target="_blank" rel="noreferrer" className="px-3 py-1.5 rounded-lg font-medium underline" style={{ color: "#7dd3fc" }}>
            Open in Shopify ↗
          </a>
        )}
        {job.status !== "published" && job.status !== "in_shopify" && (
          <button onClick={remove} className="ml-auto text-[11.5px] px-2 py-1 rounded" style={{ color: "#ff453a" }}>Delete</button>
        )}
        {job.notes && (job.status === "published" || job.status === "in_shopify") && <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{job.notes}</span>}
      </div>
    </div>
  )
}
