"use client"
import { useEffect, useMemo, useRef, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { FixBanner } from "@/components/FixBanner"
import { BackcheckPanel } from "@/components/product-actions/BackcheckPanel"
import { useReadSlack, type ListDiff } from "@/components/product-actions/ReadSlack"
import { DraftedSpendPanel } from "@/components/product-actions/DraftedSpendPanel"
import { DraftPatternPanel } from "@/components/product-actions/DraftPatternPanel"
import { patternRule, sameLimits, type SavedPattern } from "@/lib/draft-pattern"
import { useChangeFacts, PriorityCell, PRIORITY_HELP } from "@/components/ChangePriority"
import { SelectionBar, More, FoldPanel } from "@/components/Section"
import { HeroCard } from "@/components/HeroCard"
import { Chevron, Fold, PickBox, spotlight } from "@/components/motion"
import { scoreChange, factKey, type Priority } from "@/lib/change-priority"
import { FilterBar } from "@/components/PillSelect"
import { Badge, Button, Notice, Loading, EmptyState, SectionLabel } from "@/components/ui"
import { SHOPIFY_STORES, STORE_COLORS, storeLabel } from "@/lib/constants"
import { STORE_CURRENCY } from "@/lib/currency"
import { usPriceOnly } from "@/lib/price-ladder-check"

const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£", AUD: "A$" }
const signOf = (store: string) => SIGN[STORE_CURRENCY[store] || "EUR"] || ""
import { useLiveReload } from "@/lib/live"
import { loadPart, notLoaded, type Parts } from "@/lib/load-parts"
import { isRecrawl, isStockChange, isTypeChange } from "@/lib/backcheck-rules"
import { categoryOf, COUNTRY_STORES, type CategorySeason } from "@/lib/season-keywords"
import { insightsHref } from "@/lib/insights"
import type { ExcludeInput } from "@/lib/scaling-marks"
import { PATTERN_RULE, buildAlerts, draftPriceAlerts, type DraftPriceInput, stockAlerts, excludeAlerts, type StockInput, incompleteStores, incompleteText, LIFE_FROM, batchNeeded, batchPlaces, batchTier, productTypeAlerts, roomNow, disapprovedAlerts, alertDoneKey, alertState, planToday, batchOverrideToday, BATCH_OVERRIDE, actionOf, onePerProduct, ACTION_LABEL, priceAlerts, waitingPrices, waitingLadders, type WaitingPrice, ladderAlerts, listingAlerts, duplicateLiveAlerts, duplicateAlerts, variantPriceAlerts, sizeFormatAlerts, sizeTodoAlerts, chartLabelAlerts, type ChartInput, type DraftedChange, type DuplicateInput, type ListingInput, type PriceSuggestionInput, type LadderInput, type ActionKind, type ProductFacts, type Room, type Alert, type ApplyPayload, type DisapprovedInput, type SeasonHint, type Severity, type StoreWindow, type WindowProduct } from "@/lib/product-alerts"

const SEV: Record<Severity, { label: string; color: string; tone: "red" | "amber" | "blue" }> = {
  critical: { label: "Critical", color: "var(--red)", tone: "red" },
  warning: { label: "Warning", color: "var(--orange)", tone: "amber" },
  info: { label: "Info", color: "var(--blue)", tone: "blue" },
}

const FIRST_FIXES = 12
const day = (offset: number) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10)

async function loadWindow(from: string, to: string) {
  const res = await fetch(`/api/product-catalog?store=all&from=${from}&to=${to}`)
  const json = await res.json()
  if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`)
  return json as { products: WindowProduct[]; stores: StoreWindow[]; errors?: string[]; incomplete_sales?: string[]; generated_at?: string }
}

function shopifyLink(a: Alert) {
  const cfg = SHOPIFY_STORES[a.store]
  if (!cfg || !a.product_ids[0]) return null
  return `https://admin.shopify.com/store/${cfg.domain.replace(".myshopify.com", "")}/products/${a.product_ids[0]}`
}

// Every Draft line: the product's own numbers on Insights, to check it first (owner, 31 Dec 2026). A new tab, so ticks stay
const checkLink = (a: Alert) => (actionOf(a) === "draft" && a.product_ids[0] ? insightsHref(a.store, a.product_ids[0]) : null)

// "Done" is stored per alert (store + product + rule) and never reopens. An alert also closes by
// itself once Shopify shows the product as draft / archived (hourly feed check).
const doneKey = alertDoneKey
const doneBase = (k: string) => k.replace(/:[^:]*$/, "")
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
const waitLabel = (w: WaitingPrice) => (w.ladder ? "Ladder step" : w.up ? "Raise price" : "Lower price")
const fmtWhen = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : null)

export function AlertsTab() {
  const [alerts, setAlertsRaw] = useState<Alert[]>([])
  const latest = useRef<Alert[]>([]) // the list as last loaded, so Read Slack can say what it added
  const setAlerts = (list: Alert[]) => { latest.current = list; setAlertsRaw(list) }
  const [monitored, setMonitored] = useState(0)
  const [waitingRows, setWaitingRows] = useState<WaitingPrice[]>([]) // price fixes still in their 7-day wait
  // All live products (Shopify, all stores), so the card shows "723 of 1,184 live"
  const [liveTotal, setLiveTotal] = useState<number | null>(null)
  useEffect(() => {
    fetch("/api/store-summary").then((r) => (r.ok ? r.json() : null)).then((j) => { const n = Number(j?.total?.live ?? j?.live); if (n > 0) setLiveTotal(n) }).catch(() => {})
  }, [])
  const [alertsLoading, setLoading] = useState(true)
  // The list waits for each product's Shopify status: before that, products drafted days ago showed as "to draft" and
  // vanished a moment later as "closed by itself" (owner, 17 Dec 2026: "fix this bug should it be drafted or not")
  const [factsReady, setFactsReady] = useState(false)
  const loading = alertsLoading || !factsReady
  const [error, setError] = useState<string | null>(null)
  const [warnings, setWarnings] = useState<string[]>([])
  const [pattern, setPattern] = useState<SavedPattern | null>(null) // how the owner drafts (1 Jan 2027)
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set())
  const [showDone, setShowDone] = useState(false)
  const [allFixes, setAllFixes] = useState(false) // the ranked list starts with the first FIRST_FIXES
  const [facts, setFacts] = useState<ProductFacts>({})
  const [room, setRoom] = useState<Record<string, Room>>({})
  const [factsError, setFactsError] = useState<string | null>(null)
  // "Approve and apply": tick fixes in today's batch, then one click makes them in Shopify
  const [picked, setPicked] = useState<Set<string>>(new Set())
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
  // Approve and apply runs on the SERVER as a background job per store (owner, 11 Dec 2026): refresh or close the page,
  // it keeps going; several stores run side by side. Progress counts only what Shopify confirmed.
  type SharedRun = { store: string; total: number; ok: number; failed: number; busy: string[]; queued: string[]; results: Record<string, { ok: boolean; msg: string }>; stale?: boolean; finished?: boolean; updated_at?: string }
  type ChangedRow = { product_id: string; title: string | null; kind: string; old_value: string | null; new_value: string | null; reason: string | null; applied_at: string | null }
  const [shared, setShared] = useState<{ read?: boolean; runs: SharedRun[]; changed: Record<string, ChangedRow[]>; drafts: Record<string, ChangedRow[]> }>({ runs: [], changed: {}, drafts: {} })
  const loadShared = () => fetch("/api/product-actions/run", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) setShared({ read: true, runs: j.runs || [], changed: j.changed || {}, drafts: j.drafts || {} }) }).catch(() => {})
  const running = shared.runs.filter((r) => !r.stale && !r.finished)
  const anyRunning = running.length > 0
  useEffect(() => {
    loadShared()
    const t = setInterval(loadShared, anyRunning ? 4000 : 30000)
    return () => clearInterval(t)
  }, [anyRunning]) // eslint-disable-line react-hooks/exhaustive-deps
  // A store's job just finished: reload the alerts and the feed room
  const runningKey = running.map((r) => r.store).sort().join("|")
  const prevRunning = useRef(runningKey)
  useEffect(() => {
    if (prevRunning.current && prevRunning.current !== runningKey) { loadAlerts(true); loadFacts() }
    prevRunning.current = runningKey
  }, [runningKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // New products that can still go live today, per store: each one is 1 feed change, so the small improvements that fill
  // the batch leave those places free. Not read = no places kept (a launch may use the room up to the 20% maximum).
  const [toLaunch, setToLaunch] = useState<Record<string, number>>({})
  const loadLaunches = () => fetch("/api/launch-reminder", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
    .then((j) => { if (j?.stores) setToLaunch(Object.fromEntries((j.stores as { store: string; toGo?: number }[]).map((x) => [x.store, x.toGo || 0]))) }).catch(() => {})
  // Any feed change, wherever it was made (here, Product Launch, another device, the morning run, Shopify itself): the feed
  // bar sees it within 3 seconds and says so ("feed-stamp"); the room and today's changes are read again at once, so the
  // batch fills up again (owner, 23 Dec 2026: "it refreshes whenever we do changes to the feed % change")
  useEffect(() => {
    loadLaunches()
    let t: ReturnType<typeof setTimeout> | undefined
    const on = () => { clearTimeout(t); t = setTimeout(() => { loadShared(); loadFactsNow(); loadLaunches() }, 400) }
    window.addEventListener("feed-stamp", on)
    return () => { clearTimeout(t); window.removeEventListener("feed-stamp", on) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // The list of fixes itself only when a change was really added or taken back (the stamp also moves when Shopify was only
  // checked), once, 4 seconds after the last one. While a job runs its end does it.
  const changedSig = shared.read ? Object.entries(shared.changed).map(([s, l]) => `${s}:${l.length}:${l[0]?.applied_at || ""}`).sort().join("|") : null
  const seenSig = useRef<string | null>(null)
  const listAt = useRef(0) // when the list was last asked for
  useEffect(() => {
    if (changedSig === null) return
    const first = seenSig.current === null, same = seenSig.current === changedSig
    seenSig.current = changedSig
    if (first || same || anyRunning) return
    const at = Date.now()
    const t = setTimeout(() => { if (listAt.current < at) loadAlerts(true) }, 4000)
    return () => clearTimeout(t)
  }, [changedSig]) // eslint-disable-line react-hooks/exhaustive-deps
  // The job for one store while it runs (on the server; same on every tab and device)
  const runFor = (store: string) => {
    const r = running.find((x) => x.store === store)
    return r ? { store, total: r.total, ok: r.ok, failed: r.failed, busy: new Set(r.busy), queued: new Set(r.queued), results: r.results } : null
  }
  // A job that stopped before it finished (no progress for 4 minutes): offer to continue the unconfirmed ones
  const stoppedFor = (store: string) => shared.runs.find((x) => x.store === store && x.stale && !x.finished)
  // Results of today's jobs (running or finished) per fix
  const jobResult = (id: string) => { for (const r of shared.runs) if (r.results?.[id]) return r.results[id]; return undefined }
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
  // A "Fix variant prices" alert comes from the live store check (mixed prices or over 70% off), so a change logged
  // today never counts as done for it: it closes by itself once the store really has one price
  // A draft duplicate's "put it live" only counts as done when it was really put live (made-as-draft today doesn't count)
  // A price fix is only done by a price change (or a draft) of that product today. A size rename or "put live" on the
  // same product today left its price fix open under "Applied today" (owner, 18 Dec 2026: "why are the fixes not being
  // showed": C&C Crew Neck Knit Sweater, S&A Mock Neck Blouse, C&C Lace Up Ankle Boots). A second change to a product
  // already changed today uses no extra feed room (the 15% counts products).
  const priceChangedToday = (a: Alert) => (shared.changed[a.store] || []).find((c) => (c.kind === "price" || c.kind === "draft") &&
    (c.product_id === (a.product_ids[0] || "") || (!!a.product && !!c.title && c.title.toLowerCase() === a.product.toLowerCase())))
  const publishedToday = (a: Alert) => (shared.changed[a.store] || []).find((c) => c.product_id === (a.product_ids[0] || "") && c.kind === "publish")
  // A size fix is only done by a size change: a price or title change on the same product today showed it as applied (19 Dec 2026)
  const sizesChangedToday = (a: Alert) => (shared.changed[a.store] || []).find((c) => c.product_id === (a.product_ids[0] || "") && /^Size labels/.test(c.reason || ""))
  // A colour taken offline is done by that colour's change only: another colour of the same product stays open (21 Dec 2026)
  const stockChangedToday = (a: Alert) => (shared.changed[a.store] || []).find((c) => c.product_id === (a.product_ids[0] || "") && c.reason === `Supplier out of stock: ${a.apply?.stock?.value}`)
  // A product type is only done by its own change, and it never makes another fix of that product done (23 Dec 2026)
  const typeChangedToday = (a: Alert) => (shared.changed[a.store] || []).find((c) => c.product_id === (a.product_ids[0] || "") && isTypeChange(c))
  // Nor does a colour that went off or on by itself today (24 Dec 2026)
  const otherChange = (a: Alert) => (shared.changed[a.store] || []).find((c) => !isTypeChange(c) && !isStockChange(c) && (c.product_id === (a.product_ids[0] || "") || (!!a.product && !!c.title && c.title.toLowerCase() === a.product.toLowerCase())))
  // A draft is only done by a draft: a size name or price changed today showed "Draft" as applied while the product was still
  // live, and it couldn't be ticked that day (31 Dec 2026)
  const draftedToday = (a: Alert) => (shared.changed[a.store] || []).find((c) => c.kind === "draft" && a.product_ids.includes(c.product_id))
  // The product is in today's count already: another fix on it takes no extra place
  const countedToday = (a: Alert) => !!changedToday.get(`${a.store}|${a.product_ids[0] || ""}`) || (!!a.product && !!changedToday.get(`${a.store}|${a.product.toLowerCase()}`))
  // The price of a draft: that it was put to draft today doesn't make its price right (23 Dec 2026)
  const changedOf = (a: Alert) => actionOf(a) === "variants" || actionOf(a) === "draft_price" || actionOf(a) === "exclude" ? undefined : actionOf(a) === "ptype" ? typeChangedToday(a) : a.apply?.kind === "stock_offline" ? stockChangedToday(a) : a.apply?.kind === "sizes" || a.apply?.kind === "remove_sizes" ? sizesChangedToday(a) : a.id.startsWith("back-live|") ? publishedToday(a) : a.id.startsWith("dup-live|") ? (() => { const c = changedToday.get(`${a.store}|${a.product_ids[0] || ""}`); return c && /put live/i.test(c.reason || "") ? c : undefined })() : a.apply?.kind === "price" || a.apply?.kind === "ladder" ? priceChangedToday(a) : actionOf(a) === "draft" ? draftedToday(a) : otherChange(a)
  const appliedOk = (store: string) => Object.values(applied).filter((x) => x.ok && x.store === store).length
  // Price Ladder steps that are ready (7+ days, orders held): they go to Shopify by themselves in the next morning run, first
  const [ladderDaily, setLadderDaily] = useState<Record<string, number>>({})
  // Batch rows opened to read what changes and why
  const [openRow, setOpenRow] = useState<Set<string>>(new Set())
  const toggleRow = (id: string) => setOpenRow((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n })
  // What exactly happens in Shopify when this fix is applied
  const changeText = (a: Alert): string => {
    const ap = applyOf(a)
    const c = signOf(a.store)
    if (a.change) return a.change
    if (!ap) return `${a.issue}. Done by hand: ${a.fix}`
    if (ap.kind === "duplicate") return `A NEW product is made and put LIVE (every sales channel) at ${c}${ap.new_price} (copy of this bestseller, now ${c}${ap.old_price}), with a new title and description from your GMC SEO prompt and the same photos, plus a side and a back view by Higgsfield (or by ChatGPT when Higgsfield has no credits). The original is not changed. Takes 1 place in today's 15% batch.`
    if (ap.kind === "variants") return `Every variant to ${c}${ap.new_price} (one price for the whole product); compare-at moves with the price (same % off), max 70% off. Counts as 1 feed change.`
    if (ap.kind === "chart") return "Size chart: only the size column is renamed to the store's format (S (UK 8/10) / S (US 4-6)); measurements stay the same. Not a Google feed change (the chart sits on the product page), so it doesn't use the store's 15%."
    if (ap.kind === "sizes") return `Size labels to the store's one format${ap.size_map && Object.keys(ap.size_map).length ? ` (${Object.entries(ap.size_map).map(([a, b]) => `${a} → ${b}`).join(", ")})` : ""}, sizes put in order S → 5XL, size chart rows get the UK / US numbers. Same variants and IDs. Counts as 1 feed change.`
    if (ap.kind === "recheck") return "Re-check with Google: every flagged variant's page is opened on the live store first (must load, stay on the product, be in stock). Only if all work, the product is sent to Google again so it re-crawls the page (no price, title or photo change). If a page fails, nothing is sent and you see why."
    if (ap.kind === "republish" && ap.dup_live) return "Goes LIVE: draft → active on every sales channel (Online Store, Google & YouTube…), read back from Shopify. With a USAdrop price it gets the 28-32% COGS price first. Counts as 1 feed change."
    if (ap.kind === "draft") return "Product goes to draft in Shopify (offline, out of the Google feed). Counts as 1 feed change and 1 of today's drafts."
    const pct = ap.old_price && ap.new_price ? Math.round(((ap.new_price - ap.old_price) / ap.old_price) * 1000) / 10 : null
    const head = `Price ${c}${ap.old_price} → ${c}${ap.new_price}${pct != null ? ` (${pct > 0 ? "+" : ""}${pct}%)` : ""} on every variant`
    if (ap.kind === "ladder") return `${head}: the next Price Ladder step. Counts as 1 feed change.`
    const ladder = (ap.all_steps?.length || 0) > 1 && ap.target_price ? ` Starts a Price Ladder to ${c}${ap.target_price}: ${usPriceOnly(a.store) ? "each next step comes here after 7 days on a price" : "each next step goes by itself after 7 days on a price, if orders held"} (Kevin: wait, not too fast).` : ""
    return `${head}. Counts as 1 feed change.${ladder}`
  }
  // Facts from Shopify: product status + today's room under the 15% feed rule (re-checked if > 10 min old)
  const applyFacts = (j: { statuses?: ProductFacts; room?: Record<string, Room>; error?: string }) => { setFacts(j.statuses || {}); setRoom(j.room || {}); setFactsError(j.error || null); setFactsReady(true) }
  const loadFacts = () =>
    fetch("/api/feed-watch?sync=1", { cache: "no-store" })
      .then((r) => r.json())
      .then(applyFacts)
      .catch(() => setFactsReady(true))
  // The last Shopify check straight from the database (seconds)
  const loadFactsNow = () =>
    fetch("/api/feed-watch", { cache: "no-store" })
      .then((r) => r.json())
      .then(applyFacts)
      .catch(() => {})
  // First open: that one, then the re-check of Shopify itself
  const loadFactsFirst = () => loadFactsNow().then(loadFacts)

  // Done marks live in the same store as the calendar to-dos (todos table).
  const loadDone = () =>
    fetch("/api/todos", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => setDoneKeys(new Set((j.doneKeys || []) as string[])))
      .catch(() => {})
  useEffect(() => {
    loadDone()
    loadFactsFirst()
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
  void storeOfId
  const togglePick = (ids: string[], on: boolean) => setPicked((s) => {
    const n = new Set(s) // several stores can be ticked and applied at the same time
    for (const id of ids) on ? n.add(id) : n.delete(id)
    return n
  })
  const payloadOf = (a: Alert) => ({ id: a.id, store: a.store, product: a.product, product_ids: a.product_ids, ...applyOf(a)! })
  const startJob = async (store: string, items: Alert[]) => {
    const r = await fetch("/api/product-actions/job", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store, items: items.map(payloadOf) }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { window.alert(`${storeLabel(store)}: ${j.error || `could not start (${r.status})`}`); return false }
    togglePick(items.map((a) => a.id), false)
    window.dispatchEvent(new CustomEvent("apply-run", { detail: { store, total: items.length, ok: 0, failed: 0 } }))
    return true
  }
  const summary = (items: Alert[]) => Array.from(new Set(items.map((a) => a.store))).map((st) => {
    const xs = items.filter((a) => a.store === st)
    const k = (kind: string) => xs.filter((a) => applyOf(a)!.kind === kind).length
    return `${storeLabel(st)}: ${xs.length} (${[k("draft") && `${k("draft")} draft`, k("price") && `${k("price")} price change`, k("variants") && `${k("variants")} variant price fix`, k("sizes") && `${k("sizes")} size name change`, k("remove_sizes") && `${k("remove_sizes")} product${k("remove_sizes") === 1 ? "" : "s"} with sizes removed (can't be undone)`, k("chart") && `${k("chart")} size chart`, k("draft_price") && `${k("draft_price")} draft price${k("draft_price") === 1 ? "" : "s"} (stays a draft)`, k("exclude") && `${k("exclude")} product${k("exclude") === 1 ? "" : "s"} with a colour excluded in Google Ads (stays for sale)`, k("ladder") && `${k("ladder")} ladder step`, k("duplicate") && `${k("duplicate")} bestseller duplicate`].filter(Boolean).join(", ")})`
  }).join("\n")
  // One store (its Approve and apply button) or every ticked fix in every store (the button above the stores)
  const approveAndApply = async (list: Alert[], resume = false) => {
    const items = list.filter((a) => (resume || picked.has(a.id)) && applyOf(a) && !runFor(a.store))
    if (!items.length) return
    const stores = Array.from(new Set(items.map((a) => a.store)))
    const msg = resume
      ? `Continue the ${items.length} fix${items.length === 1 ? "" : "es"} that were not confirmed?\n\n${summary(items)}\n\nFixes that did go through are set again to the same value, so nothing changes twice.`
      : `Apply ${items.length} fix${items.length === 1 ? "" : "es"} now?\n\n${summary(items)}\n\nRuns on the server: you can refresh or close this page, it keeps going. Stores run side by side. Prices change on every variant (compare-at moves with the price: same % off, max 70% off); drafts go offline; duplicates are made as new drafts. Google stores stay within the 15% feed target.`
    if (!window.confirm(msg)) return
    if (!resume && !window.confirm(`Sure? This changes ${items.length} product${items.length === 1 ? "" : "s"} in ${stores.length} store${stores.length === 1 ? "" : "s"} right away.`)) return
    for (const st of stores) await startJob(st, items.filter((a) => a.store === st))
    loadShared()
  }
  const stopJob = async (store: string) => {
    if (!window.confirm(`Stop ${storeLabel(store)} after the fix it's doing now? What's done stays done.`)) return
    await fetch("/api/product-actions/job", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store, stop: true }) })
    loadShared()
  }

  const lastParts = useRef<Parts["last"]>(new Map()) // the last good answer per list, for a reload that fails
  const loadAlerts = (silent = false) => {
    listAt.current = Date.now()
    const parts: Parts = { failed: [], last: lastParts.current }
    const get = (url: string) => () => fetch(url, { cache: "no-store" })
    // 30 / 14 / 7 days and the 7 days before that (drafting SOP windows).
    const gmc = loadPart(parts, "Google rejections", get("/api/gmc-disapproved"), (j) => (j.products || []) as DisapprovedInput[], [])
    // Price Suggestions and ready Price Ladder steps change the feed too, so they join the same ranked list
    const prices = loadPart(parts, "prices", get("/api/price-suggestions"), (j) => j as { suggestions?: PriceSuggestionInput[]; duplicates?: DuplicateInput[]; not_ready?: string[] }, {})
    const ladders = loadPart(parts, "Price Ladders", get("/api/price-ladder"), (j) => (j.ladders || []) as (LadderInput & { product_id?: string })[], [])
    // Live listings with a must-fix problem (the old Listings page) are listing fixes too
    // readAt = when Shopify really sent each store's data (it is cached up to 15 minutes)
    // Size charts still without the market number (owner only; others get nothing). Rides along with the listings.
    const chartScan = loadPart(parts, "size charts", get("/api/size-charts/labels?scan=1"), (j: { stores?: { store: string; products: Omit<ChartInput, "store">[]; error?: string }[] }) => {
      for (const x of j.stores || []) if (x.error) parts.failed.push(`size charts of ${storeLabel(x.store)}`)
      return (j.stores || []).flatMap((x) => x.products.map((p) => ({ ...p, store: x.store }))) as ChartInput[]
    }, [])
    const listings = loadPart(parts, "live listings", get("/api/listings"), (j: { listings?: ListingInput[]; stores?: { store: string; readAt: string | null; error?: string | null }[] }) => {
      for (const x of j.stores || []) if (x.error) parts.failed.push(`live listings of ${storeLabel(x.store)}`)
      return Object.assign(j.listings || [], { readAt: new Map((j.stores || []).map((x) => [x.store, x.readAt])) })
    }, Object.assign([] as ListingInput[], { readAt: new Map<string, string | null>() }))
    // Since live (SOP rules 1 and 4), 60 and 90 days (rules 3 and 2): a failed load leaves them out (30-day fallback)
    const opt = (from: string) => loadWindow(from, day(0)).catch(() => null)
    // The last 7 and 14 whole days, up to and including yesterday, as Adgain counts them: the coach's rule "7 and 14 days red"
    // (owner, 31 Dec 2026). Failed = no advice at all until it is read (incompleteStores), like the ones above
    const red = (n: number) => { const from = day(n), to = day(1); return loadWindow(from, to).then((w) => ({ ...w, from, to, read_at: w.generated_at })).catch(() => null) }
    // Price changes of the last 30 days: a product changed after its store data was read isn't offered a variant fix again.
    // null = the list couldn't be read (never "no changes": review-rule drafts are held then, audit 20 Dec 2026)
    // Never the last good list: a change made since then would be missing
    const changes = loadPart<DraftedChange[] | null>({ failed: parts.failed, last: new Map() }, "price changes", get("/api/product-actions/changes?days=30"), (j) => (Array.isArray(j.rows) ? j.rows : null), null)
    // Season per clothing type in each store's market (Seasons page): Kevin's "season over / searches falling" draft
    const seasons = Promise.all(Object.entries(COUNTRY_STORES).map(([c, stores]) =>
      loadPart(parts, `seasons ${c}`, get(`/api/season?view=categories&country=${c}`), (j) => (j.categories || []) as CategorySeason[], [])
        .then((cats) => stores.map((st) => [st, cats] as const))))
      .then((x) => new Map<string, CategorySeason[]>(x.flat()))
    // What the supplier says is out of stock and Shopify still sells (owner, 21 Dec 2026)
    const stockRead = fetch("/api/supplier-stock", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { items: [], errors: r.status === 403 ? [] : [`HTTP ${r.status}`] }))
      .then((j: { items?: StockInput[]; errors?: string[] }) => ({ items: j.items || [], errors: j.errors || [] })).catch((e: unknown) => ({ items: [] as StockInput[], errors: [String(e)] }))
    // Drafts whose price doesn't fit USAdrop's quote, as on Ready for Quotation (owner, 23 Dec 2026)
    const draftRead = fetch("/api/product-actions/draft-prices", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { items: [], errors: r.status === 403 ? [] : [`HTTP ${r.status}`] }))
      .then((j: { items?: DraftPriceInput[]; errors?: string[] }) => ({ items: j.items || [], errors: j.errors || [] })).catch((e: unknown) => ({ items: [] as DraftPriceInput[], errors: [String(e)] }))
    // The colours Google Ads Scaling says to exclude (coach Kevin, 31 Dec 2026)
    const excludeRead = fetch("/api/google-scaling?list=exclude", { cache: "no-store" }).then((r) => (r.ok ? r.json() : { items: [], errors: r.status === 403 ? [] : [`HTTP ${r.status}`] }))
      .then((j: { items?: ExcludeInput[]; errors?: string[] }) => ({ items: j.items || [], errors: j.errors || [] })).catch((e: unknown) => ({ items: [] as ExcludeInput[], errors: [String(e)] }))
    // How the owner drafts, for the "Fits how you draft" lines (owner, 1 Jan 2027). Not read = no such lines, and it is said
    const patternRead = fetch("/api/product-actions/draft-pattern", { cache: "no-store" }).then(async (r) => {
      const j = await r.json().catch(() => null)
      return r.ok && j?.limits ? { saved: j as SavedPattern, error: null } : { saved: null, error: r.status === 403 || r.ok ? null : j?.error || `HTTP ${r.status}` }
    }).catch((e: unknown) => ({ saved: null, error: String(e) }))
    return Promise.all([loadWindow(day(29), day(0)), loadWindow(day(13), day(0)), loadWindow(day(6), day(0)), loadWindow(day(13), day(7)), gmc, prices, ladders, listings, opt(LIFE_FROM), opt(day(59)), opt(day(89)), changes, seasons, chartScan, stockRead, draftRead, excludeRead, red(7), red(14), patternRead])
      .then(([d30, d14, d7, prev7, dis, pr, ld, li, life, d60, d90, chRead, sea, charts, stock, draftPrices, excl, red7, red14, pat]) => {
        setPattern(pat.saved)
        const ch = chRead || []
        const season = (store: string, title: string): SeasonHint | null => {
          const cat = categoryOf(title)
          const c = cat === "Other" ? null : (sea.get(store) || []).find((x) => x.category === cat)
          return c ? { category: c.category, status: c.status, growth: c.growth } : null
        }
        const daily: Record<string, number> = {}
        for (const l of ld) if (l.status === "active" && !l.is_last && l.can_advance && !l.by_hand) daily[l.store] = (daily[l.store] || 0) + 1
        setLadderDaily(daily)
        // A price changed less than 7 days ago (Prices cooldown) or on an active Price Ladder is waiting for its
        // check: a plain "raise / lower the price" alert for it (no exact price) is left out, not sent to "Fix by
        // hand" (owner, 11 Dec 2026). It comes back as an exact price suggestion once the wait is over.
        const nowIso = new Date().toISOString()
        const waitKey = (st: string, name: string) => `${st}|${name.trim().toLowerCase()}`
        // By product id too: a renamed product's ladder still has the old name (audit, 22 Dec 2026)
        const waiting = new Set([
          ...(pr.suggestions || []).filter((x) => x.cooldown_until && x.cooldown_until > nowIso).flatMap((x) => [waitKey(x.store, x.product_name), ...(x.product_ids || []).map((id) => `${x.store}#${id}`)]),
          ...ld.filter((x) => x.status === "active").flatMap((x) => [waitKey(x.store, x.product_name), `${x.store}#${x.product_id}`]),
        ])
        // Prices or ladders never loaded: which products wait isn't known, so none of these alerts show
        const waitUnknown = ["prices", "Price Ladders"].some((x) => parts.failed.includes(x) && !parts.last.has(x))
        // A product whose price was changed in Shopify after its store data was read already has one price for every
        // variant (setPrice reads every variant back): don't offer "Fix variant prices" again from the older copy
        // (owner, 15 Dec 2026: S&A showed 10 products to fix that were applied an hour before)
        const fixedSince = (l: ListingInput) => {
          const at = li.readAt.get(l.store)
          return !!at && ch.some((c) => c.store === l.store && c.product_id === String(l.id) && c.kind === "price" && c.at > at)
        }
        // Same for size renames applied after the store data was read (the 15-minute store copy still shows the old sizes)
        const sizedSince = (l: ListingInput) => {
          const at = li.readAt.get(l.store)
          return !!at && ch.some((c) => c.store === l.store && c.product_id === String(l.id) && c.kind === "title" && c.at > at)
        }
        // And for a product type set after the store data was read
        const typedSince = (l: ListingInput) => {
          const at = li.readAt.get(l.store)
          return !!at && ch.some((c) => c.store === l.store && c.product_id === String(l.id) && c.kind === "settings" && c.at > at && isTypeChange(c))
        }
        // Half the sales = no advice: a store Shopify didn't answer fully for waits (owner, 19 Dec 2026)
        const incomplete = incompleteStores([d30, d14, d7, prev7, life, d60, d90, red7, red14], d30.stores.map((s) => s.store))
        const built = buildAlerts({ incomplete, d30: d30.products, d14: d14.products, d7: d7.products, prev7: prev7.products, stores: d30.stores, life: life?.products, d60: d60?.products, d90: d90?.products, live: li.filter((l) => l.publishedAt).map((l) => ({ store: l.store, id: l.id, title: l.title, publishedAt: l.publishedAt! })), season, priceChanges: ch, priceChangesUnread: !chRead, red7, red14, pattern: pat.saved ? patternRule(pat.saved) : null })
        const notWaiting = (a: Alert) => !(["raise", "lower"].includes(actionOf(a)) && !a.apply && a.product && (waitUnknown || waiting.has(waitKey(a.store, a.product)) || a.product_ids.some((id) => waiting.has(`${a.store}#${id}`))))
        setAlerts([...ladderAlerts(ld, signOf), ...disapprovedAlerts(dis), ...listingAlerts(li), ...built.filter(notWaiting), ...priceAlerts(pr.suggestions || [], signOf), ...draftPriceAlerts(draftPrices.items, signOf), ...variantPriceAlerts(li.filter((l) => !fixedSince(l)), signOf), ...sizeFormatAlerts(li.filter((l) => !sizedSince(l))), ...sizeTodoAlerts(li.filter((l) => !sizedSince(l) && !l.sizeFix)), ...chartLabelAlerts(charts), ...productTypeAlerts(li.filter((l) => !typedSince(l))), ...duplicateAlerts(pr.duplicates || [], signOf), ...duplicateLiveAlerts(ch, new Set(li.map((l) => `${l.store}|${l.id}`)), new Set(li.map((l) => l.store))), ...stockAlerts(stock.items), ...excludeAlerts(excl.items.filter((x) => !incomplete.has(x.store)), d30.products, d30.stores, { from: day(29), to: day(0) })])
        // Only products that are live (a drafted one isn't waiting for anything)
        const liveNow = new Set(li.map((l) => waitKey(l.store, l.title)))
        const liveIds = new Set(li.map((l) => `${l.store}|${l.id}`))
        const rowsW = waitingPrices(pr.suggestions || [], signOf)
        const inRows = new Set(rowsW.map((w) => waitKey(w.store, w.product)))
        setWaitingRows([...rowsW, ...waitingLadders(ld, signOf).filter((w) => !inRows.has(waitKey(w.store, w.product)))]
          .filter((w) => liveNow.has(waitKey(w.store, w.product)) || liveIds.has(`${w.store}|${w.product_id}`) || !li.some((l) => l.store === w.store))
          .sort((x, y) => x.ready.localeCompare(y.ready)))
        setMonitored(d30.products.filter((p) => p.ad_spend != null || p.units_sold > 0).length)
        // Stores without price advice now (ad spend not read); incomplete sales have their own line
        const noPrices = (pr.not_ready || []).filter((s) => !incomplete.has(s)).map((s) => `prices of ${storeLabel(s)}`)
        setWarnings([...notLoaded([...parts.failed, ...noPrices]), ...(incomplete.size ? [incompleteText(Array.from(incomplete).map(storeLabel))] : []), ...(d30.errors || []).filter((e) => !e.includes("no Shopify token") && !e.includes(": Shopify orders ")), ...stock.errors.slice(0, 2).map((e) => `Supplier out-of-stock list: ${e}`), ...draftPrices.errors.slice(0, 2).map((e) => `Prices of drafts: ${e}`), ...excl.errors.slice(0, 2).map((e) => `Exclude list (Google Ads): ${e}`), ...(pat.error ? [`How you draft: ${pat.error}`] : [])])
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
  // "Read Slack and reprice" (ReadSlack.tsx): the list again after it, and what changed in it
  const slack = useReadSlack(async (): Promise<ListDiff> => {
    const old = latest.current
    await Promise.all([loadAlerts(true), loadFacts(), loadDone()])
    if (latest.current === old) return null
    const before = new Set(old.map((a) => a.id)), now = new Set(latest.current.map((a) => a.id))
    const added = latest.current.filter((a) => !before.has(a.id))
    return { added: added.length, prices: added.filter((a) => ["raise", "lower", "ladder"].includes(actionOf(a))).length, offline: added.filter((a) => a.id.startsWith("stock|")).length, gone: old.filter((a) => !now.has(a.id)).length }
  }, loading)
  // The full alert list (GMC, prices, listings, seasons, 9 sales windows) is rebuilt after a data sync (every 10 minutes),
  // a change in any tab or coming back to the tab, not on the 1-minute tick (Supabase disk IO + egress, 15 Dec 2026)
  useLiveReload((reason) => Promise.all([reason === "tick" ? null : loadAlerts(true), loadDone(), loadFacts()]))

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
      : kind === "draft_price" ? { eur: 0, score: 0, reasons: ["nothing yet, it's a draft"], trend: null }
      // Not read = nothing said: it showed "€0 ad spend, 0 sales in 30 days" under a product that did sell (1 Jan 2027)
      : kind === "draft" && !f ? { eur: 0, score: 0, reasons: [], trend: null }
      : kind === "duplicate" ? { eur: 0, score: 0, reasons: [a.why[0] || "bestseller"], trend: null }
      : kind === "exclude" ? { eur: a.numbers?.spend30 ?? 0, score: a.numbers?.spend30 ?? 0, reasons: [`€${a.numbers?.spend30 ?? 0} ad spend in 30 days without a sale`], trend: null }
      // Variant fixes rank by the product's real 30-day sales, then ad spend: the most-bought and most-clicked products
      // show the wrong price to the most shoppers (owner, 15 Dec 2026: "best ranking based on data")
      // Size format fixes the same way: best sellers first (owner, 15 Dec 2026)
      // A colour the supplier can't ship ranks the same way: the more it sells, the more refunds it makes (21 Dec 2026)
      : kind === "variants" || kind === "sizes" || kind === "chart" || kind === "stock" || kind === "ptype" ? (() => {
          const rev = f ? f.revenue_30d : a.numbers?.revenue30 ?? 0, spend = f ? f.spend_30d : a.numbers?.spend30 ?? 0
          const at = Math.round(rev || spend)
          return { eur: at, score: at, reasons: [a.why[0] || "variant prices differ", rev ? `€${Math.round(rev)} sales in 30 days on this product` : spend ? `€${Math.round(spend)} ad spend in 30 days, no sales yet` : "no sales or ad spend in 30 days"], trend: null }
        })()
      : scoreChange({ action: kind === "ladder" ? "raise" : kind, m: f, changePct: pct, spend30: a.numbers?.spend30, revenue30: a.numbers?.revenue30, units30: a.numbers?.units30, beRoas: a.numbers?.beRoas ?? undefined }))
  }
  // One ranked list for every kind of fix, from the numbers: euros per month at stake (with trend) first,
  // then how urgent (critical before warning), then fix before draft before raise when equal.
  const SEV_ORDER: Record<Severity, number> = { critical: 0, warning: 1, info: 2 }
  // Owner's order (2026-12-10): 1 GMC fixes (Google rejected it), 2 urgent drafts (critical: spending with no
  // sales or losing money), 3 Price Ladder steps due today, 4 other drafts, 5 price changes,
  // then 6 variant price fixes (owner, 11 Dec 2026: one price per product, max 70% off; "for the next ones"). Within a group: euros at stake.
  const tier = batchTier
  openAll.sort((a, b) => tier(a) - tier(b) || (prio.get(b.id)?.score || 0) - (prio.get(a.id)?.score || 0) || SEV_ORDER[a.severity] - SEV_ORDER[b.severity])
  // One action per product (drafting it makes a fix or price raise pointless)
  const { keep: deduped, covered } = onePerProduct(openAll)
  const open = deduped.filter((a) => actionOf(a) !== "watch")
  const watching = deduped.filter((a) => actionOf(a) === "watch")
  const rankOf = new Map(open.map((a, i) => [a.id, i + 1]))
  // Today's batch per store: every feed change (draft, fix, raise) in rank order until the store's 15% room is used
  // Today's 30 (override) counts what already changed today, so a finished store doesn't refill
  // Only needed fixes get a place; optional ones never use the store's room
  // Size chart labels are no feed change: always today, without a place in the 15%
  // Always filled up to the max (owner, 23 Dec 2026): what the needed fixes leave over goes to small improvements, the
  // rest is the next batch. A product that changed today already takes no extra place
  const roomToday = roomNow(room, shared.changed)
  const plan = planToday(open.filter(batchNeeded), roomToday, appliedOk, { changed: countedToday, keep: toLaunch })
  const inBatch = (a: Alert) => batchNeeded(a) && plan.get(a.id) !== "tomorrow"
  const batchStores = Array.from(new Set([...open, ...waitingRows].map((a) => a.store))).sort((x, y) =>
    open.filter((a) => a.store === y && inBatch(a)).reduce((n, a) => n + (prio.get(a.id)?.eur || 0), 0) -
    open.filter((a) => a.store === x && inBatch(a)).reduce((n, a) => n + (prio.get(a.id)?.eur || 0), 0))
  const matchesFilters = (a: Alert) => passes(fStore, a.store) && passes(fSev, a.severity)
  const visible = open.filter(matchesFilters)
  const visibleDone = done.filter(matchesFilters)
  const count = (s: Severity) => open.filter((a) => a.severity === s).length

  const fmtT = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" }) : "")
  const resOf = (a: Alert) => {
    const ch = changedOf(a)
    // Server job result first; this browser's old saved results only when they were a success (an old
    // "Shopify busy" from the in-browser runs is stale: those products simply still need applying)
    return (jobResult(a.id)?.ok || !ch ? jobResult(a.id) : undefined) || (applied[a.id]?.ok ? applied[a.id] : undefined) || (ch ? { ok: true, msg: `${ch.kind === "price" && ch.new_value && !ch.new_value.includes(",") ? `now ${ch.new_value} · ` : ""}${fmtT(ch.applied_at)}` } : undefined)
  }
  // A store's batch in clear groups (owner, 11 Dec 2026: "not clear what is applied, what not, what is fix"):
  // 1 applied in Shopify today (green) · 2 the button can apply (tick + Approve and apply) · 3 by hand
  const batches = batchStores.map((store) => {
    const today = open.filter((a) => a.store === store && inBatch(a))
    const doneA = today.filter((a) => resOf(a)?.ok)
    const autoA = today.filter((a) => !resOf(a)?.ok && applyOf(a))
    const handA = today.filter((a) => !resOf(a)?.ok && !applyOf(a))
    const next = open.filter((a) => a.store === store && batchNeeded(a) && !inBatch(a)) // in rank order: the next batch
    // Changed today but no longer in the batch (its alert closed by itself): still listed as done
    // Only products whose batch row is already green: a product with an open price fix still lists its other change (e.g. a size rename) here
    const listed = new Set(doneA.flatMap((a) => [`${a.product_ids[0] || ""}`, (a.product || "").toLowerCase()]))
    const seen = new Set<string>()
    const extra = [...(shared.changed[store] || []), ...(shared.drafts[store] || [])].filter((c) => {
      if (listed.has(c.product_id) || (c.title && listed.has(c.title.toLowerCase())) || seen.has(c.product_id)) return false
      seen.add(c.product_id); return true
    })
    const waitingHere = waitingRows.filter((w) => w.store === store)
    return { store, today, doneA, autoA, handA, next, extra, waitingHere, nDone: doneA.length + extra.length, nLeft: autoA.length + handA.length }
  })
  const batchDone = batches.reduce((n, b) => n + b.nDone, 0)
  const batchLeft = batches.reduce((n, b) => n + b.nLeft, 0)
  // Two columns without empty holes: the next store goes in the shortest one (one column, same order, on a phone)
  const cols: { i: number; b: (typeof batches)[number] }[][] = [[], []]
  const tall = [0, 0]
  batches.forEach((b, i) => {
    const c = tall[0] <= tall[1] ? 0 : 1
    cols[c].push({ i, b })
    tall[c] += 4 + b.today.length + (b.waitingHere.length > 8 ? 1 : b.waitingHere.length)
  })
  const shownFixes = allFixes ? visible : visible.slice(0, FIRST_FIXES)

  return (
    <PageShell
      title="Product Alerts"
      breadcrumb="Front End → Product Alerts"
      description="Each alert shows the problem, why (the numbers) and how to fix it. First products Google (GMC) rejected, then the Ascend Drafting System rules (last 30 / 14 / 7 days)."
    >
      <HeroCard ring={batchDone + batchLeft ? batchDone / (batchDone + batchLeft) : 0} done={!loading && batchLeft === 0 && batchDone > 0}
        title="Today's batch = the fixes that fit in today's 15% feed room, all stores, always filled up to the max. What doesn't fit is the next batch. The ring fills as they are applied in Shopify."
        kicker="Today's batch · all stores" value={loading ? "…" : String(batchLeft)} label={`fix${batchLeft === 1 ? "" : "es"} left to do`}
        note={loading ? undefined : `${batchDone} applied today · fits in today's 15%`}
        tiles={[
          // Numbers only (owner, 17 Dec 2026): severity and store are filtered in the filter row, Done opens at the
          // bottom of the list, the Numbers tab is in the tab bar
          { label: "Fixes to do", value: loading ? "…" : String(open.length), sub: "today and next batches" },
          { label: "Critical (act now)", value: loading ? "…" : String(count("critical")), tone: !loading && count("critical") > 0 ? "red" : undefined, sub: "rejected or losing money" },
          { label: "Done", value: loading ? "…" : String(done.length), sub: autoDone ? `${autoDone} closed by ${autoDone === 1 ? "itself" : "themselves"}` : "marked done" },
          { label: "Products with metrics", value: loading ? "…" : String(monitored), sub: liveTotal ? `of ${liveTotal.toLocaleString("en-GB")} live, last 30 days` : "sales or ad spend, 30 days" },
        ]} />
      <FixBanner onApply={(ctx) => {
        if (ctx.store) setFStore(ctx.store)
        setFSev("critical")
      }} />
      <FilterBar right={slack.button}>
        <FilterSelect label="Store" options={stores.map((s) => ({ value: s, count: alerts.filter((a) => a.store === s).length }))} value={fStore} onChange={setFStoreF} />
        <FilterSelect
          label="Severity"
          options={(["critical", "warning", "info"] as Severity[]).map((s) => ({ value: s, label: SEV[s].label, count: count(s) }))}
          value={fSev}
          onChange={setFSevF}
        />
      </FilterBar>
      {slack.below}

      {error && <Notice tone="error">Could not load product data: {error}.</Notice>}
      {warnings.length > 0 && (
        <Notice tone="warning">Some data did not load, so some alerts may be missing. {warnings.join(" ")}</Notice>
      )}

      <div id="alert-list" />
      {factsError && <Notice tone="warning">Shopify product check: {factsError}</Notice>}
      {/* one place: the feed limit bar is shown once by the Product Actions page, above the tabs (owner, 17 Dec 2026) */}

      {!loading && open.length > 0 && (
        <div className="mb-4" id="todays-batch">
          {/* The ticked fixes of every store: one selection bar (owner, 17 Dec 2026). Each store card keeps its own
              Select all and Approve and apply for that store only. */}
          {(() => {
            const ticked = open.filter((a) => picked.has(a.id) && applyOf(a) && !runFor(a.store) && (inBatch(a) || a.optional))
            const nStores = new Set(ticked.map((a) => a.store)).size
            return (
              <SelectionBar count={ticked.length} className="mb-4 !px-5 !py-3 !rounded-[18px]"
                left={(
                  <span className="min-w-0">
                    <span className="block text-[15px] font-medium" style={{ color: "var(--text)" }} title="Order: Google rejections, urgent drafts, Price Ladder steps, other drafts and price changes (most euros per month first), then small improvements until each store's 15% feed room is full. The rest is the next batch and moves up by itself.">Today&apos;s batch per store</span>
                    <span className="block text-[12px] mt-0.5" style={{ color: running.length > 0 ? "#64b5ff" : "var(--text-dim)" }}>
                      {running.length > 0 ? `Applying now: ${running.map((r) => `${storeLabel(r.store)} ${r.ok + r.failed}/${r.total}`).join(" · ")}` : "Tick fixes, then Approve and apply. It runs on the server: safe to refresh or close the page."}
                    </span>
                  </span>
                )}>
                <Button size="sm" variant="primary" disabled={!ticked.length} onClick={() => approveAndApply(ticked)}>Approve and apply all ticked{ticked.length ? ` (${ticked.length} in ${nStores} store${nStores === 1 ? "" : "s"})` : ""}</Button>
              </SelectionBar>
            )
          })()}
          <div className="flex flex-col gap-std lg:grid lg:grid-cols-2">
            {cols.map((col, c) => <div key={c} className="contents lg:flex lg:flex-col lg:gap-[var(--space-gap)] lg:[&>:last-child]:flex-1">{col.map(({ i: at, b }) => {
              const { store, today, doneA, autoA, handA, next, extra, waitingHere, nDone, nLeft } = b
              // Everything in the batch counts toward the store's 15%, duplicates included (owner, 10 Dec 2026); size charts
              // aren't feed changes and use none of it (owner, 19 Dec 2026)
              const todo = [...autoA, ...handA]
              const chartsToday = todo.filter((a) => actionOf(a) === "chart").length
              const draftsToday = todo.filter((a) => actionOf(a) === "draft_price").length
              const exclToday = todo.filter((a) => actionOf(a) === "exclude").length
              const dupToday = todo.filter((a) => actionOf(a) === "duplicate").length
              // Can be ticked, never selected by itself (owner, 19 Dec 2026: sizes only one competitor store was checked for)
              const optional = open.filter((a) => a.store === store && a.optional && applyOf(a))
              const r = roomToday[store]
              // Places of today's 15%: taken by these fixes, kept for new products that can still go live today, free
              const places = r?.limit ? batchPlaces(todo, r.left, toLaunch[store] || 0, countedToday) : null
              const feedToday = places ? places.fixes : todo.length - chartsToday - draftsToday - exclToday
              const noPlace = todo.length - feedToday - chartsToday - draftsToday - exclToday // on products that changed today already
              const eur = todo.reduce((n, a) => n + (prio.get(a.id)?.eur || 0), 0)
              const nextDay = waitingHere[0] ? dayOf(waitingHere[0].ready) : null
              const nextN = waitingHere.filter((w) => dayOf(w.ready) === nextDay).length
              return (
                <section key={store} className="glass rounded-2xl spot card-pad" style={{ order: at }} {...spotlight} aria-label={`${storeLabel(store)}: today's batch`}>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 mb-1">
                    <div className="min-w-0 flex-1 basis-[200px]">
                      <h3 className="text-[16px] font-medium tracking-[-0.01em] flex items-center gap-2" style={{ color: "var(--text)" }}><span aria-hidden className="w-2 h-2 rounded-full" style={{ background: STORE_COLORS[store] || "#666" }} />{storeLabel(store)}</h3>
                      <div className="text-[12px] mt-0.5 cursor-help" style={{ color: "var(--text-dim)" }} title={(() => {
                        const feed = r?.limit && r.pct ? Math.round((r.limit * 100) / r.pct) : 0
                        const pctToday = feed ? Math.round(((r!.used + feedToday) / feed) * 1000) / 10 : null
                        return [
                          pctToday != null ? `${pctToday}% of the feed today${r!.used ? ` (incl. ${r!.used} already changed)` : ""}` : "",
                          batchOverrideToday() && r?.limit ? `today only: max ${BATCH_OVERRIDE.perStore}, variant price fixes first` : "",
                          r?.limit && feedToday > r.left ? `${feedToday - r.left} over the 15% room: variant price fixes, competitor price raises and bestseller duplicates may use the room up to the 20% maximum (owner, 11/15/16 Dec 2026)` : "",
                          dupToday ? `incl. ${dupToday} bestseller duplicate${dupToday === 1 ? "" : "s"}` : "",
                          eur > 0 ? `~€${eur}/month at stake` : "",
                          noPlace > 0 ? `${noPlace} on products that changed today already: no extra place` : "",
                          places?.launches ? `${places.launches} place${places.launches === 1 ? "" : "s"} kept for new products that can still go live today (1 product = 1 change)` : "",
                          next.length ? `${next.length} in the next batch` : "",
                          r?.limit ? `drafts left ${r.draftsLeft}` : "",
                          ladderDaily[store] ? `${ladderDaily[store]} Price Ladder step${ladderDaily[store] === 1 ? "" : "s"} go by themselves in the 07:45 run` : "",
                        ].filter(Boolean).join("\n")
                      })()}>
                      {nLeft} to do{chartsToday || draftsToday || exclToday || noPlace > 0 ? ` (${[`${feedToday} feed`, noPlace > 0 && `${noPlace} without a place`, chartsToday && `${chartsToday} size chart${chartsToday === 1 ? "" : "s"}`, draftsToday && `${draftsToday} draft price${draftsToday === 1 ? "" : "s"}`, exclToday && `${exclToday} exclude${exclToday === 1 ? "" : "s"}`].filter(Boolean).join(" + ")})` : ""}{places ? ` · ${!r!.left ? "today's 15% is used" : places.free ? `${places.free} of ${r!.left} places free` : `all ${r!.left} places filled`}${places.launches ? `, ${places.launches} for new products` : ""}` : ""}{r?.limit && feedToday > r.left ? ` + ${feedToday - r.left} up to the 20% max` : ""}{eur > 0 ? ` · ~€${eur}/mo` : ""}
                      </div>
                    </div>
                    {[...today, ...optional].some((a) => applyOf(a)) && (() => {
                      const todo = (a: Alert) => applyOf(a) && !changedOf(a) && !applied[a.id]?.ok && !jobResult(a.id)?.ok
                      const able = today.filter(todo)
                      const ids = able.map((a) => a.id)
                      const tickable = [...able, ...optional.filter(todo)]
                      const n = tickable.filter((a) => picked.has(a.id)).length
                      const allOn = ids.every((id) => picked.has(id))
                      const sr = runFor(store)
                      const mine = !!sr
                      const stopped = stoppedFor(store)
                      // Never a bestseller copy: it can exist in Shopify already, and doing it again makes a second one (audit, 22 Dec 2026)
                      const left = stopped ? today.filter((a) => applyOf(a) && applyOf(a)!.kind !== "duplicate" && (stopped.queued.includes(a.id) || stopped.busy.includes(a.id) || stopped.results[a.id]?.ok === false) && !changedOf(a) && !applied[a.id]?.ok) : []
                      return (
                        <span className="ml-auto flex flex-wrap justify-end items-center gap-2">
                          {!mine && ids.length > 0 && <button className="text-[12px] hover:underline" style={{ color: "#64b5ff" }} disabled={mine} onClick={() => togglePick(ids, !allOn)}>{allOn ? "Clear" : `Select all ${ids.length}`}</button>}
                          {!mine && left.length > 0 && <Button size="sm" variant="primary" onClick={() => approveAndApply(left, true)} title="The job stopped before these were confirmed">Continue {left.length} not confirmed</Button>}
                          {mine && <Button size="sm" variant="ghost" onClick={() => stopJob(store)}>Stop</Button>}
                          <Button size="sm" disabled={!n || mine} onClick={() => approveAndApply(tickable)}>{sr ? `Applying… ${sr.ok + sr.failed} of ${sr.total}` : `Approve and apply${n ? ` ${n}` : ""}`}</Button>
                        </span>
                      )
                    })()}
                  </div>
                  {(() => {
                    const stopped = stoppedFor(store)
                    if (!stopped) return null
                    const copy = today.some((a) => applyOf(a)?.kind === "duplicate" && (stopped.queued.includes(a.id) || stopped.busy.includes(a.id)))
                    return (
                      <div className="my-2 text-[12px] callout" style={{ color: "var(--text)" }}>
                        <span aria-hidden className="inline-block w-2 h-2 rounded-full mr-2" style={{ background: "var(--orange)" }} />The last run stopped at <b>{stopped.ok + stopped.failed} of {stopped.total}</b>. What went through is green below; click <b>Continue … not confirmed</b> to do the rest.{copy ? " A bestseller copy isn't continued: look for it in Shopify first, then tick it again." : ""}
                        <button className="ml-2 underline" style={{ color: "var(--text-dim)" }} onClick={() => fetch("/api/product-actions/run", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store, total: stopped.total, ok: stopped.ok, failed: stopped.failed, finished: true }) }).then(loadShared)}>Hide</button>
                      </div>
                    )
                  })()}
                  {(() => {
                    const sr = runFor(store)
                    if (!sr) return null
                    return (
                      <div className="my-2">
                        <div className="h-[6px] rounded-full overflow-hidden flex" style={{ background: "rgba(255,255,255,0.08)" }}>
                          <div style={{ width: `${(sr.ok / sr.total) * 100}%`, background: "var(--green)", transition: "width .4s" }} />
                          <div style={{ width: `${(sr.failed / sr.total) * 100}%`, background: "var(--red)", transition: "width .4s" }} />
                        </div>
                        <div className="mt-1 text-[11.5px]" style={{ color: "var(--text)" }}>
                          <b style={{ color: "var(--green)" }}>{sr.ok} of {sr.total} confirmed</b>{sr.failed ? <> · <b style={{ color: "var(--red)" }}>{sr.failed} failed</b></> : null} · {sr.total - sr.ok - sr.failed} to go <span style={{ color: "var(--text-dim)" }}>(safe to refresh)</span>
                        </div>
                      </div>
                    )
                  })()}
                  {(() => {
                    // Why some were not applied: said once per reason, not on every row (the row keeps a red cross, hover = why)
                    const bad = today.filter((a) => jobResult(a.id) && !jobResult(a.id)!.ok && !changedOf(a))
                    if (!bad.length) return null
                    const why = new Map<string, number>()
                    for (const a of bad) { const w = shortFail(jobResult(a.id)!.msg); why.set(w, (why.get(w) || 0) + 1) }
                    return (
                      <div className="my-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]" style={{ color: "var(--red)" }}>
                        <span className="min-w-0 flex-1">{bad.length} not applied: {why.size === 1 ? Array.from(why.keys())[0] : Array.from(why).map(([w, n]) => `${n}× ${w}`).join(" · ")}</span>
                        {!runFor(store) && <button className="text-[12px] hover:underline" onClick={() => togglePick(bad.map((a) => a.id), true)}>Tick {bad.length} failed</button>}
                      </div>
                    )
                  })()}
                  {(() => {
                    // later = a row of the next batch: it can be read, not ticked (there is no place for it today)
                    const renderRow = (a: Alert, i: number, later = false) => {
                        const kind = actionOf(a)
                        const sr = runFor(a.store)
                        const res = resOf(a)
                        const link = shopifyLink(a)
                        const check = checkLink(a)
                        const isOpen = openRow.has(a.id)
                        const idle = !res?.ok && !sr?.busy.has(a.id) && !sr?.queued.has(a.id)
                        return (
                          <li key={a.id} className="todo-row">
                          <div className="flex items-center gap-2.5 min-h-[38px] text-[13px]" style={{ background: sr?.busy.has(a.id) ? "rgba(255,255,255,0.05)" : undefined }}>
                            {res?.ok
                              ? <Mark ok title={kind === "exclude" ? "Excluded in Google Ads" : "Changed in Shopify"} />
                              : applyOf(a) && !later
                              ? <PickBox on={picked.has(a.id)} onChange={(on) => togglePick([a.id], on)} label={`Select "${a.product || a.issue}"`} title={kind === "exclude" ? "Select to exclude in Google Ads" : "Select to apply in Shopify"} />
                              : <span className="w-[18px] shrink-0" title={later ? "Next batch: today's places are taken" : "Do this one by hand"} />}
                            <span className="w-4 shrink-0 text-right tabular-nums text-[11.5px]" style={{ color: "var(--text-dim)" }} title={`Rank ${rankOf.get(a.id)} across all stores`}>{i + 1}</span>
                            <button type="button" aria-expanded={isOpen} className="min-w-0 flex-1 text-left self-stretch max-sm:py-1.5" style={{ color: "var(--text)" }} title="Click to see what changes and why" onClick={() => toggleRow(a.id)}>
                              <span className="block truncate">{a.product || a.issue}</span>
                              <span className="block sm:hidden text-[11.5px]" style={{ color: kind === "draft" ? "#ff6961" : "var(--text-dim)" }}>{a.label || ACTION_LABEL[kind]}</span>
                            </button>
                            {res && !res.ok && <Mark title={res.msg} />}
                            {res?.ok && <span className="shrink-0 text-[11.5px] truncate max-w-[220px]" style={{ color: "var(--green)" }} title={res.msg}>{res.msg}</span>}
                            {sr?.busy.has(a.id) && <span className="shrink-0 text-[11.5px]" style={{ color: "var(--text)" }}>applying…</span>}
                            {sr?.queued.has(a.id) && <span className="shrink-0 text-[11.5px]" style={{ color: "var(--text-dim)" }}>waiting</span>}
                            <span className="swap shrink-0 text-[12px] whitespace-nowrap max-sm:!hidden">
                              <span style={{ color: kind === "draft" ? "#ff6961" : "var(--text-muted)" }}>{a.label || ACTION_LABEL[kind]}</span>
                              {idle && <button type="button" className="hover:underline" style={{ color: "#64b5ff" }} onClick={() => setDone(a, true)} title="Hide it: you did it yourself, or it's not needed">Mark done</button>}
                            </span>
                            <span className="w-[46px] shrink-0 text-right tabular-nums text-[12px]" style={{ color: "var(--text-dim)" }} title="Euros per month at stake">{(prio.get(a.id)?.eur || 0) > 0 ? `€${prio.get(a.id)!.eur}` : ""}</span>
                            <button type="button" tabIndex={-1} aria-hidden onClick={() => toggleRow(a.id)} className="shrink-0" style={{ color: "var(--text-dim)" }}><Chevron open={isOpen} size={13} /></button>
                          </div>
                          {openRow.has(a.id) && (
                            <div className="sm:ml-[54px] mb-3 callout text-[12px] leading-relaxed space-y-1">
                              <div><b style={{ color: "var(--text)" }}>{a.change ? "Change" : "What changes"}:</b> {changeText(a)}</div>
                              {a.change
                                ? <>
                                    {a.why[0] && <div><b style={{ color: "var(--text)" }}>Why:</b> {a.why[0]}</div>}
                                    {a.why.length > 1 && (a.source
                                      ? <div><b style={{ color: "var(--text)" }}>Numbers:</b><ul className="list-disc pl-4">{a.why.slice(1).map((w, k) => <li key={k}>{w}</li>)}</ul></div>
                                      : <div><b style={{ color: "var(--text)" }}>Numbers:</b> {a.why.slice(1).join(" · ")}</div>)}
                                    {a.source && <div><b style={{ color: "var(--text)" }}>Where from:</b> {a.source}</div>}
                                  </>
                                : <>
                                    <div><b style={{ color: "var(--text)" }}>Why:</b> {a.rule}: {a.issue}.</div>
                                    {a.why.length > 0 && <ul className="list-disc pl-4">{a.why.map((w, k) => <li key={k}>{w}</li>)}</ul>}
                                  </>}
                              {(prio.get(a.id)?.reasons || []).length > 0 && <div><b style={{ color: "var(--text)" }}>At stake:</b> {prio.get(a.id)!.reasons.join(" · ")}{(prio.get(a.id)?.eur || 0) > 0 ? ` (~€${prio.get(a.id)!.eur}/month)` : ""}</div>}
                              <div><b style={{ color: "var(--text)" }}>How:</b> {a.fix}</div>
                              {a.caveat && <div style={{ color: "var(--text-dim)" }}>{a.caveat}</div>}
                              <div className="flex gap-3 pt-0.5">
                                {check && <a href={check} target="_blank" rel="noreferrer" className="underline" style={{ color: "#64b5ff" }}>Check on Insights →</a>}
                                {link && <a href={link} target="_blank" rel="noreferrer" className="underline" style={{ color: "#64b5ff" }}>Open in Shopify →</a>}
                                {a.action && <a href={a.action.href} className="underline" style={{ color: "#64b5ff" }}>{a.action.label}</a>}
                                {idle && <button type="button" className="touch-only underline" style={{ color: "#64b5ff" }} onClick={() => setDone(a, true)}>Mark done</button>}
                              </div>
                            </div>
                          )}
                          </li>
                        )
                    }
                    return (
                      <>
                        {nDone > 0 && (
                          <BatchSection tone="var(--green)" title="Applied today" n={nDone} closed>
                            {doneA.map((a, i) => renderRow(a, i))}
                            {extra.map((c, i) => (
                              <li key={`x-${c.product_id}-${i}`} className="todo-row flex items-center gap-2.5 min-h-[38px] text-[13px]">
                                <Mark ok title={c.kind === "exclude" ? "Excluded in Google Ads" : "Changed in Shopify"} />
                                <span className="w-4 shrink-0 text-right tabular-nums text-[11.5px]" style={{ color: "var(--text-dim)" }}>{doneA.length + i + 1}</span>
                                <span className="min-w-0 flex-1 truncate" style={{ color: "var(--text)" }}>{c.title || c.product_id}</span>
                                <span className="shrink-0 text-[11.5px]" style={{ color: "var(--green)" }}>{["price", "draft_price"].includes(c.kind) && c.new_value && !c.new_value.includes(",") ? `now ${c.new_value} · ` : ""}{fmtT(c.applied_at)}</span>
                                <span className="shrink-0 text-[12px]" style={{ color: "var(--text-muted)" }}>{c.kind === "price" ? "Price" : c.kind === "draft_price" ? "Draft price" : c.kind === "exclude" ? "Excluded from ads" : c.kind === "draft" ? "Draft" : c.kind === "publish" ? "New draft" : isRecrawl(c) ? "Fix listing" : isTypeChange(c) ? "Product type" : c.kind}</span>
                              </li>
                            ))}
                          </BatchSection>
                        )}
                        {autoA.length > 0 && (
                          <BatchSection tone="var(--text)" title="To apply" sub="tick and click Approve and apply" n={autoA.length}>
                            {autoA.map((a, i) => renderRow(a, i))}
                          </BatchSection>
                        )}
                        {handA.length > 0 && (
                          <BatchSection tone="var(--text)" title="Fix by hand" sub="click a row for what to do" n={handA.length}>
                            {handA.map((a, i) => renderRow(a, i))}
                          </BatchSection>
                        )}
                        {places && places.free > 0 && (
                          <div className="text-[12.5px] mt-2" style={{ color: "var(--text-dim)" }}>
                            {places.free} place{places.free === 1 ? "" : "s"} free: {warnings.length ? "not every list could be read, see above." : "no more fixes found for this store."}{nextDay ? ` ${nextN} price fix${nextN === 1 ? "" : "es"} open${nextN === 1 ? "s" : ""} on ${nextDay}.` : ""}
                          </div>
                        )}
                        {next.length > 0 && (
                          <BatchSection tone="var(--text-muted)" title="Next batch" sub="best first; moves up by itself as soon as there is a place" n={next.length} closed>
                            {next.map((a, i) => renderRow(a, i, true))}
                          </BatchSection>
                        )}
                        {optional.length > 0 && (
                          <BatchSection tone="var(--text-muted)" title="Optional" sub="not selected by itself: tick only what you want" n={optional.length} closed>
                            {optional.map((a, i) => renderRow(a, i))}
                          </BatchSection>
                        )}
                        {waitingHere.length > 0 && (
                          <BatchSection tone="var(--text-muted)" title="Waiting" sub="by itself, 7 days after the last price change" n={waitingHere.length} closed={waitingHere.length > 8}>
                            {waitingHere.map((w, i) => (
                              <li key={`w-${w.product}`} className="todo-row flex items-center gap-2.5 min-h-[38px] text-[13px]" title={w.why}>
                                <span className="w-[18px] shrink-0" />
                                <span className="w-4 shrink-0 text-right tabular-nums text-[11.5px]" style={{ color: "var(--text-dim)" }}>{i + 1}</span>
                                <span className="min-w-0 flex-1 max-sm:py-1.5" style={{ color: "var(--text)" }}>
                                  <span className="block truncate">{w.product}</span>
                                  <span className="block sm:hidden text-[11.5px] tabular-nums" style={{ color: "var(--text-dim)" }}>{waitLabel(w)} {w.change}</span>
                                </span>
                                <span className="shrink-0 text-[12px] tabular-nums max-sm:hidden" style={{ color: "var(--text-muted)" }}>{waitLabel(w)} {w.change}</span>
                                <span className="shrink-0 text-[12px] tabular-nums" style={{ color: "var(--text-dim)" }} title={new Date(w.ready).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}>from {new Date(w.ready).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })}</span>
                              </li>
                            ))}
                          </BatchSection>
                        )}
                        {today.length === 0 && nDone === 0 && !places?.free && !next.length && <div className="text-[12.5px] mt-2" style={{ color: "var(--text-dim)" }}>Nothing planned for this store today.</div>}
                      </>
                    )
                  })()}
                </section>
              )
            })}</div>)}
          </div>
        </div>
      )}

      <DraftedSpendPanel />
      <BackcheckPanel />
      {!loading && <DraftPatternPanel pattern={pattern} now={open.filter((a) => a.rule === PATTERN_RULE).length} onChange={(p) => {
        // Other limits, or the first check: the lines change with it
        const again = !pattern?.check || !sameLimits(p.limits, pattern.limits)
        setPattern(p)
        if (again) loadAlerts(true)
      }} />}

      {loading ? (
        <Loading>{alertsLoading ? "Checking products against the drafting rules…" : "Reading each product's status from Shopify…"}</Loading>
      ) : visible.length === 0 ? (
        done.length ? (
          <EmptyState title="All alerts done">Nothing left to do.</EmptyState>
        ) : (
          <EmptyState title="No alerts">No product breaks a drafting rule right now.</EmptyState>
        )
      ) : (
        <div className="glass rounded-2xl overflow-hidden">
          <div className="flex items-baseline gap-2.5 pb-3" style={{ padding: "calc(var(--space-card) - 4px) var(--space-card) 12px" }}>
            <h3 className="text-[16px] font-medium tracking-[-0.01em]" style={{ color: "var(--text)" }} title="Google rejections, urgent drafts, ladder steps, drafts, prices; most euros first in each">All fixes, ranked</h3>
            <span className="text-[13px] tabular-nums" style={{ color: "var(--text-dim)" }}>{visible.length}</span>
          </div>
          {/* One line per fix (owner, 18 Dec 2026); why and how open with a click */}
          {shownFixes.map((a) => {
            const sev = SEV[a.severity]
            const link = shopifyLink(a)
            const rowId = `all|${a.id}`
            const isOpen = openRow.has(rowId)
            const when = !batchNeeded(a) ? "Optional" : plan.get(a.id) === "today" ? "Today's batch" : plan.get(a.id) === "tomorrow" ? "Next batch" : ""
            return (
              <div key={a.id} className="py-2.5" style={{ borderTop: "1px solid var(--border)", paddingInline: "var(--space-card)" }}>
                <div className="flex items-center gap-3 text-[13px]">
                  <span className="shrink-0 hidden md:block w-[120px]" title={PRIORITY_HELP}>{rankOf.get(a.id) && prio.get(a.id) && prio.get(a.id)!.eur > 0 ? <PriorityCell rank={rankOf.get(a.id)!} p={prio.get(a.id)!} /> : null}</span>
                  <span className="shrink-0 sm:w-[70px]"><Badge tone={sev.tone}>{sev.label}</Badge></span>
                  <button type="button" aria-expanded={isOpen} onClick={() => toggleRow(rowId)} className="min-w-0 flex-1 text-left" title="Why, and how to fix it">
                    <span className="line-clamp-2 md:line-clamp-1" style={{ color: "var(--text)" }}>{a.product || a.issue}</span>
                    <span className="block md:truncate text-[11.5px]" style={{ color: "var(--text-dim)" }}>{storeLabel(a.store)}{a.product ? ` · ${a.issue}` : ""}</span>
                  </button>
                  <span className="shrink-0 hidden sm:block text-[12px]" style={{ color: "var(--text-muted)" }}>{a.label || ACTION_LABEL[actionOf(a)]}</span>
                  <span className="shrink-0 hidden lg:block w-[92px] text-right text-[12px]" style={{ color: "var(--text-dim)" }}
                    title={when === "Optional" ? (applyOf(a) && a.optional ? "Never goes in by itself: tick it under Optional in the store's card above" : "Not really needed now: it never takes a place in a batch. Apply it from Prices if you want it.") : when === "Next batch" ? "Today's places are taken: it moves up by itself as soon as there is one" : undefined}>{when}</span>
                  <Button size="sm" variant="ghost" onClick={() => setDone(a, true)} title="Done. It stays done. It also closes by itself once Shopify shows the product as draft.">Mark done</Button>
                </div>
                {isOpen && (
                  <div className="grid md:grid-cols-2 gap-std mt-2.5 mb-1 text-[12px]" style={{ color: "var(--text-muted)" }}>
                    <div>
                      <SectionLabel>Why</SectionLabel>
                      <div>{a.rule}</div>
                      {a.why.map((w, i) => <div key={i}>• {w}</div>)}
                      {a.source && <div className="mt-1" style={{ color: "var(--text-dim)" }}>Where from: {a.source}</div>}
                    </div>
                    <div>
                      <SectionLabel>How to fix</SectionLabel>
                      <div style={{ color: "var(--text)" }}>{a.fix}</div>
                      {a.caveat && <div className="mt-1" style={{ color: "var(--text-dim)" }}>Note: {a.caveat}</div>}
                      <div className="flex flex-wrap gap-3 mt-1.5">
                        {a.action && <a href={a.action.href} className="hover:underline" style={{ color: "#64b5ff" }}>{a.action.label}</a>}
                        {checkLink(a) && <a href={checkLink(a)!} target="_blank" rel="noreferrer" className="hover:underline" style={{ color: "#64b5ff" }}>Check on Insights ↗</a>}
                        {link && <a href={link} target="_blank" rel="noreferrer" className="hover:underline" style={{ color: "#64b5ff" }}>Open in Shopify ↗</a>}
                      </div>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
          {visible.length > FIRST_FIXES && (
            <button type="button" aria-expanded={allFixes} onClick={() => setAllFixes(!allFixes)} className="w-full min-h-[46px] text-[13px] inline-flex items-center justify-center gap-1.5 hover:bg-white/[0.03]" style={{ borderTop: "1px solid var(--border)", color: "#64b5ff" }}>
              {allFixes ? `Show only the first ${FIRST_FIXES}` : `Show all ${visible.length}`}<Chevron open={allFixes} size={13} />
            </button>
          )}
        </div>
      )}
      {!loading && covered.size > 0 && (
        <div className="text-[11.5px] mt-2" style={{ color: "var(--text-dim)" }}>
          {covered.size} extra alert{covered.size === 1 ? " is" : "s are"} hidden because the same product already has a bigger fix (for example: a product being drafted doesn&apos;t need a price raise).
        </div>
      )}
      {!loading && watching.filter(matchesFilters).length > 0 && (
        <FoldPanel className="mt-4" title={`Keep an eye on (${watching.filter(matchesFilters).length})`} sub="No change needed now, so not in a batch">
          <div className="space-y-1.5">
            {watching.filter(matchesFilters).map((a) => (
              <div key={a.id} className="text-[12px]" style={{ color: "var(--text-muted)" }}>
                <span style={{ color: STORE_COLORS[a.store] || "#666" }}>●</span> {storeLabel(a.store)} · {a.product || ""} · <b>{a.issue}</b>: {a.fix}
              </div>
            ))}
          </div>
        </FoldPanel>
      )}
      {!loading && visibleDone.length > 0 && (
        <FoldPanel className="mt-4" id="done-list" open={showDone} onToggle={setShowDone} title={`Done (${visibleDone.length})`} sub="Marked done, or closed by themselves once Shopify shows the product as draft">
          <div>
            {visibleDone.map((a) => {
              const st = states.get(a.id)
              const drafted = st?.state === "done" && st.how === "drafted" ? st : null
              return (
                <div key={a.id} className="todo-row flex items-center gap-2.5 min-h-[38px] py-1 text-[12.5px]">
                  <Mark ok title="Done" />
                  <span className="min-w-0 flex-1" style={{ color: "var(--text-muted)" }}>
                    {a.issue} · {storeLabel(a.store)}{a.product ? ` · ${a.product}` : ""}
                  </span>
                  {drafted
                    ? <span className="shrink-0 text-[12px] max-sm:hidden" style={{ color: "var(--text-dim)" }}>{drafted.status === "archived" ? "Archived" : "Drafted"} in Shopify{drafted.since ? ` ${fmtWhen(drafted.since)}` : ""} (checked by itself)</span>
                    : <Button variant="ghost" size="sm" onClick={() => setDone(a, false)}>Undo</Button>}
                </div>
              )
            })}
          </div>
        </FoldPanel>
      )}
      <More className="mt-4">
        <div>An alert closes by itself once Shopify shows the product as draft or archived (checked every hour and when this page opens). A done alert stays done. Drafting alerts show if they fit in today&apos;s 15% feed-change room; changes made directly in Shopify count too.</div>
        <div>Product rules are for Google stores (spend per product from Google Shopping). Meta/TikTok stores get one alert per store. Not checked yet: single-variant rule, live-date rules 2–3 (need Shopify product data), sudden rise in refunds (refunds come in with the nightly update), competitor price changes.</div>
      </More>
    </PageShell>
  )
}

// A titled group in a store's batch (applied / to apply / by hand)
// Short reason on a failed row (full text on hover)
function shortFail(msg: string) {
  if (/429|calls per second/i.test(msg)) return "Shopify busy: tick and apply again"
  if (/room|15%|20%|feed/i.test(msg)) return "feed room full today"
  if (/not found/i.test(msg)) return "not found in Shopify"
  if (/timeout|aborted|No answer/i.test(msg)) return "no answer: check in Shopify, retry"
  return msg.length > 50 ? msg.slice(0, 50) + "…" : msg
}
// Green tick = changed in Shopify, red cross = not applied (hover = why)
function Mark({ ok, title }: { ok?: boolean; title: string }) {
  return (
    <span className="w-[18px] shrink-0 inline-flex justify-center" style={{ color: ok ? "var(--green)" : "var(--red)" }} title={title} role="img" aria-label={title}>
      <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d={ok ? "M5 12.5l4.5 4.5L19 7" : "M6 6l12 12M18 6L6 18"} /></svg>
    </span>
  )
}
// Opens and closes (the applied group starts closed, so the card shows what still needs doing)
function BatchSection({ tone, title, sub, n, children, closed = false }: { tone: string; title: string; sub?: string; n: number; children: React.ReactNode; closed?: boolean }) {
  const [open, setOpen] = useState(!closed)
  return (
    <div className="mt-2">
      <button type="button" aria-expanded={open} className="w-full min-h-[34px] flex items-center gap-2 text-left text-[13px] font-medium" style={{ color: tone }} onClick={() => setOpen((o) => !o)}>
        <span className="w-[18px] shrink-0 inline-flex justify-center" style={{ color: "var(--text-dim)" }}><Chevron open={open} /></span>
        <span className="whitespace-nowrap">{title}<span className="ml-1.5 font-normal tabular-nums" style={{ color: "var(--text-dim)" }}>{n}</span></span>
        {sub && <span className="min-w-0 truncate text-[12px] font-normal" style={{ color: "var(--text-dim)" }} title={sub}>{sub}</span>}
      </button>
      <Fold open={open}><ol>{children}</ol></Fold>
    </div>
  )
}
