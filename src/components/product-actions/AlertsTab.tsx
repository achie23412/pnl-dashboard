"use client"
import { useEffect, useMemo, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FixBanner } from "@/components/FixBanner"
import { FeedLimitBar } from "@/components/FeedLimitBar"
import { useChangeFacts, PriorityCell, PRIORITY_HELP } from "@/components/ChangePriority"
import { scoreChange, factKey, type Priority } from "@/lib/change-priority"
import { FilterBar } from "@/components/PillSelect"
import { Badge, Button, Notice, Loading, EmptyState, SectionLabel } from "@/components/ui"
import { SHOPIFY_STORES, STORE_COLORS } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"

const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
const signOf = (store: string) => SIGN[STORE_CURRENCY[store] || "EUR"] || ""
import { useLiveReload } from "@/lib/live"
import { buildAlerts, disapprovedAlerts, alertDoneKey, alertState, planToday, batchOverrideToday, BATCH_OVERRIDE, actionOf, onePerProduct, ACTION_LABEL, priceAlerts, ladderAlerts, listingAlerts, duplicateAlerts, variantPriceAlerts, type DuplicateInput, type ListingInput, type PriceSuggestionInput, type LadderInput, type ActionKind, type ProductFacts, type Room, type Alert, type ApplyPayload, type DisapprovedInput, type Severity, type StoreWindow, type WindowProduct } from "@/lib/product-alerts"

const SEV: Record<Severity, { label: string; color: string; tone: "red" | "amber" | "blue" }> = {
  critical: { label: "Critical", color: "var(--red)", tone: "red" },
  warning: { label: "Warning", color: "var(--orange)", tone: "amber" },
  info: { label: "Info", color: "var(--blue)", tone: "blue" },
}

const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)

async function loadWindow(from: string, to: string) {
  const res = await fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`)
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
  return json as { products: WindowProduct[]; stores: StoreWindow[]; errors?: string[] }
}

function shopifyLink(a: Alert) {
  const cfg = SHOPIFY_STORES[a.store]
  if (!cfg || !a.product_ids[0]) return null
  return `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/products/${a.product_ids[0]}`
}

// "Done" is stored per alert (store + product + rule) and never reopens. An alert also closes by
// itself once Shopify shows the product as draft / archived (hourly feed check).
const doneKey = alertDoneKey
const doneBase = (k: string) => k.replace(/:[^:]*$/, "")
const fmtWhen = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null)

export function AlertsTab() {
  const [alerts, setAlerts] = useState<Alert[]>([])
  const [monitored, setMonitored] = useState(0)
  // All live products (Shopify, all stores), so the card shows "723 of 1,184 live"
  const [liveTotal, setLiveTotal] = useState<number | null>(null)
  useEffect(() => {
    fetch("/api/store-summary").then((r) => (r.ok ? r.json() : null)).then((j) => { const n = Number(j?.total?.live ?? j?.live); if (n > 0) setLiveTotal(n) }).catch(() => {})
  }, [])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set())
  const [showDone, setShowDone] = useState(false)
  const [facts, setFacts] = useState<ProductFacts>({})
  const [room, setRoom] = useState<Record<string, Room>>({})
  const [factsError, setFactsError] = useState<string | null>(null)
  // "Approve and apply": tick fixes in today's batch, then one click makes them in Shopify
  const [picked, setPicked] = useState<Set<string>>(new Set())
  // A running Approve and apply: counts only what Shopify CONFIRMED (owner, 11 Dec 2026: the old counter showed what
  // was sent, and applied rows vanished, so it looked like nothing was applied)
  const [run, setRun] = useState<{ store: string; total: number; ok: number; failed: number; busy: Set<string>; queued: Set<string> } | null>(null)
  // Today's applied fixes stay in the batch as green rows (kept in this browser for the day, so a reload keeps them)
  type AppliedRow = { ok: boolean; msg: string; store?: string; product?: string; kind?: ActionKind; at?: string }
  const appliedKey = `pa-applied-${new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date())}`
  const [applied, setAppliedRaw] = useState<Record<string, AppliedRow>>({})
  useEffect(() => { try { setAppliedRaw(JSON.parse(localStorage.getItem(appliedKey) || "{}")) } catch {} }, [appliedKey])
  const setApplied = (f: (p: Record<string, AppliedRow>) => Record<string, AppliedRow>) => setAppliedRaw((p) => {
    const n = f(p)
    try { localStorage.setItem(appliedKey, JSON.stringify(n)) } catch {}
    return n
  })
  // Shared with every tab/device: runs in progress and what really changed in Shopify today (api/product-actions/run)
  type SharedRun = { store: string; total: number; ok: number; failed: number; busy: string[]; queued: string[]; results: Record<string, { ok: boolean; msg: string }> }
  type ChangedRow = { product_id: string; title: string | null; kind: string; old_value: string | null; new_value: string | null; reason: string | null; applied_at: string | null }
  const [shared, setShared] = useState<{ runs: SharedRun[]; changed: Record<string, ChangedRow[]> }>({ runs: [], changed: {} })
  const loadShared = () => fetch("/api/product-actions/run", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) setShared({ runs: j.runs || [], changed: j.changed || {} }) }).catch(() => {})
  const otherRunning = shared.runs.some((r) => r.store !== run?.store)
  useEffect(() => {
    loadShared()
    const t = setInterval(loadShared, run || otherRunning ? 5000 : 30000)
    return () => clearInterval(t)
  }, [!!run, otherRunning]) // eslint-disable-line react-hooks/exhaustive-deps
  // The run for one store: this tab's own, else one running in another tab or device
  const runFor = (store: string) => {
    if (run?.store === store) return { ...run, remote: false }
    const r = shared.runs.find((x) => x.store === store)
    return r ? { store, total: r.total, ok: r.ok, failed: r.failed, busy: new Set(r.busy), queued: new Set(r.queued), results: r.results, remote: true } : null
  }
  const anyRun = !!run || shared.runs.length > 0
  // A product changed in Shopify today (feed_changes, every device): its batch row shows green, also when the run that
  // made it was cut off before it could mark it done (owner, 11 Dec 2026)
  const changedToday = useMemo(() => {
    const m = new Map<string, ChangedRow>()
    for (const [st, list] of Object.entries(shared.changed)) for (const c of list) {
      m.set(`${st}|${c.product_id}`, c)
      if (c.title) m.set(`${st}|${c.title.toLowerCase()}`, c)
    }
    return m
  }, [shared.changed])
  const changedOf = (a: Alert) => changedToday.get(`${a.store}|${a.product_ids[0] || ""}`) || (a.product ? changedToday.get(`${a.store}|${a.product.toLowerCase()}`) : undefined)
  const postRun = (st: { store: string; total: number; ok: number; failed: number; busy: Set<string>; queued: Set<string> }, results: Record<string, { ok: boolean; msg: string }>, finished = false) => (
    window.dispatchEvent(new CustomEvent("apply-run", { detail: { store: st.store, total: st.total, ok: st.ok, failed: st.failed, finished } })),
    fetch("/api/product-actions/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store: st.store, total: st.total, ok: st.ok, failed: st.failed, busy: Array.from(st.busy), queued: Array.from(st.queued), results, finished }) }).catch(() => {}))
  const appliedOk = (store: string) => Object.values(applied).filter((x) => x.ok && x.store === store).length
  // Don't let the tab close halfway through a run
  useEffect(() => {
    ;(window as unknown as { __applyRunning?: boolean }).__applyRunning = !!run // the auto-update reload waits for this
    if (!run) return
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = "" }
    window.addEventListener("beforeunload", h)
    return () => window.removeEventListener("beforeunload", h)
  }, [run])
  // Price Ladder steps that are ready (7+ days, orders held): they go to Shopify by themselves in the next morning run, first
  const [ladderDaily, setLadderDaily] = useState<Record<string, number>>({})
  // Batch rows opened to read what changes and why
  const [openRow, setOpenRow] = useState<Set<string>>(new Set())
  const toggleRow = (id: string) => setOpenRow((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  // What exactly happens in Shopify when this fix is applied
  const changeText = (a: Alert): string => {
    const ap = applyOf(a)
    const c = signOf(a.store)
    if (!ap) return `${a.issue}. Done by hand: ${a.fix}`
    if (ap.kind === "duplicate") return `A NEW product is made as a draft at ${c}${ap.new_price} (copy of this bestseller, now ${c}${ap.old_price}), with a new title and description from your GMC SEO prompt and the same photos, plus a side and a back view by Higgsfield (or by ChatGPT when Higgsfield has no credits). The original is not changed. Takes 1 place in today's 15% batch.`
    if (ap.kind === "variants") return `Every variant to ${c}${ap.new_price} (one price for the whole product); compare-at moves with the price (same % off), max 70% off. Counts as 1 feed change.`
    if (ap.kind === "draft") return "Product goes to draft in Shopify (offline, out of the Google feed). Counts as 1 feed change and 1 of today's drafts."
    const pct = ap.old_price && ap.new_price ? Math.round(((ap.new_price - ap.old_price) / ap.old_price) * 1000) / 10 : null
    const head = `Price ${c}${ap.old_price} → ${c}${ap.new_price}${pct != null ? ` (${pct > 0 ? "+" : ""}${pct}%)` : ""} on every variant`
    if (ap.kind === "ladder") return `${head}: the next Price Ladder step. Counts as 1 feed change.`
    const ladder = (ap.all_steps?.length || 0) > 1 && ap.target_price ? ` Starts a Price Ladder to ${c}${ap.target_price}: each next step goes by itself after 7 days on a price, if orders held (Kevin: wait, not too fast).` : ""
    return `${head}. Counts as 1 feed change.${ladder}`
  }
  // Facts from Shopify: product status + today's room under the 15% feed rule (re-checked if > 10 min old)
  const loadFacts = () =>
    fetch("/api/feed-watch?sync=1", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => { setFacts(j.statuses || {}); setRoom(j.room || {}); setFactsError(j.error || null) })
      .catch(() => {})

  // Done marks live in the same store as the calendar to-dos (todos table).
  const loadDone = () =>
    fetch("/api/todos", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setDoneKeys(new Set((j.doneKeys || []) as string[])))
      .catch(() => {})
  useEffect(() => {
    loadDone()
    loadFacts()
  }, [])

  const setDone = async (a: Alert, done: boolean) => {
    const key = doneKey(a)
    // Undo also clears older marks of the same alert (they had the numbers in the key)
    const keys = done ? [key] : Array.from(new Set([key, ...Array.from(doneKeys).filter((k) => doneBase(k) === doneBase(key))]))
    setDoneKeys((s) => {
      const n = new Set(s)
      for (const k of keys) done ? n.add(k) : n.delete(k)
      return n
    })
    const results = await Promise.all(keys.map((k) => fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_key: k, label: `${a.issue}: ${a.product || a.store}`, done }),
    }).catch(() => null)))
    if (results.some((res) => !res || !res.ok)) loadDone() // saving failed: show what's really saved
  }
  const [fStore, setFStoreF] = useState<FilterValue>(EMPTY_FILTER)
  const [fSev, setFSevF] = useState<FilterValue>(EMPTY_FILTER)
  const setFStore = (v: string) => setFStoreF({ mode: "include", values: [v] })
  const setFSev = (v: Severity) => setFSevF({ mode: "include", values: [v] })

  // Deep link from the calendar to-do list: /product-actions?tab=todo&store=<name>
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const st = sp.get("store") || sp.get("fix_store")
    if (st) setFStore(st)
    // Deep links: ?sev=critical|warning|info, ?done=1
    const sev = sp.get("sev")
    if (sev === "critical" || sev === "warning" || sev === "info") setFSev(sev)
    if (sp.get("done") === "1") setShowDone(true)
  }, [])

  // Which fixes the dashboard can make in Shopify by itself (Google rejections and listing fixes need a person)
  const applyOf = (a: Alert): ApplyPayload | null => a.apply ?? (actionOf(a) === "draft" ? { kind: "draft", rule: a.rule } : null)
  // One store at a time: ticking in a store clears what was ticked in another store
  const storeOfId = (id: string) => alerts.find((a) => a.id === id)?.store
  const togglePick = (ids: string[], on: boolean) => setPicked((s) => {
    const st = on && ids.length ? storeOfId(ids[0]) : null
    const n = new Set(st ? Array.from(s).filter((id) => storeOfId(id) === st) : s)
    for (const id of ids) on ? n.add(id) : n.delete(id)
    return n
  })
  const approveAndApply = async (list: Alert[]) => {
    const items = list.filter((a) => picked.has(a.id) && applyOf(a))
    if (!items.length) return
    const storeName = items[0].store
    const per = Array.from(new Set(items.map((a) => a.store))).map((st) => {
      const xs = items.filter((a) => a.store === st)
      const k = (kind: string) => xs.filter((a) => applyOf(a)!.kind === kind).length
      return `${st}: ${[k("draft") && `${k("draft")} draft`, k("price") && `${k("price")} price change`, k("ladder") && `${k("ladder")} ladder step`, k("duplicate") && `${k("duplicate")} bestseller duplicate (new draft)`].filter(Boolean).join(", ")}`
    }).join("\n")
    if (!window.confirm(`${storeName}: apply ${items.length} fix${items.length === 1 ? "" : "es"} in Shopify now?\n\n${per}\n\nDrafts go offline, duplicates are made as new drafts (1-3 minutes each; new angles by Higgsfield, or ChatGPT when Higgsfield has no credits), prices change on every variant (compare-at moves with the price: same % off, max 70% off). Google stores stay within the 15% / 20% feed rule.`)) return
    if (!window.confirm(`Sure? This changes ${items.length} product${items.length === 1 ? "" : "s"} in Shopify right away.`)) return
    const res: Record<string, AppliedRow> = {}
    // In small chunks, so each request stays well inside the server time limit and progress moves often
    const fast = items.filter((a) => applyOf(a)!.kind !== "duplicate"), slow = items.filter((a) => applyOf(a)!.kind === "duplicate")
    const chunks: Alert[][] = []
    for (let i = 0; i < fast.length; i += 5) chunks.push(fast.slice(i, i + 5))
    for (const one of slow) chunks.push([one]) // ~2-3 minutes each (listing prompt + Higgsfield photos): one per request
    const queued = new Set(items.map((a) => a.id))
    let ok = 0, failed = 0
    const slim = () => Object.fromEntries(Object.entries(res).map(([k, v]) => [k, { ok: v.ok, msg: v.msg }]))
    const first = { store: storeName, total: items.length, ok, failed, busy: new Set<string>(), queued: new Set(queued) }
    setRun(first); postRun(first, {})
    for (const chunk of chunks) {
      for (const a of chunk) queued.delete(a.id)
      const going = { store: storeName, total: items.length, ok, failed, busy: new Set(chunk.map((a) => a.id)), queued: new Set(queued) }
      setRun(going); postRun(going, slim())
      try {
        const r = await fetch("/api/product-actions/apply", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: chunk.map((a) => ({ id: a.id, store: a.store, product: a.product, product_ids: a.product_ids, ...applyOf(a)! })) }),
        })
        const j = await r.json().catch(() => ({}))
        if (!r.ok) { for (const a of chunk) res[a.id] = { ok: false, msg: j.error || `Failed (${r.status})` } }
        else for (const x of (j.results || []) as { id: string; ok: boolean; msg: string }[]) res[x.id] = { ok: x.ok, msg: x.msg }
        // An item the server didn't answer for counts as failed, never as applied
        for (const a of chunk) if (!res[a.id]) res[a.id] = { ok: false, msg: "No answer from the server: check it in Shopify, then retry" }
      } catch (e) {
        for (const a of chunk) res[a.id] = { ok: false, msg: `${e instanceof Error ? e.message : String(e)} (check it in Shopify, then retry)` }
      }
      const at = new Date().toISOString()
      for (const a of chunk) { res[a.id] = { ...res[a.id], store: a.store, product: a.product || a.issue, kind: actionOf(a), at }; if (res[a.id].ok) ok++; else failed++ }
      setApplied((p) => ({ ...p, ...Object.fromEntries(chunk.map((a) => [a.id, res[a.id]])) }))
      await Promise.all(chunk.filter((a) => res[a.id].ok).map((a) => setDone(a, true).catch(() => {})))
      const after = { store: storeName, total: items.length, ok, failed, busy: new Set<string>(), queued: new Set(queued) }
      setRun(after); postRun(after, slim())
      // Shopify confirmed these: the feed bars count them straight away
      const n = chunk.filter((a) => res[a.id].ok).length
      if (n) window.dispatchEvent(new CustomEvent("feed-applied", { detail: { store: storeName, n } }))
    }
    await postRun({ store: storeName, total: items.length, ok, failed, busy: new Set(), queued: new Set() }, slim(), true)
    setRun(null)
    loadShared()
    const okIds = items.filter((a) => res[a.id]?.ok)
    togglePick(okIds.map((a) => a.id), false) // failed ones stay ticked, ready for a retry
    loadAlerts(true)
    loadFacts()
  }

  const loadAlerts = (silent = false) => {
    // 30 / 14 / 7 days and the 7 days before that (drafting SOP windows).
    const gmc = fetch("/api/gmc-disapproved", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { products: [] })).then((j) => (j.products || []) as DisapprovedInput[]).catch(() => [] as DisapprovedInput[])
    // Price Suggestions and ready Price Ladder steps change the feed too, so they join the same ranked list
    const prices = fetch("/api/price-suggestions", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).then((j: { suggestions?: PriceSuggestionInput[]; duplicates?: DuplicateInput[] }) => j).catch(() => ({} as { suggestions?: PriceSuggestionInput[]; duplicates?: DuplicateInput[] }))
    const ladders = fetch("/api/price-ladder", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).then((j: { ladders?: LadderInput[] }) => (j.ladders || []) as LadderInput[]).catch(() => [] as LadderInput[])
    // Live listings with a must-fix problem (the old Listings page) are listing fixes too
    const listings = fetch("/api/listings", { cache: "no-store" }).then((r) => (r.ok ? r.json() : {})).then((j: { listings?: ListingInput[] }) => j.listings || []).catch(() => [] as ListingInput[])
    return Promise.all([loadWindow(day(29), day(0)), loadWindow(day(13), day(0)), loadWindow(day(6), day(0)), loadWindow(day(13), day(7)), gmc, prices, ladders, listings])
      .then(([d30, d14, d7, prev7, dis, pr, ld, li]) => {
        const daily: Record<string, number> = {}
        for (const l of ld) if (l.status === "active" && !l.is_last && l.can_advance) daily[l.store] = (daily[l.store] || 0) + 1
        setLadderDaily(daily)
        setAlerts([...ladderAlerts(ld, signOf), ...disapprovedAlerts(dis), ...listingAlerts(li), ...buildAlerts({ d30: d30.products, d14: d14.products, d7: d7.products, prev7: prev7.products, stores: d30.stores }), ...priceAlerts(pr.suggestions || [], signOf), ...variantPriceAlerts(li, signOf), ...duplicateAlerts(pr.duplicates || [], signOf)])
        setMonitored(d30.products.filter((p) => p.ad_spend != null || p.units_sold > 0).length)
        setWarnings((d30.errors || []).filter((e) => !e.includes("no Shopify token")))
        setError(null)
      })
      .catch((e: unknown) => {
        if (!silent) setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }
  useEffect(() => {
    loadAlerts()
  }, [])
  useLiveReload(() => Promise.all([loadAlerts(true), loadDone(), loadFacts()]))

  const stores = useMemo(() => Array.from(new Set(alerts.map((a) => a.store))).sort(), [alerts])
  const states = new Map(alerts.map((a) => [a.id, alertState(a, doneKeys, facts)]))
  const openAll = alerts.filter((a) => states.get(a.id)?.state === "open")
  const done = alerts.filter((a) => states.get(a.id)?.state === "done")
  const autoDone = done.filter((a) => { const s = states.get(a.id); return s?.state === "done" && s.how === "drafted" }).length
  // Which alert to act on first: euros per month at stake + trend (facts), highest first
  const cf = useChangeFacts()
  const prio = new Map<string, Priority>()
  for (const a of openAll) {
    const f = (a.product_ids[0] && cf?.facts[factKey(a.store, a.product_ids[0])]) || (a.product && cf?.facts[factKey(a.store, a.product)]) || null
    const kind = actionOf(a)
    const pct = Number(a.issue.match(/\(([+-]?\d+(?:\.\d+)?)%\)/)?.[1] ?? 10)
    prio.set(a.id, kind === "watch" ? { eur: 0, score: 0, reasons: ["no change needed now: keep an eye on it"], trend: null }
      : kind === "duplicate" ? { eur: 0, score: 0, reasons: [a.why[0] || "bestseller"], trend: null }
      : kind === "variants" ? { eur: 0, score: 0, reasons: [a.why[0] || "variant prices differ"], trend: null }
      : scoreChange({ action: kind === "ladder" ? "raise" : kind, m: f, changePct: pct, spend30: a.numbers?.spend30, revenue30: a.numbers?.revenue30, units30: a.numbers?.units30, beRoas: a.numbers?.beRoas ?? undefined }))
  }
  // One ranked list for every kind of fix, from the numbers: euros per month at stake (with trend) first,
  // then how urgent (critical before warning), then fix before draft before raise when equal.
  const SEV_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 }
  // Owner's order (2026-12-10): 1 GMC fixes (Google rejected it), 2 urgent drafts (critical: spending with no
  // sales or losing money), 3 Price Ladder steps due today, 4 other drafts, 5 price changes,
  // then 6 variant price fixes (owner, 11 Dec 2026: one price per product, max 70% off; "for the next ones"). Within a group: euros at stake.
  const tier = (a: Alert): number => {
    const k = actionOf(a)
    if (k === "variants" && batchOverrideToday()) return -1 // today only: variant price fixes before everything (owner, 11 Dec 2026)
    return k === "fix" ? 0 : k === "draft" && a.severity === "critical" ? 1 : k === "ladder" ? 2 : k === "draft" ? 3 : k === "raise" || k === "lower" ? 4 : k === "variants" ? 5 : k === "duplicate" ? 6 : 7
  }
  openAll.sort((a, b) => tier(a) - tier(b) || (prio.get(b.id)?.score || 0) - (prio.get(a.id)?.score || 0) || SEV_ORDER[a.severity] - SEV_ORDER[b.severity])
  // One action per product (drafting it makes a fix or price raise pointless)
  const { keep: deduped, covered } = onePerProduct(openAll)
  const open = deduped.filter((a) => actionOf(a) !== "watch")
  const watching = deduped.filter((a) => actionOf(a) === "watch")
  const rankOf = new Map(open.map((a, i) => [a.id, i + 1]))
  // Today's batch per store: every feed change (draft, fix, raise) in rank order until the store's 15% room is used
  // Today's 30 (override) counts what already changed today, so a finished store doesn't refill
  const plan = planToday(open, room, appliedOk)
  const batchStores = Array.from(new Set(open.map((a) => a.store))).sort((x, y) =>
    open.filter((a) => a.store === y && plan.get(a.id) !== "tomorrow").reduce((n, a) => n + (prio.get(a.id)?.eur || 0), 0) -
    open.filter((a) => a.store === x && plan.get(a.id) !== "tomorrow").reduce((n, a) => n + (prio.get(a.id)?.eur || 0), 0))
  const matchesFilters = (a: Alert) => passes(fStore, a.store) && passes(fSev, a.severity)
  const visible = open.filter(matchesFilters)
  const visibleDone = done.filter(matchesFilters)
  const count = (s: Severity) => open.filter((a) => a.severity === s).length
  const sevOnly = (s: Severity) => fSev.mode === "include" && fSev.values.length === 1 && fSev.values[0] === s
  const jump = (id: string) => setTimeout(() => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)

  return (
    <PageShell
      title="Product Alerts"
      breadcrumb="Front End → Product Alerts"
      description="Each alert shows the problem, why (the numbers) and how to fix it. First products Google (GMC) rejected, then the Ascend Drafting System rules (last 30 / 14 / 7 days)."
      stats={[
        // Click a tile → the list below shows exactly those (click again = all)
        { label: "Fixes to do", value: loading ? "—" : String(open.length), sub: "Click to see all open alerts", active: !fSev.values.length && !fStore.values.length && !showDone, onClick: () => { setFSevF(EMPTY_FILTER); setFStoreF(EMPTY_FILTER); setShowDone(false); jump("alert-list") } },
        { label: "Critical (act now)", value: loading ? "—" : String(count("critical")), color: !loading && count("critical") > 0 ? "var(--red)" : undefined, sub: sevOnly("critical") ? "Showing only critical · click again for all" : "Click to see only these", active: sevOnly("critical"), onClick: () => { if (sevOnly("critical")) setFSevF(EMPTY_FILTER); else { setFSev("critical"); setShowDone(false); jump("alert-list") } } },
        { label: "Today's batch", value: loading ? "—" : String(open.filter((x) => plan.get(x.id) !== "tomorrow").length), color: "var(--green)", sub: `Fixes that fit today's 15% in all stores · click to see`, onClick: () => jump("todays-batch") },
        { label: "Done", value: loading ? "—" : String(done.length), sub: autoDone ? `${autoDone} closed by itself (drafted in Shopify) · click to see` : "Click to see them", active: showDone, onClick: () => { const on = !showDone; setShowDone(on); if (on) jump("done-list") } },
        { label: "Products with metrics", value: loading ? "—" : liveTotal ? `${monitored} of ${liveTotal.toLocaleString("en-GB")} live` : String(monitored), sub: "Sales or ad spend in the last 30 days · click to open the Numbers tab", onClick: () => { window.location.href = "/product-actions?tab=numbers" } },
      ]}
    >
      <FixBanner onApply={(ctx) => {
        if (ctx.store) setFStore(ctx.store)
        setFSev("critical")
      }} />
      <FilterBar>
        <FilterSelect label="Store" options={stores.map((s) => ({ value: s, count: alerts.filter((a) => a.store === s).length }))} value={fStore} onChange={setFStoreF} />
        <FilterSelect
          label="Severity"
          options={(["critical", "warning", "info"] as Severity[]).map((s) => ({ value: s, label: SEV[s].label, count: count(s) }))}
          value={fSev}
          onChange={setFSevF}
        />
      </FilterBar>

      {error && <Notice tone="error">Could not load product data: {error}.</Notice>}
      {warnings.length > 0 && (
        <Notice tone="warning">Some data did not load, so some alerts may be missing: {warnings.join("; ")}</Notice>
      )}

      <div id="alert-list" />
      {factsError && <Notice tone="warning">Shopify product check: {factsError}</Notice>}
      <FeedLimitBar className="mb-3" />

      {!loading && open.length > 0 && (
        <div className="glass rounded-2xl card-pad mb-4" id="todays-batch">
          <div className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>Today&apos;s batch per store</div>
          <div className="text-[11.5px] mb-3" style={{ color: "var(--text-dim)" }}>
            Built from the numbers, in this order: Google rejections first, then urgent drafts, Price Ladder steps (ready ones also go to Shopify by themselves in the 07:45 morning run, before anything else, so they take their room first), other drafts and price changes (most euros per month first within each), as many as each store&apos;s 15% feed room allows today. Do these first; the rest moves up tomorrow.
          </div>
          <div className="text-[11px] mb-3" style={{ color: "var(--text-dim)" }}>
            Pick one store at a time: tick its fixes (or Select all in that store) and click that store&apos;s Approve and apply. Drafts, price changes, ladder steps and bestseller duplicates (made as new drafts) go to Shopify in one go; every store's batch stays within its 15%; Google rejections and listing fixes stay by hand.
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {batchStores.map((store) => {
              const today = open.filter((a) => a.store === store && plan.get(a.id) !== "tomorrow")
              // Everything in the batch counts toward the store's 15%, duplicates included (owner, 10 Dec 2026)
              const feedToday = today.length
              const dupToday = today.filter((a) => actionOf(a) === "duplicate").length
              const later = open.filter((a) => a.store === store && plan.get(a.id) === "tomorrow").length
              const r = room[store]
              const eur = today.reduce((n, a) => n + (prio.get(a.id)?.eur || 0), 0)
              return (
                <div key={store} className="rounded-xl p-3" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.07)" }}>
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <span className="w-2 h-2 rounded-full" style={{ background: STORE_COLORS[store] || "#666" }} />
                    <span className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>{store}</span>
                    <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                      {(() => {
                        // Share of the feed: today's batch plus what already changed today (target 10–15%, never over 20%)
                        const feed = r?.limit && r.pct ? Math.round((r.limit * 100) / r.pct) : 0
                        const pctToday = feed ? Math.round(((r!.used + feedToday) / feed) * 1000) / 10 : null
                        return <>
                          {feedToday} today{pctToday != null ? ` = ${pctToday}% of the feed${r!.used ? ` (incl. ${r!.used} already changed)` : ""}` : ""}
                          {batchOverrideToday() && r?.limit ? ` · today only: max ${BATCH_OVERRIDE.perStore}, variant price fixes first` : pctToday != null && pctToday < 10 ? " · under 10%: no more fixes worth doing today" : ""}
                          {dupToday ? ` · incl. ${dupToday} bestseller duplicate${dupToday === 1 ? "" : "s"}` : ""}{eur > 0 ? ` · ~€${eur}/month at stake` : ""}{later ? ` · ${later} tomorrow or later` : ""}
                          {r?.limit ? ` · room left ${r.left} (drafts ${r.draftsLeft})` : " · no feed limit"}
                          {ladderDaily[store] ? ` · ${ladderDaily[store]} Price Ladder step${ladderDaily[store] === 1 ? "" : "s"} ready: go to Shopify by themselves in the 07:45 run first (counted in that day's 15%)` : ""}
                        </>
                      })()}
                    </span>
                    {today.some((a) => applyOf(a)) && (() => {
                      const able = today.filter((a) => applyOf(a) && !changedOf(a) && !applied[a.id]?.ok)
                      const ids = able.map((a) => a.id)
                      const n = ids.filter((id) => picked.has(id)).length
                      const allOn = n === ids.length
                      const bad = today.filter((a) => applied[a.id] && !applied[a.id].ok)
                      const sr = runFor(store)
                      const mine = !!sr
                      return (
                        <span className="ml-auto flex items-center gap-2">
                          {!mine && <button className="text-[11px] underline" style={{ color: "#64b5ff" }} disabled={anyRun} onClick={() => togglePick(ids, !allOn)}>{allOn ? "Clear" : `Select all ${ids.length}`}</button>}
                          {!mine && bad.length > 0 && <Button size="sm" variant="danger" disabled={anyRun} onClick={() => togglePick(bad.map((a) => a.id), true)}>Tick {bad.length} failed to retry</Button>}
                          <Button size="sm" disabled={!n || anyRun} onClick={() => approveAndApply(able)}>{sr ? `Applying… ${sr.ok + sr.failed} of ${sr.total}` : `Approve and apply${n ? ` ${n}` : ""}`}</Button>
                        </span>
                      )
                    })()}
                  </div>
                  {(() => {
                    const sr = runFor(store)
                    if (!sr) return null
                    return (
                      <div className="mb-2">
                        <div className="h-2 rounded-full overflow-hidden flex" style={{ background: "rgba(255,255,255,0.08)" }}>
                          <div style={{ width: `${(sr.ok / sr.total) * 100}%`, background: "var(--green)", transition: "width .4s" }} />
                          <div style={{ width: `${(sr.failed / sr.total) * 100}%`, background: "var(--red)", transition: "width .4s" }} />
                        </div>
                        <div className="mt-1 text-[11.5px]" style={{ color: "var(--text)" }}>
                          Applying {sr.total} change{sr.total === 1 ? "" : "s"} in Shopify: <b style={{ color: "var(--green)" }}>{sr.ok} confirmed</b>{sr.failed ? <>, <b style={{ color: "var(--red)" }}>{sr.failed} failed</b></> : null}, {sr.total - sr.ok - sr.failed} still being done.
                          {sr.remote ? " Running in another tab or device: this updates every 5 seconds." : " Keep this tab open."}
                        </div>
                      </div>
                    )
                  })()}
                  {(() => {
                    // Three clear groups (owner, 11 Dec 2026: "not clear what is applied, what not, what is fix"):
                    // 1 applied in Shopify today (green) · 2 the button can apply (tick + Approve and apply) · 3 by hand
                    const fmtT = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" }) : "")
                    const resOf = (a: Alert) => {
                      const ch = changedOf(a)
                      return applied[a.id] || runFor(a.store)?.results?.[a.id] || (ch ? { ok: true, msg: `${ch.kind === "price" && ch.new_value && !ch.new_value.includes(",") ? `now ${ch.new_value} · ` : ""}${fmtT(ch.applied_at)}` } : undefined)
                    }
                    const doneA = today.filter((a) => resOf(a)?.ok)
                    const autoA = today.filter((a) => !resOf(a)?.ok && applyOf(a))
                    const handA = today.filter((a) => !resOf(a)?.ok && !applyOf(a))
                    // Changed today but no longer in the batch (its alert closed by itself): still listed as done
                    const inBatch = new Set(today.flatMap((a) => [`${a.product_ids[0] || ""}`, (a.product || "").toLowerCase()]))
                    const seen = new Set<string>()
                    const extra = (shared.changed[store] || []).filter((c) => {
                      if (inBatch.has(c.product_id) || (c.title && inBatch.has(c.title.toLowerCase())) || seen.has(c.product_id)) return false
                      seen.add(c.product_id); return true
                    })
                    const nDone = doneA.length + extra.length
                    const renderRow = (a: Alert, i: number) => {
                        const kind = actionOf(a)
                        const sr = runFor(a.store)
                        const res = resOf(a)
                        const link = shopifyLink(a)
                        return (
                          <li key={a.id} className="text-[12px]">
                          <div className="flex items-center gap-2 rounded px-1 -mx-1" style={{ background: res?.ok ? "rgba(76,175,80,0.12)" : sr?.busy.has(a.id) ? "rgba(100,181,255,0.1)" : res ? "rgba(244,67,54,0.08)" : undefined }}>
                            {res?.ok
                              ? <span className="w-[13px] shrink-0 text-center text-[12px]" style={{ color: "var(--green)" }} title="Changed in Shopify">✓</span>
                              : applyOf(a)
                              ? <input type="checkbox" className="shrink-0 accent-[#64b5ff]" checked={picked.has(a.id)} onChange={(e) => togglePick([a.id], e.target.checked)} title="Select to apply in Shopify" />
                              : <span className="w-[13px] shrink-0" title="Do this one by hand" />}
                            <span className="w-6 text-right tabular-nums" style={{ color: "var(--text-dim)" }} title={`Rank ${rankOf.get(a.id)} across all stores`}>{i + 1}.</span>
                            <Badge tone={kind === "draft" ? "red" : kind === "fix" ? "amber" : kind === "duplicate" ? "green" : "blue"}>{ACTION_LABEL[kind]}</Badge>
                            <button className="truncate text-left hover:underline" style={{ color: "var(--text)" }} title="Click to see what changes and why" onClick={() => toggleRow(a.id)}>
                              <span className="mr-1" style={{ color: "var(--text-dim)" }}>{openRow.has(a.id) ? "▾" : "▸"}</span>{a.product || a.issue}
                            </button>
                            {(prio.get(a.id)?.eur || 0) > 0 && <span className="shrink-0 tabular-nums" style={{ color: "var(--text-dim)" }}>€{prio.get(a.id)!.eur}</span>}
                            {sr?.busy.has(a.id) && <span className="shrink-0 text-[10.5px]" style={{ color: "#64b5ff" }}>applying…</span>}
                            {sr?.queued.has(a.id) && <span className="shrink-0 text-[10.5px]" style={{ color: "var(--text-dim)" }}>waiting</span>}
                            {res && <span className="shrink-0 text-[10.5px] truncate max-w-[260px]" style={{ color: res.ok ? "var(--green)" : "var(--red)" }} title={res.msg}>{res.ok ? "" : "✗ failed: "}{res.msg}</span>}
                            {!res?.ok && <span className="ml-auto shrink-0"><Button size="sm" variant="ghost" onClick={() => setDone(a, true)} title="Hide it: you did it yourself, or it's not needed">Mark done</Button></span>}
                          </div>
                          {openRow.has(a.id) && (
                            <div className="ml-[52px] mt-1 mb-2 p-2.5 rounded-lg text-[11.5px] leading-relaxed space-y-1" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)", color: "var(--text-muted)" }}>
                              <div><b style={{ color: "var(--text)" }}>What changes:</b> {changeText(a)}</div>
                              <div><b style={{ color: "var(--text)" }}>Why:</b> {a.rule}: {a.issue}.</div>
                              {a.why.length > 0 && <ul className="list-disc pl-4">{a.why.map((w, k) => <li key={k}>{w}</li>)}</ul>}
                              {(prio.get(a.id)?.reasons || []).length > 0 && <div><b style={{ color: "var(--text)" }}>At stake:</b> {prio.get(a.id)!.reasons.join(" · ")}{(prio.get(a.id)?.eur || 0) > 0 ? ` (~€${prio.get(a.id)!.eur}/month)` : ""}</div>}
                              <div><b style={{ color: "var(--text)" }}>How:</b> {a.fix}</div>
                              {a.caveat && <div style={{ color: "var(--text-dim)" }}>{a.caveat}</div>}
                              <div className="flex gap-3 pt-0.5">
                                {link && <a href={link} target="_blank" rel="noreferrer" className="underline" style={{ color: "#64b5ff" }}>Open in Shopify →</a>}
                                {a.action && <a href={a.action.href} className="underline" style={{ color: "#64b5ff" }}>{a.action.label}</a>}
                              </div>
                            </div>
                          )}
                          </li>
                        )
                    }
                    return (
                      <>
                        <div className="flex flex-wrap gap-2 text-[11.5px] mb-1">
                          <span className="px-2 py-0.5 rounded-full" style={{ background: "rgba(76,175,80,0.15)", color: "var(--green)" }}>✓ {nDone} applied today</span>
                          <span className="px-2 py-0.5 rounded-full" style={{ background: "rgba(100,181,255,0.15)", color: "#64b5ff" }}>☐ {autoA.length} to apply with the button</span>
                          <span className="px-2 py-0.5 rounded-full" style={{ background: "rgba(251,146,60,0.15)", color: "#fb923c" }}>✋ {handA.length} to fix by hand</span>
                        </div>
                        {nDone > 0 && (
                          <BatchSection tone="var(--green)" title="✓ Applied in Shopify today" sub="nothing to do" n={nDone}>
                            <ol className="space-y-1">
                              {doneA.map((a, i) => renderRow(a, i))}
                              {extra.map((c, i) => (
                                <li key={`x-${c.product_id}-${i}`} className="text-[12px] flex items-center gap-2 rounded px-1 -mx-1" style={{ background: "rgba(76,175,80,0.12)" }}>
                                  <span className="w-[13px] shrink-0 text-center" style={{ color: "var(--green)" }}>✓</span>
                                  <span className="w-6 text-right tabular-nums" style={{ color: "var(--text-dim)" }}>{doneA.length + i + 1}.</span>
                                  <Badge tone="green">{c.kind === "price" ? "Price" : c.kind === "draft" ? "Draft" : c.kind === "publish" ? "New draft" : c.kind}</Badge>
                                  <span className="truncate" style={{ color: "var(--text)" }}>{c.title || c.product_id}</span>
                                  <span className="shrink-0 text-[10.5px]" style={{ color: "var(--green)" }}>{c.kind === "price" && c.new_value && !c.new_value.includes(",") ? `now ${c.new_value} · ` : ""}{fmtT(c.applied_at)}</span>
                                </li>
                              ))}
                            </ol>
                          </BatchSection>
                        )}
                        {autoA.length > 0 && (
                          <BatchSection tone="#64b5ff" title="☐ To apply with the button" sub="tick them (or Select all) and click Approve and apply; the dashboard changes them in Shopify" n={autoA.length}>
                            <ol className="space-y-1">{autoA.map((a, i) => renderRow(a, i))}</ol>
                          </BatchSection>
                        )}
                        {handA.length > 0 && (
                          <BatchSection tone="#fb923c" title="✋ Fix by hand" sub="the button can't do these: click a row to see what to fix, fix it in Shopify, then Mark done (or it clears by itself once fixed)" n={handA.length}>
                            <ol className="space-y-1">{handA.map((a, i) => renderRow(a, i))}</ol>
                          </BatchSection>
                        )}
                        {today.length === 0 && nDone === 0 && <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>Nothing planned for this store today.</div>}
                      </>
                    )
                  })()}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {!loading && visible.length > 0 && <SectionLabel>All fixes, ranked (Google rejections, urgent drafts, ladder steps, drafts, prices; most euros first in each)</SectionLabel>}
      {loading ? (
        <Loading>Checking products against the drafting rules…</Loading>
      ) : visible.length === 0 ? (
        done.length ? (
          <EmptyState title="All alerts done">Nothing left to do.</EmptyState>
        ) : (
          <EmptyState title="No alerts">No product breaks a drafting rule or goes below breakeven right now.</EmptyState>
        )
      ) : (
        <div className="space-y-2">
          {visible.map((a) => {
            const sev = SEV[a.severity]
            const link = shopifyLink(a)
            return (
              <div key={a.id} className="glass rounded-2xl px-4 py-3" style={{ borderLeft: `3px solid ${sev.color}` }}>
                <div className="flex flex-wrap items-center gap-2">
                  {rankOf.get(a.id) && prio.get(a.id) && (prio.get(a.id)!.eur > 0) && <span title={PRIORITY_HELP}><PriorityCell rank={rankOf.get(a.id)!} p={prio.get(a.id)!} /></span>}
                  <Badge tone={sev.tone}>{sev.label}</Badge>
                  <Badge tone={actionOf(a) === "draft" ? "red" : actionOf(a) === "fix" ? "amber" : "blue"}>{ACTION_LABEL[actionOf(a)]}</Badge>
                  <span className="text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>{a.issue}</span>
                  <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>· {a.rule}</span>
                  {plan.get(a.id) === "today" && <Badge tone="green">In today&apos;s batch</Badge>}
                  {plan.get(a.id) === "tomorrow" && <Badge tone="amber">Wait: today&apos;s 15% is used, do it tomorrow</Badge>}
                  <span className="ml-auto">
                    <Button size="sm" onClick={() => setDone(a, true)} title="Done. It stays done. It also closes by itself once Shopify shows the product as draft.">
                      <svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3}><polyline points="20 6 9 17 4 12" /></svg>
                      Mark done
                    </Button>
                  </span>
                </div>
                <div className="text-[12.5px] mt-1" style={{ color: "var(--text)" }}>
                  <span className="inline-flex items-center gap-1 mr-1.5" style={{ color: "var(--text-muted)" }}>
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[a.store] || "#666" }} />
                    {a.store}
                  </span>
                  {a.product && (link ? <a href={link} target="_blank" rel="noreferrer" className="underline">{a.product}</a> : a.product)}
                </div>
                <div className="grid md:grid-cols-[1fr_1fr] mt-2 gap-std">
                  <div>
                    <SectionLabel>Why</SectionLabel>
                    {a.why.map((w, i) => <div key={i} className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>• {w}</div>)}
                  </div>
                  <div>
                    <SectionLabel>How to fix</SectionLabel>
                    <div className="text-[11.5px]" style={{ color: "var(--text)" }}>{a.fix}</div>
                    {a.action && (
                      <a href={a.action.href} className="inline-block mt-1.5 px-2.5 py-1 rounded-lg text-[11.5px] font-semibold" style={{ background: "rgba(255,69,58,0.15)", color: "#fecaca" }}>{a.action.label}</a>
                    )}
                  </div>
                </div>
                {a.caveat && <div className="text-[10.5px] mt-1.5" style={{ color: "var(--text-dim)" }}>Note: {a.caveat}</div>}
              </div>
            )
          })}
        </div>
      )}
      {!loading && watching.filter(matchesFilters).length > 0 && (
        <details className="mt-4 glass rounded-2xl px-4 py-3">
          <summary className="cursor-pointer text-[12.5px] font-semibold" style={{ color: "var(--text)" }}>
            Keep an eye on ({watching.filter(matchesFilters).length}) <span className="font-normal" style={{ color: "var(--text-dim)" }}>no change needed now, so not in a batch</span>
          </summary>
          <div className="space-y-1 mt-2">
            {watching.filter(matchesFilters).map((a) => (
              <div key={a.id} className="text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                <span style={{ color: STORE_COLORS[a.store] || "#666" }}>●</span> {a.store} · {a.product || ""} · <b>{a.issue}</b>: {a.fix}
              </div>
            ))}
          </div>
        </details>
      )}
      {!loading && covered.size > 0 && (
        <div className="text-[10.5px] mt-2" style={{ color: "var(--text-dim)" }}>
          {covered.size} extra alert{covered.size === 1 ? " is" : "s are"} hidden because the same product already has a bigger fix (for example: a product being drafted doesn&apos;t need a price raise).
        </div>
      )}
      {!loading && visibleDone.length > 0 && (
        <div className="mt-4" id="done-list">
          <Button variant="ghost" size="sm" onClick={() => setShowDone((x) => !x)}>
            {showDone ? "▾" : "▸"} Done ({visibleDone.length})
          </Button>
          {showDone && (
            <div className="space-y-1.5 mt-2">
              {visibleDone.map((a) => {
                const st = states.get(a.id)
                const drafted = st?.state === "done" && st.how === "drafted" ? st : null
                return (
                  <div key={a.id} className="glass rounded-2xl px-3 py-2 flex items-center gap-2">
                    <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth={3}><polyline points="20 6 9 17 4 12" /></svg>
                    <span className="text-[11.5px] line-through" style={{ color: "var(--text-dim)" }}>
                      {a.issue} · {a.store}{a.product ? ` · ${a.product}` : ""}
                    </span>
                    {drafted
                      ? <span className="ml-auto text-[11px]" style={{ color: "var(--green)" }}>{drafted.status === "archived" ? "Archived" : "Drafted"} in Shopify{drafted.since ? ` ${fmtWhen(drafted.since)}` : ""} (checked by itself)</span>
                      : <span className="ml-auto"><Button variant="ghost" size="sm" onClick={() => setDone(a, false)}>Undo</Button></span>}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      )}
      <div className="text-[10.5px] mt-4" style={{ color: "var(--text-dim)" }}>
        An alert closes by itself once Shopify shows the product as draft or archived (checked every hour and when this page opens). A done alert stays done. Drafting alerts show if they fit in today&apos;s 15% feed-change room; changes made directly in Shopify count too.
        Product rules are for Google stores (spend per product from Google Shopping). Meta/TikTok stores get one alert per store. Not checked yet: single-variant rule, live-date rules 2–3 (need Shopify product data), sudden rise in refunds (refunds come in with the nightly update), competitor price changes.
      </div>
    </PageShell>
  )
}

// A titled group in a store's batch (applied / to apply / by hand)
const BatchSection = ({ tone, title, sub, n, children }: { tone: string; title: string; sub: string; n: number; children: React.ReactNode }) => (
  <div className="mt-2 rounded-lg p-2" style={{ border: `1px solid color-mix(in srgb, ${tone} 35%, transparent)`, background: `color-mix(in srgb, ${tone} 6%, transparent)` }}>
    <div className="text-[12px] font-semibold mb-1" style={{ color: tone }}>{title} ({n}) <span className="font-normal" style={{ color: "var(--text-dim)" }}>· {sub}</span></div>
    {children}
  </div>
)
