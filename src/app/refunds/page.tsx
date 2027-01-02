"use client"
// Customer Service → Refunds: CS logs every refund here. Pick the store and order
// number, the order's products come from Shopify, tick what's refunded, pick the
// reason and percentage, paste the CommsLayer conversation link, save.
import { PickBox } from "@/components/motion"
import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import { safeHref } from "@/lib/safe-href"
import { useLiveReload } from "@/lib/live"
import { PageShell } from "@/components/PageShell"
import { FixBanner } from "@/components/FixBanner"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { SingleDatePicker } from "@/components/SingleDatePicker"
import { Panel, Badge, Button, Notice, Loading, EmptyState, SectionLabel, TH, TD, ROW_BORDER } from "@/components/ui"
import { SHOPIFY_STORES, STORE_COLORS, storeLabel } from "@/lib/constants"
import { STORE_CURRENCY, fetchEurRates, toEur, type Currency } from "@/lib/currency"
import { db } from "@/lib/db-client"
import { REFUND_REASONS, PICK_REASONS, FULL_REMEDY_REASONS, REFUND_TYPES, GOODWILL_LADDER, reasonLabel, reasonShort, money, refundEur, EUR_OPEN, EUR_OPEN_WHY, isGuessed, cleanNote, type CsRefund, type OrderLookup, type OrderItem } from "@/lib/cs-log"
import { REASON_REQUIRED_FROM } from "@/lib/refund-rows"
import { RefundDetail, DISPUTE_QUESTION } from "@/components/RefundDetail"
import { RefundSop } from "@/components/RefundSop"
import { RefundStoreTable } from "@/components/RefundStoreTable"
import { RiskyBadge } from "@/components/RiskyBadge"
import { useRefundRisk } from "@/lib/use-refund-risk"
import type { RefundLoss } from "@/lib/refund-loss"

type RType = CsRefund["refund_type"]
const isFull = (t: string) => t !== "partial"
const typeLabel = (t: string) => (t === "full_after_return" ? "Full after return" : t === "full" ? "Full" : "Partial")

// One status per refund, answering one question first: has the money gone back to the customer?
// Shopify is the truth for "refunded": a refund made there by hand counts, also while it still waited
// for the Owner. done = refunded in Shopify; todo = still has to be refunded; check = not known yet.
// "I refunded it" (refund_confirmed_by/at) is the proof when Shopify can't be checked; when Shopify
// says something else, the row turns orange so someone looks again.
const EXACT_HINT_TEXT = "Write what exactly went wrong (product, which part, how)."

type Stage = "done" | "pending" | "manual" | "mismatch" | "partial" | "todo" | "check" | "unknown" | "rejected"
const confirmedText = (r: CsRefund) => `confirmed by ${r.refund_confirmed_by}${r.refund_confirmed_at ? `, ${fmtDay(r.refund_confirmed_at.slice(0, 10))}` : ""}`
// Status = has the money gone back, VERIFIED in Shopify? "✓ I refunded it" is a claim, not proof: the
// row waits until the Shopify check sees the refund (done or processing), then it says Verified.
const VERIFY_DAYS = 3 // claimed but still not seen in Shopify after this → warning
function lifecycle(r: CsRefund): { stage: Stage; tone: "green" | "amber" | "red" | "grey"; label: string; sub?: string } {
  const shop = (word: string) => [r.shopify_refunded_at ? fmtDay(r.shopify_refunded_at.slice(0, 10)) : null, r.shopify_refunded != null ? money(Number(r.shopify_refunded), r.currency) : null].filter(Boolean).join(" · ") + ` ${word} in Shopify`
  if (r.shopify_status === "refunded")
    return { stage: "done", tone: "green", label: "✓ Refunded · verified", sub: shop("refunded") }
  // "Refund pending" in Shopify (e.g. Whop still processing): the refund exists in Shopify, not through yet
  if (r.shopify_status === "pending")
    return { stage: "pending", tone: "green", label: "⏳ Refund pending · verified", sub: shop("processing") }
  if (r.approval_status === "rejected") return { stage: "rejected", tone: "grey", label: "Rejected", sub: "no refund" }
  if (r.refund_confirmed_by) {
    if (r.shopify_status === "no_order")
      return { stage: "manual", tone: "amber", label: "Refunded (by hand) · can't verify", sub: `${confirmedText(r)} · this order isn't in Shopify, so the dashboard can't check it` }
    const days = r.refund_confirmed_at ? (Date.now() - Date.parse(r.refund_confirmed_at)) / 86400000 : 0
    const seen = r.shopify_status === "partial" && r.shopify_refunded != null ? `Shopify shows only ${money(Number(r.shopify_refunded), r.currency)}` : "not in Shopify yet"
    if (days > VERIFY_DAYS)
      return { stage: "mismatch", tone: "red", label: "⚠ Not verified", sub: `${confirmedText(r)}, but after ${Math.floor(days)} days ${seen}: check Shopify / Whop` }
    return { stage: "manual", tone: "amber", label: "⏳ Said refunded · verifying", sub: `${confirmedText(r)} · ${seen}; we keep checking Shopify` }
  }
  if (r.shopify_status === "partial") return { stage: "partial", tone: "amber", label: "◐ Partly refunded", sub: r.shopify_refunded != null ? `only ${money(Number(r.shopify_refunded), r.currency)} in Shopify` : undefined }
  if (r.shopify_status === "not_refunded") return { stage: "todo", tone: "red", label: "✗ Not refunded yet", sub: r.approval_status === "flagged" ? "threat: Owner, refund it in full now" : "Owner: refund it in Shopify" }
  if (r.shopify_status === "no_order") return { stage: "unknown", tone: "grey", label: "? Can't check", sub: r.shopify_order_id ? "order not in Shopify: check it by hand" : "order not found in Shopify (Shopify only shows the last 60 days of orders): check it by hand" }
  return { stage: "check", tone: r.approval_status === "flagged" ? "red" : "grey", label: "… Checking Shopify", sub: r.approval_status === "flagged" ? "threat case: Owner refunds it in full first" : "we check Shopify within the hour" }
}
// Open = the money still has to go out: not refunded, partly refunded, or said refunded but not verified
const OPEN_STAGES: Stage[] = ["todo", "partial", "mismatch"]
const isOpen = (r: CsRefund) => OPEN_STAGES.includes(lifecycle(r).stage)
const STAGES: { value: Stage; label: string }[] = [
  { value: "done", label: "Refunded (verified)" },
  { value: "pending", label: "Refund pending (verified)" },
  { value: "manual", label: "Said refunded, verifying" },
  { value: "mismatch", label: "Said refunded, not verified" },
  { value: "todo", label: "Not refunded yet" },
  { value: "partial", label: "Partly refunded" },
  { value: "check", label: "Checking Shopify" },
  { value: "unknown", label: "Can't check" },
  { value: "rejected", label: "Rejected" },
]
const agoText = (iso: string) => {
  const m = Math.round((Date.now() - Date.parse(iso)) / 60000)
  if (m < 1) return "just now"
  if (m < 60) return `${m} min ago`
  if (m < 48 * 60) return `${Math.round(m / 60)} h ago`
  return new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short" })
}

const STORES = Object.keys(SHOPIFY_STORES)
const inputCls = "w-full rounded-lg px-3 py-1.5 text-[12.5px] outline-none"
const inputStyle = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const today = () => new Date().toISOString().slice(0, 10)
const fmtDay = (d: string) => new Date(d + "T12:00:00").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })
const round2 = (n: number) => Math.round(n * 100) / 100

type Picked = OrderItem & { picked: boolean; refundQty: number }

// Kevin (Ascend): every refund needs the EXACT reason, so the Refund Report can tie reasons to products.
// "Other", the old "Goodwill" / "Sizing (old)" codes, no written problem, or a reason the Shopify import guessed (audit,
// 22 Dec 2026) = still needs an exact reason.
// Only refunds logged from REASON_REQUIRED_FROM on (the user, 9 Dec 2026: old ones don't need a reason).
const VAGUE_REASONS = ["other", "goodwill", "size_fit"]
const needsReason = (r: CsRefund) => r.created_at >= REASON_REQUIRED_FROM && (VAGUE_REASONS.includes(r.reason) || isGuessed(r) || cleanNote(r.reason_note).length < 30)

function Step({ n, title, sub, children }: { n: number; title: string; sub?: string; children: React.ReactNode }) {
  return (
    <div className="mb-5">
      <div className="flex items-baseline gap-2 mb-2">
        <span className="inline-flex items-center justify-center w-5 h-5 rounded-full text-[11px] font-semibold shrink-0" style={{ background: "rgba(100,181,255,0.18)", color: "#64b5ff" }}>{n}</span>
        <span className="text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>{title}</span>
        {sub && <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{sub}</span>}
      </div>
      {children}
    </div>
  )
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <div>
      <span className="block text-[11.5px] mb-1" style={{ color: "var(--text-dim)" }}>{label}</span>
      {children}
      {hint && <span className="block text-[10.5px] mt-1" style={{ color: "var(--text-dim)" }}>{hint}</span>}
    </div>
  )
}

export default function RefundsPage() {
  const [rows, setRows] = useState<CsRefund[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  // form
  const [store, setStore] = useState("")
  const [date, setDate] = useState(today())
  const [orderNo, setOrderNo] = useState("")
  const [order, setOrder] = useState<OrderLookup | null>(null)
  const [items, setItems] = useState<Picked[]>([])
  const [manualItem, setManualItem] = useState("")
  const [finding, setFinding] = useState(false)
  const [findError, setFindError] = useState<string | null>(null)
  const [type, setType] = useState<RType>("partial")
  const [threat, setThreat] = useState(false)
  const [checking, setChecking] = useState(false)
  const [reason, setReason] = useState("")
  const [note, setNote] = useState("")
  const [pct, setPct] = useState("100")
  const [amount, setAmount] = useState("")
  const [amountTouched, setAmountTouched] = useState(false)
  const [convo, setConvo] = useState("")
  const [loggedBy, setLoggedBy] = useState("")
  const [saving, setSaving] = useState(false)
  const [saveMsg, setSaveMsg] = useState<{ tone: "success" | "error"; text: string } | null>(null)

  // list filters
  const [fStore, setFStore] = useState<FilterValue>(EMPTY_FILTER)
  const [fReason, setFReason] = useState<FilterValue>(EMPTY_FILTER)
  const [openReason, setOpenReason] = useState<string | null>(null) // reason opened in the breakdown
  const [showReasons, setShowReasons] = useState(false) // "Show all reasons" on the reasons panel → all reasons (30 days)
  const [fType, setFType] = useState<FilterValue>(EMPTY_FILTER)
  // Revenue last 30 days in € (all stores), for the overall refund rate on the tile
  const [rev30Eur, setRev30Eur] = useState<number | null>(null)
  useEffect(() => {
    // Same days as the tile (refund_date from 30 days ago up to today)
    const from = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10)
    const to = new Date().toISOString().slice(0, 10)
    Promise.all([
      db.from("daily_revenue").select("date,store,revenue").gte("date", from).lte("date", to).limit(10000),
      fetchEurRates(from, to).catch(() => null),
    ]).then(([r, x]) => {
      const list = (r.data || []) as { date: string; store: string; revenue: number }[]
      setRev30Eur(list.reduce((a, y) => a + (x ? toEur(Number(y.revenue) || 0, (STORE_CURRENCY[y.store] || "EUR") as Currency, y.date, x) : Number(y.revenue) || 0), 0))
    }).catch(() => {})
  }, [])
  const [fStage, setFStage] = useState<FilterValue>(EMPTY_FILTER)
  const [onlyVague, setOnlyVague] = useState(false)
  const [onlyOpen, setOnlyOpen] = useState(false) // "Not refunded in Shopify yet": the Owner's open refunds
  // Opened from another page: /refunds?store=…&product=<id> | &title=… | &order=#1042 | ?open=1
  const [focus, setFocus] = useState<{ store?: string; product?: string; title?: string; order?: string } | null>(null)
  const [openId, setOpenId] = useState<number | null>(null)
  const [lastSync, setLastSync] = useState<string | null>(null)
  const [loss, setLoss] = useState<Record<number, RefundLoss>>({})
  const [lossError, setLossError] = useState<string | null>(null)
  const { find: findRisk } = useRefundRisk()

  const currency = order?.currency || (store ? STORE_CURRENCY[store] : "EUR") || "EUR"

  const load = useCallback((silent = false) => {
    if (!silent) setLoading(true)
    return fetch("/api/cs-log?kind=refund", { cache: "no-store" })
      .then(async (r) => {
        const j = await r.json()
        if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
        setRows(j.rows)
        setLoadError(null)
      })
      .catch((e: unknown) => {
        if (!silent) setLoadError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }, [])

  // Opened from another page (product "↩ n" link, order link, to-do): filter the list
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const f = { store: sp.get("store") || undefined, product: sp.get("product") || undefined, title: sp.get("title") || undefined, order: sp.get("order") || undefined }
    if (f.product || f.title || f.order) {
      setFocus(f)
      setTimeout(() => document.getElementById("refund-list")?.scrollIntoView({ block: "start" }), 600)
    }
    if (sp.get("open") === "1") setOnlyOpen(true)
  }, [])
  const inFocus = (r: CsRefund) => {
    if (!focus) return true
    if (focus.store && r.store !== focus.store) return false
    if (focus.order && r.order_number.replace(/\D/g, "") !== focus.order.replace(/\D/g, "")) return false
    if (focus.product && !(r.items || []).some((i) => String(i.product_id || "") === focus.product)) return false
    if (focus.title && !(r.items || []).some((i) => i.title.trim().toLowerCase() === focus.title!.trim().toLowerCase())) return false
    return true
  }

  // Opened from the Refund Report's "Log it": prefill store + order.
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search)
    const st = sp.get("store")
    const id = sp.get("order_id")
    if (st && SHOPIFY_STORES[st]) {
      setStore(st)
      if (id) findOrder({ store: st, id })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const runCheck = useCallback(async () => {
    setChecking(true)
    const res = await fetch("/api/refund-check", { method: "POST" }).catch(() => null)
    const j = res ? await res.json().catch(() => null) : null
    if (j?.last?.ran_at) setLastSync(j.last.ran_at)
    try {
      localStorage.setItem("refunds:checked", String(Date.now()))
    } catch {
      // optional
    }
    setChecking(false)
    load()
  }, [load])

  // Keep the list in sync with Shopify while the page stays open: check every 10 minutes
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") runCheck() }, 600000)
    return () => clearInterval(t)
  }, [runCheck])

  // Each refund's supplier order (ShipGoods, or USAdrop for the Google stores after their switch): COGS, shipping, net loss
  const loadLoss = useCallback((silent = false) => {
    return fetch("/api/refund-orders?days=120", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => {
        if (silent && j.error) return // keep the old numbers
        setLoss(j.byId || {})
        setLossError(j.error || null)
      })
      .catch((e: unknown) => {
        if (!silent) setLossError(e instanceof Error ? e.message : String(e))
      })
  }, [])

  // Live reload: re-read the log, the loss numbers and the last check time (no spinner, no Shopify check).
  useLiveReload(() =>
    Promise.all([
      load(true),
      loadLoss(true),
      fetch("/api/refund-check").then((r) => r.json()).then((j) => j?.last?.ran_at && setLastSync(j.last.ran_at)).catch(() => {}),
    ]),
  )

  useEffect(() => {
    load()
    loadLoss()
    // Compare logged refunds with Shopify on open only when the hourly job's check is over an hour old (owner, 17 Dec
    // 2026: opening the page ran an ~8 s check that the hourly job had just done); the 10-minute check below stays
    fetch("/api/refund-check").then((r) => r.json()).then((j) => {
      if (j?.last?.ran_at) setLastSync(j.last.ran_at)
      const age = j?.last?.ran_at ? Date.now() - Date.parse(j.last.ran_at) : Infinity
      if (age > 65 * 60_000 && Date.now() - Number(localStorage.getItem("refunds:checked") || 0) > 600000) runCheck()
    }).catch(() => runCheck())
    try {
      setLoggedBy(localStorage.getItem("cs:name") || "")
    } catch {
      // optional
    }
  }, [load, loadLoss, runCheck])

  // "I refunded it": saves who confirmed and when; "undo" takes it back
  const confirmRefund = async (r: CsRefund, on: boolean) => {
    let by = loggedBy.trim()
    if (on && !by) {
      by = (prompt("Your name (saved with the confirmation):") || "").trim()
      if (!by) return
      setLoggedBy(by)
    }
    if (on && !confirm(`Confirm that order ${r.order_number || ""} is refunded (${money(Number(r.amount), r.currency)})? It shows as \"verifying\" until Shopify shows the refund (done or processing), then \"verified\". Not seen in Shopify after 3 days = red.`)) return
    if (!on && !confirm("Take back the \"I refunded it\" confirmation?")) return
    const res = await fetch(`/api/cs-log?kind=refund&id=${r.id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: on ? "confirm_refund" : "unconfirm_refund", by: by || "Owner" }) })
    const j = await res.json()
    if (!res.ok) return setSaveMsg({ tone: "error", text: j.error || "Couldn't save the confirmation." })
    setRows((x) => x.map((y) => (y.id === r.id ? j.row : y)))
    if (on) runCheck() // verify it in Shopify straight away
  }

  const findOrder = async (opts?: { store: string; id: string }) => {
    setFindError(null)
    setOrder(null)
    setItems([])
    const st = opts?.store || store
    if (!st) return setFindError("Pick the store first.")
    if (!opts && !orderNo.trim()) return setFindError("Enter the order number.")
    setFinding(true)
    try {
      const q = opts ? `id=${encodeURIComponent(opts.id)}` : `order=${encodeURIComponent(orderNo.trim())}`
      const r = await fetch(`/api/shopify-order?store=${encodeURIComponent(st)}&${q}`)
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`)
      const o = j as OrderLookup
      setOrder(o)
      setOrderNo(o.order_number)
      setItems(o.items.map((i) => ({ ...i, picked: o.items.length === 1, refundQty: i.qty })))
    } catch (e: unknown) {
      setFindError(e instanceof Error ? e.message : String(e))
    } finally {
      setFinding(false)
    }
  }

  // Purchase price of what's refunded = ticked items × qty × price paid.
  const purchase = useMemo(() => round2(items.filter((i) => i.picked).reduce((a, i) => a + i.price * i.refundQty, 0)), [items])
  const base = isFull(type) && order ? order.total : purchase
  const suggested = round2((base * (parseFloat(pct) || 0)) / 100)
  const share = (n: number) => String(Math.round((n / base) * 1000) / 10) // the amount as a % of the ticked products / order total
  useEffect(() => {
    if (!amountTouched) setAmount(base > 0 ? String(suggested) : "")
  }, [suggested, base, amountTouched])
  useEffect(() => {
    if (isFull(type)) setPct("100")
  }, [type])
  useEffect(() => {
    if (threat && type === "partial") setType("full") // threat = refund in full at once
  }, [threat, type])

  const reset = () => {
    setOrderNo("")
    setOrder(null)
    setItems([])
    setManualItem("")
    setReason("")
    setNote("")
    setPct("100")
    setType("partial")
    setThreat(false)
    setAmount("")
    setAmountTouched(false)
    setConvo("")
    setDate(today())
    setFindError(null)
  }

  const save = async () => {
    setSaveMsg(null)
    const picked = items.filter((i) => i.picked).map((i) => ({ title: i.title, variant: i.variant, qty: i.refundQty, price: i.price, product_id: i.product_id, line_item_id: i.line_item_id || null }))
    const extra = manualItem.trim() ? [{ title: manualItem.trim(), variant: null, qty: 1, price: 0, product_id: null }] : []
    setSaving(true)
    try {
      try {
        localStorage.setItem("cs:name", loggedBy)
      } catch {
        // optional
      }
      const payload = {
          store,
          refund_date: date,
          order_number: order?.order_number || orderNo,
          shopify_order_id: order?.shopify_order_id,
          customer_email: order?.customer_email,
          conversation_url: convo,
          refund_type: type,
          reason,
          reason_note: note,
          // The saved % always matches the amount (owner, 17 Dec 2026: #1047 was saved as 30% with €54.95 typed, and a
          // later edit turned that into €14.01): a typed amount saves its own share of the ticked products / order total
          percentage: base > 0 && (parseFloat(amount) || 0) > 0 ? share(parseFloat(amount) || 0) : isFull(type) ? "100" : "",
          amount,
          currency,
          order_total: order?.total ?? null,
          items: [...picked, ...extra],
          logged_by: loggedBy,
          threat,
      }
      // The server checks every refund against Shopify and the log; some checks need a yes from CS
      const flags: Record<string, boolean> = {}
      let r: Response
      let j: { row?: CsRefund; error?: string; code?: string }
      for (;;) {
        r = await fetch("/api/cs-log?kind=refund", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, ...flags }) })
        j = await r.json()
        if (j.code === "duplicate" && !flags.extra_refund) {
          if (!confirm(`${j.error}\n\nIs this a SECOND, extra refund on top of that? OK = log it as an extra refund. Cancel = don't log (open the existing row to change it instead).`)) throw new Error("Not logged: this order already has a refund. Open that row to change it.")
          flags.extra_refund = true
          continue
        }
        if (j.code === "order_not_found" && !flags.no_shopify_order) {
          if (!confirm(`${j.error}\n\nLog it anyway WITHOUT the Shopify check? Only for an order that really isn't in Shopify (e.g. older than 60 days). Then the Owner confirms it by hand with "✓ I refunded it".`)) throw new Error("Not logged: check the store and the order number, then click Find.")
          flags.no_shopify_order = true
          continue
        }
        if (j.code === "dispute_unknown" && !flags.dispute_checked) {
          if (!confirm(DISPUTE_QUESTION)) throw new Error("Not logged: look at Disputes first, or try again in a minute.")
          flags.dispute_checked = true
          continue
        }
        break
      }
      if (!r.ok || !j.row) throw new Error(j.error || `HTTP ${r.status}`)
      const saved = j.row
      setRows((x) => [saved, ...x])
      const what = `${money(Number(saved.amount), saved.currency)} for ${saved.order_number}`
      setSaveMsg({
        tone: "success",
        text:
          saved.approval_status === "flagged"
            ? `Saved ${what} as a threat. The Owner refunds it in full first. Don't refund it yourself.`
            : `Saved ${what}. The Owner refunds it in Shopify; the dashboard checks that it went out. Don't refund it yourself.`,
      })
      reset()
    } catch (e: unknown) {
      setSaveMsg({ tone: "error", text: `Couldn't save the refund: ${e instanceof Error ? e.message : String(e)}` })
    } finally {
      setSaving(false)
    }
  }

  // The error text (shown next to Delete), or null
  const remove = async (id: number): Promise<string | null> => {
    if (!window.confirm("Delete this refund? This can't be undone.")) return null
    const r = await fetch(`/api/cs-log?kind=refund&id=${id}`, { method: "DELETE" }).catch(() => null)
    if (!r?.ok) return (await r?.json().catch(() => null))?.error || (r ? `HTTP ${r.status}` : "Not deleted: no connection.")
    setRows((x) => x.filter((y) => y.id !== id))
    return null
  }

  const filtered = rows.filter((r) => passes(fStore, r.store) && passes(fReason, r.reason) && passes(fType, r.refund_type) && passes(fStage, lifecycle(r).stage) && (!onlyVague || needsReason(r)) && (!onlyOpen || isOpen(r)) && inFocus(r))
  const vague = rows.filter(needsReason)
  const notDone = rows.filter(isOpen)
  // A store's "to do" or a reason's "Show these" → filter the list to those rows and scroll to it
  const showList = () => setTimeout(() => document.getElementById("refund-list")?.scrollIntoView({ behavior: "smooth", block: "start" }), 50)
  const since = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10) // today + 29 days before = 30 days (same as the Per store table)
  const last30 = rows.filter((r) => r.refund_date >= since)
  const byCur = last30.reduce<Record<string, number>>((a, r) => ({ ...a, [r.currency]: (a[r.currency] || 0) + Number(r.amount) }), {})
  const last30Eur = last30.reduce((a, r) => a + (refundEur(r) || 0), 0)
  const last30Open = last30.filter((r) => refundEur(r) == null).length // left out of the euro total, so there is no refund rate
  // Click a store's "still to refund" → only that store's open refunds
  const showStoreOpen = (s: string) => {
    setOnlyOpen(true); setOnlyVague(false); setFStage(EMPTY_FILTER); setFStore({ mode: "include", values: [s] }); showList()
  }
  // Every reason in the last 30 days: refunds, € and share (most first)
  const reasons30 = Object.entries(last30.reduce<Record<string, { n: number; eur: number; open: number }>>((a, r) => {
    const x = a[r.reason] || { n: 0, eur: 0, open: 0 }, e = refundEur(r)
    return { ...a, [r.reason]: { n: x.n + 1, eur: x.eur + (e || 0), open: x.open + (e == null ? 1 : 0) } }
  }, {})).sort((a, b) => b[1].n - a[1].n || b[1].eur - a[1].eur)
  // Click a reason → the refund list below shows only that reason
  const showReason = (reason: string) => {
    setFReason({ mode: "include", values: [reason] }); setOnlyOpen(false); setOnlyVague(false); setFStage(EMPTY_FILTER); showList()
  }
  const topReason = Object.entries(last30.reduce<Record<string, number>>((a, r) => ({ ...a, [r.reason]: (a[r.reason] || 0) + 1 }), {})).sort((a, b) => b[1] - a[1])[0]
  // Goodwill ladder = how a partial refund is paid, for problems that don't get the full remedy
  const fullRemedy = FULL_REMEDY_REASONS.includes(reason)
  const goodwill = type === "partial" && !!reason && !fullRemedy

  return (
    <PageShell
      title="Refunds"
      breadcrumb="Customer Service → Refunds"
      description="CS logs every refund here with the exact reason. The Owner does the refund in Shopify. The dashboard checks Shopify that every logged refund really went out, and the Refund Report ties the reasons to products."
      // one place (owner, 17 Dec 2026): the tiles are numbers only. "Still to refund" in the filter row filters the
      // open refunds; "Show all reasons" on the reasons panel opens every reason.
      stats={[
        { label: "Not refunded in Shopify yet", value: loading ? "—" : String(notDone.length), sub: notDone.length ? undefined : "Nothing to refund right now", color: notDone.length ? "var(--red)" : undefined },
        { label: "Refunded (last 30 days)", value: loading ? "—" : last30Eur > 0 ? money(last30Eur, "EUR") : Object.entries(byCur).map(([c, v]) => money(v, c)).join(" · ") || "—", sub: last30Open ? `${last30.length} refunds, ${last30Open} ${EUR_OPEN}` : `${last30.length} refunds · refund rate ${rev30Eur && rev30Eur > 0 ? `${((last30Eur / rev30Eur) * 100).toFixed(1)}% of revenue (goal under 5%)` : "—"}`, color: !last30Open && rev30Eur && rev30Eur > 0 ? (last30Eur / rev30Eur) * 100 > 5 ? "var(--red)" : undefined : undefined },
        { label: "Most common reason (30 days)", value: loading ? "—" : topReason ? reasonShort(topReason[0]) : "—", sub: topReason ? `${topReason[1]} refunds` : undefined },
      ]}
      actions={
        <span className="inline-flex items-center gap-2">
          <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }} title={lastSync ? new Date(lastSync).toLocaleString("en-GB") : undefined}>
            {lastSync ? `Last checked with Shopify ${agoText(lastSync)}` : "Not checked with Shopify yet"}
          </span>
          <Button onClick={runCheck} disabled={checking}>{checking ? "Checking Shopify…" : "Check Shopify now"}</Button>
        </span>
      }
    >
      {/* one place: Refund Report, Disputes and CS Reports are in the sidebar, no extra link row here (owner, 17 Dec 2026) */}
      <FixBanner />
      {!loading && (
        <>
        {/* The reasons table opens with its own button (it was the "Most common reason" tile before; owner, 17 Dec 2026) */}
        <div id="reasons-30">
            <Panel title="Why customers got refunded (last 30 days)" sub={showReasons ? "Most first. Click a reason to see each refund." : undefined} pad={false} className="mb-4"
              right={<Button size="sm" onClick={() => setShowReasons(!showReasons)}>{showReasons ? "Hide" : "Show all reasons"}</Button>}>
              {!showReasons ? null : reasons30.length === 0 ? (
                <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No refunds logged in the last 30 days.</div>
              ) : (
                <table className="w-full">
                  <thead>
                    <tr style={{ color: "var(--text-dim)" }}>
                      <th className={`${TH} text-left`}>Reason</th>
                      <th className={`${TH} text-right`}>Refunds</th>
                      <th className={`${TH} text-left`} style={{ width: "30%" }}>Share</th>
                      <th className={`${TH} text-right`}>Value (€)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {reasons30.map(([r, x]) => {
                      const share = last30.length ? (x.n / last30.length) * 100 : 0
                      const isOpen = openReason === r
                      const list = last30.filter((y) => y.reason === r).sort((a, b) => b.refund_date.localeCompare(a.refund_date))
                      // Most refunded products for this reason
                      const prod = Object.entries(list.reduce<Record<string, number>>((a, y) => {
                        for (const it of y.items || []) a[it.title] = (a[it.title] || 0) + 1
                        return a
                      }, {})).sort((a, b) => b[1] - a[1]).slice(0, 3)
                      return (
                        <Fragment key={r}>
                        <tr className="row-hover cursor-pointer" style={ROW_BORDER} onClick={() => setOpenReason(isOpen ? null : r)} title={isOpen ? "Click to close" : "Click to see every refund with this reason"}>
                          <td className={TD} style={{ color: "var(--text)" }}>
                            <span className="inline-block w-4" style={{ color: "var(--text-dim)" }}>{isOpen ? "▾" : "▸"}</span>
                            <span className="font-medium">{reasonLabel(r)}</span>
                            {prod.length > 0 && !isOpen && <div className="text-[11px] ml-4 mt-0.5" style={{ color: "var(--text-dim)" }}>Most: {prod.map(([t, n]) => `${t}${n > 1 ? ` (${n}×)` : ""}`).join(" · ")}</div>}
                          </td>
                          <td className={`${TD} text-right tabular-nums`}>{x.n}</td>
                          <td className={TD}>
                            <div className="flex items-center gap-2">
                              <div className="h-[6px] flex-1 rounded-full" style={{ background: "rgba(255,255,255,0.06)" }}>
                                <div className="h-full rounded-full" style={{ width: `${share}%`, background: "#0a84ff" }} />
                              </div>
                              <span className="text-[11.5px] tabular-nums w-10 text-right" style={{ color: "var(--text-muted)" }}>{share.toFixed(0)}%</span>
                            </div>
                          </td>
                          <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{x.eur > 0 ? money(x.eur, "EUR") : x.open ? null : "—"}{x.open > 0 && <span className="block text-[10.5px]" style={{ color: "var(--text-dim)" }} title={EUR_OPEN_WHY}>{x.open} {EUR_OPEN}</span>}</td>
                        </tr>
                        {isOpen && (
                          <tr style={ROW_BORDER}>
                            <td colSpan={4} className="px-3 md:px-4 pb-3 pt-1" style={{ background: "rgba(255,255,255,0.02)" }}>
                              <div className="flex flex-col gap-2">
                                {list.map((y) => {
                                  const note = cleanNote(y.reason_note)
                                  return (
                                    <div key={y.id} className="rounded-lg px-3 py-2.5" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }}>
                                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px]">
                                        <span className="inline-flex items-center gap-1.5 font-medium" style={{ color: "var(--text)" }}>
                                          <span className="w-2 h-2 rounded-full" style={{ background: STORE_COLORS[y.store] || "#666" }} />{storeLabel(y.store)}
                                        </span>
                                        <span className="tabular-nums" style={{ color: "var(--text-muted)" }}>#{String(y.order_number || "").replace(/^#/, "")}</span>
                                        <span style={{ color: "var(--text-dim)" }}>{fmtDay(y.refund_date)}</span>
                                        <Badge tone={y.refund_type === "partial" ? "amber" : "blue"}>{REFUND_TYPES.find((t) => t.value === y.refund_type)?.label || y.refund_type}</Badge>
                                        <span className="ml-auto tabular-nums font-semibold" style={{ color: "var(--text)" }}>{money(Number(y.amount) || 0, y.currency)}</span>
                                      </div>
                                      {(y.items || []).length > 0 && (
                                        <div className="text-[12px] mt-1" style={{ color: "var(--text-muted)" }}>
                                          {(y.items || []).map((it) => `${it.qty > 1 ? `${it.qty}× ` : ""}${it.title}${it.variant ? ` (${it.variant})` : ""}`).join(" · ")}
                                        </div>
                                      )}
                                      <div className="text-[12.5px] mt-1.5 leading-snug" style={{ color: note ? "var(--text)" : "var(--text-dim)" }}>
                                        {note ? <>&ldquo;{note}&rdquo;</> : "No note written. Open the refund to add what happened."}
                                      </div>
                                      <div className="flex gap-3 mt-1.5 text-[11.5px]">
                                        {y.logged_by && <span style={{ color: "var(--text-dim)" }}>by {y.logged_by}</span>}
                                        {y.conversation_url && <a href={safeHref(y.conversation_url)} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--accent)" }} onClick={(e) => e.stopPropagation()}>Conversation</a>}
                                      </div>
                                    </div>
                                  )
                                })}
                                <button type="button" onClick={() => showReason(r)} className="self-start text-[11.5px] underline" style={{ color: "#64b5ff" }}>Show these {list.length} in the refund list below to edit them →</button>
                              </div>
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      )
                    })}
                  </tbody>
                </table>
              )}
            </Panel>
        </div>
        <RefundStoreTable rows={rows} stores={STORES} openByStore={Object.fromEntries(STORES.map((s) => [s, notDone.filter((r) => r.store === s).length]))} onShowStoreOpen={showStoreOpen} />
        </>
      )}
      <RefundSop />
      {loadError && <Notice tone="error">Couldn&apos;t load the refund log: {loadError}</Notice>}

      {(() => {
        // Partly refunded counts too, like the "Still to refund" filter and the to-do (audit, 22 Dec 2026)
        const missing = rows.filter((r) => (r.shopify_status === "not_refunded" || (r.shopify_status === "partial" && r.approval_status !== "rejected")) && !r.refund_confirmed_by)
        return missing.length > 0 ? (
          <Notice tone="error">
            {missing.length} logged refund{missing.length !== 1 ? "s are" : " is"} not (fully) refunded in Shopify yet: {missing.slice(0, 4).map((r) => `${r.order_number} (${storeLabel(r.store)})${r.approval_status === "flagged" ? " THREAT" : ""}`).join(", ")}
            {missing.length > 4 ? "…" : ""}. Owner: refund {missing.length !== 1 ? "them" : "it"} (or the rest) in Shopify, or fix the log.
          </Notice>
        ) : null
      })()}

      <Panel title="Log a refund" sub="Don't refund it yourself: the Owner does that in Shopify." className="mb-4">
        <Step n={1} title="Find the order" sub="Always click Find.">
          <div className="grid md:grid-cols-3 gap-std">
            <Field label="Store">
              <PillSelect fullWidth value={store} onChange={(v) => { setStore(v); setOrder(null); setItems([]) }} options={STORES} placeholder="Pick store" />
            </Field>
            <Field label="Order number">
              <div className="flex gap-2">
                <input value={orderNo} onChange={(e) => { setOrderNo(e.target.value); setOrder(null); setItems([]); setAmountTouched(false) }} onKeyDown={(e) => e.key === "Enter" && findOrder()} className={inputCls} style={inputStyle} placeholder="#1042" />
                <Button onClick={() => findOrder()} disabled={finding} title="Links the products, so the dashboard can check the refund in Shopify">{finding ? "Finding…" : "Find"}</Button>
              </div>
            </Field>
            <Field label="Refund noted on">
              <SingleDatePicker value={date} onChange={setDate} allowEmpty={false} fullWidth align="left" />
            </Field>
          </div>
          {findError && <div className="mt-2"><Notice tone="warning">{findError}</Notice></div>}
          {order && (
            <div className="rounded-lg p-3 mt-3" style={{ background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }}>
              <div className="flex flex-wrap items-center gap-2 mb-2 text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                <span className="font-semibold" style={{ color: "var(--text)" }}>{order.order_number}</span>
                <span>{fmtDay(order.created_at.slice(0, 10))}</span>
                <span>· paid {money(order.total, order.currency)}</span>
                {order.refunded > 0 && <Badge tone="amber">already refunded {money(order.refunded, order.currency)}</Badge>}
                {(order.pending_refund || 0) > 0 && <Badge tone="amber">refund pending {money(order.pending_refund || 0, order.currency)}</Badge>}
                <Badge tone={order.fulfillment_status === "fulfilled" ? "amber" : "grey"}>{order.fulfillment_status === "fulfilled" ? "shipped" : order.fulfillment_status === "partial" ? "partly shipped" : "not shipped yet"}</Badge>
                <Badge tone="grey">{order.financial_status.replace(/_/g, " ")}</Badge>
                {order.customer_email && <span>· {order.customer_email}</span>}
                <a href={order.admin_url} target="_blank" rel="noreferrer" className="ml-auto underline text-[11.5px]">Open in Shopify</a>
              </div>
              <SectionLabel>Tick the product(s) this refund is for</SectionLabel>
              {items.map((it, i) => (
                <div key={i} className="row-hover flex items-center gap-3 py-1.5 text-[12.5px]" style={ROW_BORDER}>
                  <PickBox on={it.picked} onChange={(v) => setItems((x) => x.map((y, j) => (j === i ? { ...y, picked: v } : y)))} label={`Refund ${it.title}`} />
                  <span className="flex-1 min-w-0 break-words" style={{ color: "var(--text)" }}>
                    {it.title}
                    {it.variant && <span style={{ color: "var(--text-dim)" }}> · {it.variant}</span>}
                  </span>
                  <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>qty</span>
                  <input
                    type="number"
                    min={1}
                    max={it.qty}
                    value={it.refundQty}
                    onChange={(e) => setItems((x) => x.map((y, j) => (j === i ? { ...y, refundQty: Math.max(1, Math.min(it.qty, parseInt(e.target.value) || 1)) } : y)))}
                    className="w-12 rounded px-1.5 py-0.5 text-[12.5px] text-right"
                    style={inputStyle}
                  />
                  <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>of {it.qty}</span>
                  <span className="w-20 text-right tabular-nums" style={{ color: "var(--text-muted)" }}>{money(it.price, order.currency)}</span>
                </div>
              ))}
            </div>
          )}
          {!order && (
            <div className="mt-3">
              <Field label="Product (only if the order can't be found)">
                <input value={manualItem} onChange={(e) => setManualItem(e.target.value)} className={inputCls} style={inputStyle} placeholder="Product name, variant, qty" />
              </Field>
            </div>
          )}
          {order && !order.open_disputes && (
            <div className="mt-2"><Notice tone="warning">Could not check for a bank dispute. Click Find again, or look at Disputes first.</Notice></div>
          )}
          {order?.whop_store && <div className="text-[11.5px] mt-2" style={{ color: "#ff9f0a" }}>Whop disputes are not checked here: look at Disputes first.</div>}
          {!!order?.open_disputes?.length && (
            <div className="mt-2">
              <Notice tone="error">
                This order has an open bank dispute ({order.open_disputes.map((d) => d.status.toLowerCase().replace(/_/g, " ")).join(", ")}). Never refund it, or the customer gets paid twice. Handle it on the Disputes / Chargebacks page.
              </Notice>
            </div>
          )}
        </Step>

        <Step n={2} title="What exactly went wrong" sub="Pick the reason, then explain it. Goodwill is not a reason.">
          <div className="grid md:grid-cols-3 gap-std mb-3">
            <Field label="Reason (pick from the list)" hint={reason === "other" ? "Only if nothing in the list fits. Then explain fully in the box below." : undefined}>
              <PillSelect fullWidth value={reason} onChange={setReason} options={PICK_REASONS.map((r) => ({ value: r.value, label: r.label }))} placeholder="Pick the exact reason" />
            </Field>
          </div>
          <Field label="Explain the issue in your own words (required)">
            <textarea
              value={note}
              onChange={(e) => setNote(e.target.value)}
              className={inputCls}
              style={{ ...inputStyle, minHeight: 110, lineHeight: 1.5 }}
              rows={5}
              placeholder={"Which product (size / colour): Men's Velvet Blazer, M, green\nWhat is wrong: seam on the left sleeve ripped after the first wash\nProof: 2 photos in the CommsLayer ticket\nWhat we agreed: 20% refund, customer keeps it"}
            />
          </Field>
          <div className="flex flex-wrap items-center justify-between gap-2 mt-1 text-[11px]" style={{ color: "var(--text-dim)" }}>
            <span>Write: which product (size / colour) · what exactly is wrong · proof (photo / video / tracking) · what you agreed with the customer.</span>
            <span style={{ color: note.trim().length >= 30 ? "var(--green)" : "var(--amber, #f59e0b)" }}>{note.trim().length < 30 ? `${note.trim().length} / 30 characters minimum` : "✓ enough detail"}</span>
          </div>
          {fullRemedy && (
            <div className="text-[11.5px] mt-2" style={{ color: "var(--orange)" }}>
              This problem gets the full remedy (refund or replacement), never the goodwill ladder.
            </div>
          )}
        </Step>

        <Step n={3} title="How much">
          <div className="grid md:grid-cols-3 gap-std">
            <Field label="Refund type">
              <PillSelect fullWidth value={type} onChange={(v) => setType(v as RType)} options={REFUND_TYPES.map((t) => ({ value: t.value, label: t.label }))} />
            </Field>
            <Field label="Percentage" hint={goodwill ? "Goodwill ladder: Stage 1 = 10% refund OR 60% store credit. Stage 2 = 20% OR 80%. Stage 3 = 30% OR 100%. Go up a stage only after the customer says no." : undefined}>
              <div className="flex gap-1.5">
                <input value={pct} onChange={(e) => { setPct(e.target.value); setAmountTouched(false) }} className={inputCls} style={inputStyle} inputMode="decimal" />
                {(goodwill ? GOODWILL_LADDER.map((g) => g.refundPct) : [25, 50, 100]).map((p) => (
                  <Button key={p} size="sm" variant={pct === String(p) ? "primary" : "secondary"} onClick={() => { setPct(String(p)); setAmountTouched(false) }}>
                    {p}%
                  </Button>
                ))}
              </div>
            </Field>
            <Field label={`Refund amount (${currency})`} hint={[
              base > 0 && (parseFloat(amount) || 0) > 0
                ? `${share(parseFloat(amount) || 0)}% of ${money(base, currency)} ${isFull(type) ? "order total" : "paid for the ticked products"}${(parseFloat(amount) || 0) > base + 0.009 ? ": MORE than the customer paid for them" : ""}`
                : base > 0 ? `The ticked products cost ${money(base, currency)}.` : "Find the order to work this out, or type the amount.",
              // Customer paid in another currency: Shopify's refund screen shows THEIR currency, the log uses the shop's
              order && order.customer_currency && order.customer_currency !== order.currency && order.customer_total && order.total
                ? `Customer paid in ${order.customer_currency}. Enter ${currency} here; ${money(Number(amount) || 0, currency)} = ${money(Math.round((Number(amount) || 0) * (order.customer_total / order.total) * 100) / 100, order.customer_currency)} on Shopify's refund screen.`
                : "",
            ].filter(Boolean).join(" ")}>
              <input value={amount} onChange={(e) => { setAmount(e.target.value); setAmountTouched(true); if (base > 0 && (parseFloat(e.target.value) || 0) > 0) setPct(share(parseFloat(e.target.value) || 0)) }} className={inputCls} style={inputStyle} inputMode="decimal" />
            </Field>
          </div>
          <label className="flex items-start gap-2 mt-3 text-[12.5px]" style={{ color: "var(--text)" }}>
            <PickBox className="mt-0.5" on={threat} onChange={setThreat} label="Customer threatens a chargeback, bank dispute or lawyer" />
            <span>
              Customer threatens a chargeback, bank dispute or lawyer
              <span className="block text-[11.5px]" style={{ color: "var(--text-dim)" }}>The Owner then refunds it in full first. Only tick this for a real threat.</span>
            </span>
          </label>
        </Step>

        <Step n={4} title="Proof and save (the Owner does the refund)">
          <div className="grid md:grid-cols-3 gap-std">
            <div className="md:col-span-2">
              <Field label="CommsLayer conversation">
                <input value={convo} onChange={(e) => setConvo(e.target.value)} className={inputCls} style={inputStyle} placeholder="Paste the conversation link" />
              </Field>
            </div>
            <Field label="Logged by">
              <input value={loggedBy} onChange={(e) => setLoggedBy(e.target.value)} className={inputCls} style={inputStyle} placeholder="Your name" />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <Button variant="primary" onClick={save} disabled={saving || !!order?.open_disputes?.length}>{saving ? "Saving…" : "Log refund"}</Button>
            <Button variant="ghost" onClick={reset}>Clear</Button>
            {saveMsg && <span className="text-[12.5px]" style={{ color: saveMsg.tone === "success" ? "var(--green)" : "var(--red)" }}>{saveMsg.text}</span>}
          </div>
        </Step>
      </Panel>

      <div id="refund-list" style={{ scrollMarginTop: 16 }} />
      <FilterBar
        right={(() => {
          const n = (st: Stage) => filtered.filter((r) => lifecycle(r).stage === st).length
          const parts: [string, number, string][] = [
            ["verified refunded", n("done"), "var(--green)"],
            ["verified pending", n("pending"), "var(--green)"],
            ["said refunded, verifying", n("manual"), "#ff9f0a"],
            ["not verified", n("mismatch"), "var(--red)"],
            ["not refunded yet", n("todo") + n("partial"), "var(--red)"],
            ["checking", n("check"), "var(--text-muted)"],
            ["can't check", n("unknown"), "var(--text-muted)"],
          ]
          return (
            <span className="text-[11.5px] flex flex-wrap gap-x-2" style={{ color: "var(--text-dim)" }}>
              <span>{filtered.length} refunds</span>
              {parts.filter(([, c]) => c > 0).map(([l, c, col]) => <span key={l}>· <b style={{ color: col }}>{c}</b> {l}</span>)}
            </span>
          )
        })()}
      >
        <FilterSelect label="Store" options={STORES} value={fStore} onChange={setFStore} />
        <FilterSelect label="Reason" options={REFUND_REASONS.map((r) => ({ value: r.value, label: r.label }))} value={fReason} onChange={setFReason} />
        <FilterSelect label="Type" options={REFUND_TYPES.map((t) => ({ value: t.value, label: t.label }))} value={fType} onChange={setFType} />
        <FilterSelect label="Refunded?" options={STAGES} value={fStage} onChange={setFStage} />
        {focus && (
          <button type="button" onClick={() => { setFocus(null); window.history.replaceState(null, "", "/refunds") }} className="text-[11.5px] px-2.5 py-[3px] rounded-full"
            style={{ background: "rgba(10,132,255,0.18)", color: "#64b5ff" }} title="Show all refunds again">
            {focus.order ? `Order ${focus.order}` : `Product: ${focus.title || (rows.flatMap((r) => r.items || []).find((i) => String(i.product_id) === focus.product)?.title ?? focus.product)}`}{focus.store ? ` · ${focus.store}` : ""} ✕
          </button>
        )}
        <button type="button" onClick={() => setOnlyOpen(!onlyOpen)} className="text-[11.5px] px-2.5 py-[3px] rounded-full"
          style={{ background: onlyOpen ? "rgba(255,69,58,0.18)" : "rgba(118,118,128,0.18)", color: onlyOpen ? "var(--red)" : "var(--text-muted)" }}>
          Still to refund ({notDone.length})
        </button>
        <button type="button" onClick={() => setOnlyVague(!onlyVague)} className="text-[11.5px] px-2.5 py-[3px] rounded-full"
          style={{ background: onlyVague ? "rgba(245,158,11,0.18)" : "rgba(118,118,128,0.18)", color: onlyVague ? "var(--amber, #f59e0b)" : "var(--text-muted)" }}>
          Needs exact reason ({vague.length})
        </button>
      </FilterBar>

      {loading && rows.length === 0 ? (
        <Loading>Loading refunds…</Loading>
      ) : filtered.length === 0 ? (
        <EmptyState title={rows.length ? "No refunds match these filters" : "No refunds logged yet"}>
          {rows.length ? "Remove a filter to see more." : "Use the form above to log the first refund."}
        </EmptyState>
      ) : (
        <Panel pad={false}>
          <table className="w-full">
            <thead>
              <tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Date</th>
                <th className={`${TH} text-left`}>Store</th>
                <th className={`${TH} text-left`}>Order</th>
                <th className={`${TH} text-left`}>Products</th>
                <th className={`${TH} text-left`}>Type</th>
                <th className={`${TH} text-left`}>Reason</th>
                <th className={`${TH} text-right`}>Amount</th>
                <th className={`${TH} text-right`} title="The refund + the COG that still needs to be recovered from the supplier. Only part of the money back: just the refund.">Net loss</th>
                <th className={`${TH} text-left`}>Status</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((r) => (
                <Fragment key={r.id}>
                  <tr style={{ ...ROW_BORDER, cursor: "pointer" }} onClick={() => setOpenId(openId === r.id ? null : r.id)}>
                    <td className={TD} style={{ color: "var(--text)" }}>{fmtDay(r.refund_date)}</td>
                    <td className={`${TD} text-[11.5px] whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{storeLabel(r.store)}</td>
                    <td className={TD} style={{ color: "var(--text)" }}>{r.order_number}</td>
                    <td className={`${TD} max-w-[260px] whitespace-normal break-words`} style={{ color: "var(--text-muted)" }}>
                      {r.items.length ? r.items.map((i) => `${i.qty}× ${i.title}${i.variant ? ` (${i.variant})` : ""}`).join(", ") : loss[r.id]?.items.length ? loss[r.id].items.map((i) => `${i.qty}× ${i.title}`).join(", ") : "—"}
                      {(() => {
                        const risk = r.items.map((i) => findRisk(r.store, [i.product_id], i.title)).find(Boolean) || null
                        return <RiskyBadge risk={risk} />
                      })()}
                    </td>
                    <td className={TD}><Badge tone={isFull(r.refund_type) ? "red" : "amber"}>{typeLabel(r.refund_type)}</Badge>{r.percentage != null && r.percentage > 0 && r.percentage < 100 && r.refund_type === "partial" && <span className="block text-[10.5px] mt-0.5" style={{ color: "var(--text-dim)" }}>{r.percentage}%</span>}</td>
                    <td className={`${TD} max-w-[320px] whitespace-normal`} style={{ color: "var(--text)" }}>
                      {reasonLabel(r.reason)}
                      {needsReason(r) && <span className="block mt-0.5"><Badge tone="amber" title="Open the row and pick the exact reason + write the problem">Needs exact reason</Badge></span>}
                      {/* The note in full, never cut off (owner, 17 Dec 2026: "make it full readable always") */}
                      {cleanNote(r.reason_note) && <div className="text-[11px] mt-0.5 whitespace-pre-wrap break-words" style={{ color: "var(--text-dim)" }}>{cleanNote(r.reason_note)}</div>}
                    </td>
                    <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: "var(--text)" }}>
                      {money(Number(r.amount), r.currency)}
                      {r.currency !== "EUR" && <span className="block text-[10.5px] font-normal" style={{ color: "var(--text-dim)" }} title={r.amount_eur == null ? EUR_OPEN_WHY : undefined}>{r.amount_eur == null ? EUR_OPEN : `€${Number(r.amount_eur).toFixed(2)}`}</span>}
                    </td>
                    <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: loss[r.id] && !loss[r.id].refund_open ? "var(--red)" : "var(--text-dim)" }} title={loss[r.id]?.refund_open ? EUR_OPEN_WHY : undefined}>
                      {loss[r.id]?.refund_open ? EUR_OPEN : loss[r.id] ? `€${loss[r.id].net_loss_eur.toFixed(2)}` : "—"}
                    </td>
                    <td className={TD}>
                      {(() => {
                        const st = lifecycle(r)
                        return (
                          <>
                            <Badge tone={st.tone}>{st.label}</Badge>
                            {st.sub && <span className="block text-[10.5px] mt-0.5" style={{ color: st.stage === "todo" ? (st.tone === "red" ? "var(--red)" : "var(--amber, #f59e0b)") : st.stage === "mismatch" ? "#ff9f0a" : "var(--text-dim)" }}>{st.sub}</span>}
                            {["todo", "check", "unknown", "partial"].includes(st.stage) && (
                              <button type="button" onClick={(e) => { e.stopPropagation(); confirmRefund(r, true) }} className="block text-[10.5px] mt-1 font-medium hover:underline" style={{ color: "#64b5ff" }} title="Saves that you refunded it. Shopify is still checked every day.">
                                ✓ I refunded it
                              </button>
                            )}
                            {(st.stage === "manual" || st.stage === "mismatch") && (
                              <button type="button" onClick={(e) => { e.stopPropagation(); confirmRefund(r, false) }} className="block text-[10.5px] mt-0.5 hover:underline" style={{ color: "var(--text-dim)" }}>
                                undo
                              </button>
                            )}
                          </>
                        )
                      })()}
                    </td>
                  </tr>
                  {openId === r.id && (
                    <tr>
                      <td colSpan={9} className="px-3 pb-3" style={{ background: "rgba(255,255,255,0.015)" }}>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] pt-2" style={{ color: "var(--text-muted)" }}>
                          {r.items.map((i, k) => (
                            <span key={k}>{i.qty}× {i.title}{i.variant ? ` · ${i.variant}` : ""} {i.price ? `@ ${money(i.price, r.currency)}` : ""}</span>
                          ))}
                          {r.order_total != null && <span>Order total {money(Number(r.order_total), r.currency)}</span>}
                          {r.shopify_order_id && SHOPIFY_STORES[r.store] && (
                            <a href={`https://admin.shopify.com/store/${SHOPIFY_STORES[r.store].domain.replace(".myshopify.com", "")}/orders/${r.shopify_order_id}`} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--accent)" }}>Order {r.order_number} in Shopify ↗</a>
                          )}
                          {r.customer_email && <span>{r.customer_email}</span>}
                          {r.logged_by && <span>Logged by {r.logged_by}</span>}
                          {r.conversation_url && <a href={safeHref(r.conversation_url)} target="_blank" rel="noreferrer" className="underline" style={{ color: "var(--accent)" }}>Conversation</a>}
                        </div>
                        {loss[r.id] && (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11.5px] pt-1.5" style={{ color: "var(--text-muted)" }}>
                            {loss[r.id].matched ? (
                              <>
                                <span style={{ color: "var(--text-dim)" }}>{loss[r.id].source === "usadrop" ? "USAdrop order:" : "ShipGoods order:"}</span>
                                {loss[r.id].items.map((i, k) => (
                                  <span key={k}>{i.qty}× {i.title} (${i.cost_usd.toFixed(2)})</span>
                                ))}
                                <span>COGS ${loss[r.id].cogs_usd.toFixed(2)} = €{loss[r.id].cogs_eur.toFixed(2)}{loss[r.id].source === "usadrop" ? (loss[r.id].cogs_estimated ? " (USAdrop price × qty; items without a price count $0)" : " (USAdrop quote × qty, shipping included)") : ""}</span>
                                {loss[r.id].source !== "usadrop" && <span>Shipping ${loss[r.id].shipping_usd.toFixed(2)} = €{loss[r.id].shipping_eur.toFixed(2)}</span>}
                                {loss[r.id].recovered_usd > 0 && <span>Recovered from ShipGoods ${loss[r.id].recovered_usd.toFixed(2)}</span>}
                              </>
                            ) : (
                              <span style={{ color: "var(--text-dim)" }}>No ShipGoods or USAdrop order for this refund (not shipped yet, or not loaded yet)</span>
                            )}
                            <span className="font-medium" style={{ color: "var(--red)" }}>
                              Net loss {loss[r.id].refund_open ? EUR_OPEN : `€${loss[r.id].net_loss_eur.toFixed(2)}`}
                              <span className="font-normal" style={{ color: "var(--text-dim)" }}>
                                {" "}= refund {loss[r.id].refund_open ? money(Number(r.amount), r.currency) : `€${loss[r.id].refund_eur.toFixed(2)}`}
                                {loss[r.id].cogs_counted && <> + <b style={{ color: "var(--red)" }}>COG €{loss[r.id].cog_left_eur.toFixed(2)} needs to be recovered</b></>}
                                {loss[r.id].cog_text && ` · ${loss[r.id].cog_text}`}
                              </span>
                            </span>
                          </div>
                        )}
                        <RefundDetail
                          row={r}
                          by={loggedBy}
                          onChange={(nr) => setRows((x) => x.map((y) => (y.id === nr.id ? nr : y)))}
                          onDelete={() => remove(r.id)}
                        />
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </Panel>
      )}
    </PageShell>
  )
}
