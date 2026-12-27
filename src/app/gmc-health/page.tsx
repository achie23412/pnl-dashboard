"use client"
// GMC Health for the Google stores: weekly disapproved list, counterfeit drafts, Google's
// lower-price suggestions (with the COG% check) and the daily feed change limit.
import { useCallback, useEffect, useMemo, useState } from "react"
import { STORE_COLORS, storeLabel } from "@/lib/constants"
import { PageShell } from "@/components/PageShell"
import { FeedLimitBar } from "@/components/FeedLimitBar"
import { useChangeFacts, PriorityCell, PRIORITY_HELP } from "@/components/ChangePriority"
import { scoreChange, factKey } from "@/lib/change-priority"
import { useLiveReload } from "@/lib/live"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { productHref } from "@/components/ProductLink"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { SelectionBar, More } from "@/components/Section"
import { SlidingTabs, PickBox } from "@/components/motion"
import { unpackIssues } from "@/lib/gmc-issues"

interface Stats { spend: number; units: number; revenue_eur: number }
interface StoreRow {
  pending_review?: number
  store: string; merchant_id: string | null; max_cog_pct: number; feed_change_pct: number; max_drafts_per_day: number
  feed_products: number | null; feed_items: number | null; last_sync_at: string | null; last_sync_error: string | null
  limit: number; changed: number; drafts: number; outside: number; queued: number; write_products: boolean | null; first_sync: string | null
}
interface Issue {
  store: string; offer_id: string; issue_code: string; product_id: string | null; variant_id: string | null; title: string | null; description: string | null
  detail: string | null; resolution: string | null; attribute: string | null; countries: string[] | null; documentation: string | null
  first_seen: string; fix: string; counterfeit: boolean; stats: Stats | null
  account?: boolean // Google rejected the store itself (account problem): never offered for drafting
}
interface Counterfeit {
  store: string; product_id: string; title: string | null; offers: string[]; first_seen: string
  shopify_status: string | null; draft: { status: string; planned_for: string } | null; stats: Stats | null
}
interface PriceRow {
  store: string; offer_id: string; product_id: string | null; variant_id: string | null; title: string | null
  price: number; suggested_price: number; currency: string; clicks: number | null; conversions: number | null
  effectiveness: string | null; cogs_local: number | null; cogs_source: string | null
  cog_pct_now: number | null; cog_pct_new: number | null; status: "ok" | "blocked" | "no_cogs"
}
interface Change {
  id: number; store: string; product_id: string; title: string | null; kind: string; old_value: string | null; new_value: string | null
  reason: string | null; status: string; planned_for: string; applied_at: string | null; error: string | null
}
interface Data {
  configured: boolean; service_account: string | null; today: string; monday: string
  stores: StoreRow[]; issues: Issue[]; stats_error: string | null; counterfeit: Counterfeit[]; status_error: string | null
  change_counts: Record<string, number>; change_marks: Pick<Change, "store" | "product_id" | "kind" | "status" | "planned_for" | "applied_at" | "new_value">[]
}
// These two come after the page itself: prices right behind it (their tab shows a count), the log when its tab opens
interface Prices { price_rows: PriceRow[]; price_error: string | null }

const box = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const SYM: Record<string, string> = { EUR: "€", GBP: "£", USD: "$", AUD: "A$" }
const money = (v: number, cur = "EUR") => `${SYM[cur] || ""}${v.toFixed(2)}`
const eur = (v: number) => `€${Math.round(v).toLocaleString("en-GB")}`
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
const pct = (f: number | null) => (f == null ? "—" : `${f > 0 ? "+" : ""}${Math.round(f * 100)}%`)
const short = (s: string) => ({ "Susan & Allen": "S&A", "Carter & Collins": "C&C", "Walsh & Farley": "W&F", "Helen Downey": "M&S AU" } as Record<string, string>)[s] || s

type Tab = "disapproved" | "draft" | "price" | "log"

// What to do for one disapproved product, and where the button takes you.
type FixAction = { step: string; label: string; to: "admin" | "page" | "gmc" | "draft"; photo?: boolean }
const variantOf = (title: string | null) => (title && title.includes(" / ") ? title.split(" / ").slice(-1)[0] : null)
// "Product – Detail, Burgundy / L" → "Burgundy" (the colour is the last part before the size)
const colourOf = (title: string | null) => {
  if (!title || !title.includes(" / ")) return null
  const head = title.split(" / ").slice(0, -1).join(" / ")
  const m = head.match(/,\s*([^,]+)$/)
  return m ? m[1].trim() : null
}
function fixFor(r: Issue): FixAction {
  const t = `${r.issue_code} ${r.description || ""} ${r.attribute || ""}`.toLowerCase()
  const v = variantOf(r.title)
  const forV = v ? ` (variant ${v})` : ""
  if (r.counterfeit) return { step: "Flagged as counterfeit (fake brand): draft this product. Only appeal if you can prove it is genuine.", label: "Draft it →", to: "draft" }
  if (/image/.test(t)) return { step: `Replace the photo${forV} with a clean one: no text, logo, watermark or border, at least 250×250 px. Click Fix and pick the photo, or do it in Shopify → Media. Google checks it again within a few days.`, label: "Open in Shopify →", to: "admin", photo: true }
  if (/price/.test(t) && /mismatch|differ|incorrect/.test(t)) return { step: `1. Check that the price and compare-at price${forV} in Shopify match the product page. 2. Let Simprosys sync again.`, label: "Check price →", to: "admin" }
  if (/availability|out of stock|stock/.test(t)) return { step: `Check the stock${forV} in Shopify. The page and the feed must show the same.`, label: "Check stock →", to: "admin" }
  if (/gtin|identifier|mpn|brand/.test(t)) return { step: "Add brand and MPN (part number). Or set identifier_exists = no in Simprosys for this product.", label: "Open product →", to: "admin" }
  if (/landing|crawl|url|redirect|page/.test(t)) return { step: "Open the product page. It must load, have no password and not send you to another page.", label: "Open page →", to: "page" }
  if (/shipping|delivery/.test(t)) return { step: `Shipping is missing for ${(r.countries || []).join(", ") || "this country"}. Fix the shipping settings in Merchant Center.`, label: "Merchant Center →", to: "gmc" }
  if (/size|color|colour|gender|age_group|age group|apparel/.test(t)) return { step: `Fill in the missing ${r.attribute || "clothing detail"}${forV} (size, colour, gender, age group) in Shopify or Simprosys.`, label: "Add attributes →", to: "admin" }
  if (/title|description|capital|promotional/.test(t)) return { step: "Rewrite the title and description. No promo words, no ALL CAPS, no claims.", label: "Edit title →", to: "admin" }
  if (/policy|misrepresentation|claim|restricted|adult|dangerous/.test(t)) return { step: "1. Fix the product page or listing as Google says. 2. Request a review in Merchant Center.", label: "Request review →", to: "gmc" }
  return { step: r.resolution || "1. Read Google's note above and fix it. 2. Request a review in Merchant Center.", label: "Merchant Center →", to: "gmc" }
}
const gmcLink = (merchantId: string | null | undefined) => (merchantId ? `https://merchants.google.com/mc/products/diagnostics?a=${merchantId}` : "https://merchants.google.com/")

export default function GmcHealthPage() {
  const [data, setData] = useState<Data | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [role, setRole] = useState<string | null>(null)
  const [tab, setTab] = useState<Tab>("disapproved")
  const [storeFilter, setStoreFilter] = useState("all")
  const [sortBy, setSortBy] = useState<"fix" | "store">("fix")
  // Long lists show 100 rows at a time: thousands of rows at once froze the browser (owner, 11 Dec 2026: "bulletproof")
  const STEP = 100
  const [limits, setLimits] = useState<Record<string, number>>({})
  const shown = (k: string) => limits[k] || STEP
  const showMore = (k: string) => setLimits((m) => ({ ...m, [k]: (m[k] || STEP) + STEP }))
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ tone: "error" | "success" | "warning" | "info"; text: string } | null>(null)
  const [ids, setIds] = useState<Record<string, string>>({})
  const [email, setEmail] = useState("")
  const [selDraft, setSelDraft] = useState<Record<string, boolean>>({})
  const [selPrice, setSelPrice] = useState<Record<string, boolean>>({})
  const [priceFilter, setPriceFilter] = useState<"all" | "ok" | "blocked" | "no_cogs">("all")

  const [priceData, setPriceData] = useState<Prices | null>(null)
  const [log, setLog] = useState<Change[] | null>(null)
  const [partErr, setPartErr] = useState<Partial<Record<"price" | "log", string>>>({})
  const part = useCallback(async <T,>(name: "price" | "log", put: (j: T) => void) => {
    try {
      const r = await fetch(`/api/gmc-health?part=${name}`, { cache: "no-store" })
      const j = await r.json()
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      put(j)
      setPartErr((m) => ({ ...m, [name]: undefined }))
    } catch (e) { setPartErr((m) => ({ ...m, [name]: e instanceof Error ? e.message : String(e) })) }
  }, [])
  const loadPrices = useCallback(() => part<Prices>("price", setPriceData), [part])
  const loadLog = useCallback(() => part<{ changes: Change[] }>("log", (j) => setLog(j.changes)), [part])

  const load = useCallback(async (silent = false) => {
    if (!silent) setErr(null)
    try {
      const r = await fetch("/api/gmc-health", { cache: "no-store" })
      const j = await r.json()
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      setData({ ...j, issues: unpackIssues<Issue>(j.issues) })
      if (silent) setErr(null)
      const seeded = Object.fromEntries((j.stores as StoreRow[]).map((s) => [s.store, s.merchant_id || ""]))
      // Live reload: keep merchant IDs the user may be typing; only add stores that are new.
      setIds((prev) => (silent ? { ...seeded, ...prev } : seeded))
    } catch (e) { if (!silent) setErr(e instanceof Error ? e.message : String(e)) }
  }, [])
  useEffect(() => { load().then(loadPrices); fetch("/api/auth/me").then((r) => r.json()).then((j) => setRole(j.role)).catch(() => {}) }, [load, loadPrices])
  useEffect(() => { if (tab === "log") loadLog() }, [tab, loadLog])
  useLiveReload(() => Promise.all([load(true), tab === "price" ? loadPrices() : null, tab === "log" ? loadLog() : null]))
  const owner = role === "owner"

  const post = async (key: string, body: unknown, done?: (j: Record<string, unknown>) => string) => {
    setBusy(key); setMsg(null)
    try {
      const r = await fetch("/api/gmc-health", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      if (done) setMsg({ tone: "success", text: done(j) })
      await Promise.all([load(), tab === "price" ? loadPrices() : null, tab === "log" ? loadLog() : null])
      window.dispatchEvent(new Event("pnl-refreshed")) // sidebar "All stores" card reloads too
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setBusy(null)
  }
  const summarize = (j: Record<string, unknown>) => {
    const res = (j.results as { status: string; error?: string; planned_for?: string }[]) || []
    const n = (s: string) => res.filter((r) => r.status === s).length
    // Also the note on a change that did go through, e.g. a Price Ladder that could not be stopped (audit, 22 Dec 2026)
    const errs = (s: string) => res.filter((r) => r.status === s).map((r) => r.error).filter(Boolean)
    const notes = [...errs("applied"), ...errs("failed").slice(0, 3)]
    return `${n("applied")} done now, ${n("queued")} waiting for tomorrow (daily limit), ${n("failed")} failed${n("already") ? `, ${n("already")} already off in Shopify` : ""}${n("skipped") ? `, ${n("skipped")} already queued` : ""}${j.skipped ? `, ${j.skipped} not allowed` : ""}.${notes.length ? ` ${notes.join("; ")}` : ""}`
  }

  // ---- Photo fixes (image disapprovals). Every new photo goes through replace-image, which first
  // checks it the way Google would (never another brand's watermark), then renames it, swaps it on
  // every variant of that colour and deletes the flagged photo. Google re-reviews; synced hourly.
  const [preview, setPreview] = useState<{ r: Issue; before: string; after: string; note: string; title: string; generated?: boolean } | null>(null)
  const [noAuto, setNoAuto] = useState<Record<string, string>>({})
  const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_]+/g, "-").replace(/-+/g, "-").slice(0, 70)
  const nameOf = (r: Issue) => (r.title || "").split(" / ")[0]
  const fileFor = (r: Issue, title: string) => `${slug(title)}-${slug(colourOf(r.title) || "photo")}.jpg`

  // Any image (file, blob, data URL) → JPEG data URL, max `max` px, white background
  const toJpeg = async (src: Blob, max = 2048, crop?: { x0: number; y0: number; x1: number; y1: number }) => {
    const bmp = await createImageBitmap(src)
    const sx = crop ? Math.round(crop.x0 * bmp.width) : 0, sy = crop ? Math.round(crop.y0 * bmp.height) : 0
    const sw = crop ? Math.round((crop.x1 - crop.x0) * bmp.width) : bmp.width, sh = crop ? Math.round((crop.y1 - crop.y0) * bmp.height) : bmp.height
    if (sw < 250 || sh < 250) throw new Error(`Photo is ${sw}×${sh} px; Google needs at least 250×250 px`)
    const scale = Math.min(1, max / Math.max(sw, sh))
    const c = document.createElement("canvas")
    c.width = Math.round(sw * scale); c.height = Math.round(sh * scale)
    const ctx = c.getContext("2d")
    if (!ctx) throw new Error("Couldn't read the photo")
    ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height)
    ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, c.width, c.height)
    return c.toDataURL("image/jpeg", 0.92)
  }
  const pickFile = () => new Promise<File | null>((resolve) => {
    const input = document.createElement("input")
    input.type = "file"
    input.accept = "image/jpeg,image/png,image/webp"
    input.onchange = () => resolve(input.files?.[0] || null)
    input.click()
  })
  const api = async (body: Record<string, unknown>) => {
    const res = await fetch("/api/gmc-health", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    const j = await res.json().catch(() => ({}))
    return { res, j }
  }
  // Swap the photo in Shopify (with Google-style pre-check; override only for non-brand overlays)
  const sendPhoto = async (r: Issue, dataUrl: string, filename: string) => {
    setBusy(`img-${r.offer_id}`); setMsg(null)
    try {
      const body: Record<string, unknown> = { action: "replace-image", store: r.store, variant_id: r.variant_id, image: dataUrl.split(",")[1], filename }
      let { res, j } = await api(body)
      if (res.status === 409 && j.code === "overlay" && window.confirm(`${j.error}\n\nUpload it anyway?`)) ({ res, j } = await api({ ...body, override: true }))
      if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`)
      setMsg({ tone: "success", text: `Fixed: "${filename}" is now the photo for ${j.variants} variant${j.variants === 1 ? "" : "s"} (${((j.colours as string[]) || []).join(", ")}) of ${j.title}. Simprosys sends it to Merchant Center and Google checks it again. The product leaves this list after approval (updated every hour).` })
      await load()
      window.dispatchEvent(new Event("pnl-refreshed"))
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    finally { setBusy(null) }
  }

  // Upload clean photo: a photo you own (supplier's clean photo or your own)
  const uploadPhoto = async (r: Issue) => {
    const file = await pickFile()
    if (!file) return
    try {
      const after = await toJpeg(file)
      setPreview({ r, before: "", after, note: `Your photo "${file.name}". We check it for text, logos and watermarks before it goes live.`, title: nameOf(r) })
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
  }

  // Generate photo: Gemini makes an on-model studio shot from a photo YOU own, in this colour
  const generatePhoto = async (r: Issue) => {
    const file = await pickFile()
    if (!file) return
    const colour = window.prompt("Colour of the garment in the new photo:", colourOf(r.title) || "")
    if (colour === null) return
    setBusy(`gen-${r.offer_id}`); setMsg(null)
    try {
      const source = await toJpeg(file, 1536)
      const { res, j } = await api({ action: "generate-image", store: r.store, title: nameOf(r), colour: colour.trim() || null, image: source.split(",")[1] })
      if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`)
      const after = await toJpeg(await (await fetch(`data:${j.mime};base64,${j.data}`)).blob())
      setPreview({ r, before: source, after, note: `AI photo made from your "${file.name}"${colour ? ` in ${colour}` : ""}. Check that the garment looks exactly like your product before you apply it.`, title: nameOf(r), generated: true })
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    finally { setBusy(null) }
  }

  // Fix automatically: Claude checks the photo; supplier codes / promo text / badges / borders at
  // the edge are cropped off (preview first). Brand watermarks are never removed.
  const autoFix = async (r: Issue) => {
    setBusy(`auto-${r.offer_id}`); setMsg(null)
    try {
      const { res, j } = await api({ action: "analyse-image", store: r.store, variant_id: r.variant_id })
      if (!res.ok || j.error) throw new Error(j.error || `HTTP ${res.status}`)
      if (!j.fixable || !j.crop) {
        setNoAuto((m) => ({ ...m, [`${r.store}|${r.product_id}`]: `${j.overlay ? `${j.overlay}. ` : ""}${j.reason}` }))
        setMsg({ tone: "warning", text: `Can't crop this one: ${j.overlay ? `${j.overlay}. ` : ""}${j.reason} Use Generate photo (from a photo you own) or Upload clean photo.` })
        return
      }
      const src = `${j.src}${String(j.src).includes("?") ? "&" : "?"}width=2048`
      const after = await toJpeg(await (await fetch(src)).blob(), 2048, j.crop)
      setPreview({ r, before: src, after, note: `Found: ${j.overlay}. The crop removes it. Check that the whole product is still visible.`, title: j.title })
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    finally { setBusy(null) }
  }
  const applyPreview = async () => {
    if (!preview) return
    const { r, after, title } = preview
    setPreview(null)
    await sendPhoto(r, after, fileFor(r, title))
  }

  // Coach Kevin: disapproved + 0 sales (30 days) → draft, never delete. Has sales → fix the photo.
  // The server re-reads all Shopify orders before drafting; unknown sales never count as 0.
  const zeroSales = (r: Issue) => !r.account && !!data && !data.stats_error && (r.stats?.units ?? 0) === 0
  const draftLog = (r: Issue) => (data?.change_marks || []).find((c) => c.kind === "draft" && c.store === r.store && c.product_id === r.product_id && (c.status === "queued" || c.status === "applied"))
  const draftZero = (rows: Issue[]) => {
    const seen: Record<string, 1> = {}
    const items = rows.filter((r) => r.product_id && zeroSales(r) && !draftLog(r)).filter((r) => {
      const k = `${r.store}|${r.product_id}`
      if (seen[k]) return false
      seen[k] = 1
      return true
    }).map((r) => ({ store: r.store, product_id: r.product_id, title: nameOf(r) }))
    if (!items.length) return
    if (!window.confirm(`Draft ${items.length} disapproved product${items.length === 1 ? "" : "s"} with 0 sales in 30 days?\n\n${items.map((i) => `• ${i.title} (${short(i.store)})`).join("\n")}\n\nThey are set to draft in Shopify (not deleted) and leave Google Shopping. This counts toward the daily draft limit and the 15% feed limit. Extra ones wait until tomorrow.`)) return
    post("draft0", { action: "draft-disapproved", items }, (j) => `${summarize(j)}${((j.skipped_reasons as string[]) || []).length ? ` Not drafted: ${(j.skipped_reasons as string[]).join("; ")}.` : ""}`)
  }

  // Photo already replaced from here: wait for Google instead of uploading again
  const photoDone = (r: Issue) => (r.variant_id ? (data?.change_marks || []).find((c) => c.kind === "image" && c.status === "applied" && c.store === r.store && (c.new_value || "").split(/[^\d]+/).indexOf(r.variant_id as string) > 1) : undefined)

  // Deep link from other pages: /gmc-health?product=<Shopify product id>
  const [productFilter, setProductFilter] = useState<string | null>(null)
  useEffect(() => { setProductFilter(new URLSearchParams(window.location.search).get("product")) }, [])
  const inStore = <T extends { store: string }>(rows: T[]) => (storeFilter === "all" ? rows : rows.filter((r) => r.store === storeFilter))
  const issues = useMemo(() => inStore(data?.issues || []).filter((i) => !productFilter || i.product_id === productFilter), [data, storeFilter, productFilter]) // eslint-disable-line react-hooks/exhaustive-deps
  // Fix first what sells most (blocked sales), with the 7-day trend; same score as every other page
  const cf = useChangeFacts()
  const prioOf = (r: Issue) => scoreChange({
    action: "fix", m: (r.product_id && cf?.facts[factKey(r.store, r.product_id)]) || null,
    spend30: r.stats?.spend ?? 0, revenue30: r.stats?.revenue_eur ?? 0, units30: r.stats?.units ?? 0,
  })
  const groups = useMemo(() => {
    const g: Record<string, Issue[]> = {}
    for (const i of issues) (g[i.issue_code] ||= []).push(i)
    return Object.keys(g).map((k) => ({ code: k, rows: g[k].slice().sort((a, b) => (sortBy === "store" ? a.store.localeCompare(b.store) : 0) || prioOf(b).score - prioOf(a).score) })).sort((a, b) => b.rows.length - a.rows.length)
  }, [issues, cf, sortBy]) // eslint-disable-line react-hooks/exhaustive-deps
  // Same unit as the sidebar card: one product = one Shopify product, however many variants are hit
  const disapprovedProducts = new Set(issues.map((i) => `${i.store}|${i.product_id || i.offer_id}`)).size
  const counterfeit = inStore(data?.counterfeit || [])
  const prices = inStore(priceData?.price_rows || []).filter((p) => priceFilter === "all" || p.status === priceFilter)
  const changes = inStore(log || [])
  const draftable = (c: Counterfeit) => c.shopify_status === "active" && !c.draft

  const stores = data?.stores || []
  const needsSetup = !!data && (!data.configured || stores.some((s) => !s.merchant_id || !s.last_sync_at || s.last_sync_error))

  return (
    <PageShell
      title="GMC Health"
      breadcrumb="Front End → GMC Health"
      description="Google stores (S&A, C&C, W&F, M&S AU). Shows products Google rejected (disapproved), counterfeit drafts, Google's lower-price suggestions and the 15% daily feed change limit."
      actions={owner && data?.configured ? <Button size="sm" onClick={() => post("sync", { action: "sync" }, (j) => `Synced: ${((j.results as { store: string; error?: string; open_issues?: number }[]) || []).map((r) => `${short(r.store)} ${r.error ? `error (${r.error})` : `${r.open_issues} issues`}`).join(", ")}`)} disabled={!!busy}>{busy === "sync" ? "Syncing…" : "Sync now"}</Button> : undefined}
    >
      <FeedLimitBar />
      {err ? <Notice tone="error">{err}</Notice> : !data ? <Loading /> : (
        <>
          {msg && <div className="mb-3"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
          {preview && (
            <div className="fixed inset-0 z-50 flex items-center justify-center p-4" style={{ background: "rgba(0,0,0,0.7)" }} onClick={() => setPreview(null)}>
              <div className="glass rounded-2xl p-4 max-w-3xl w-full" style={{ background: "var(--bg, #0b0d12)" }} onClick={(e) => e.stopPropagation()}>
                <div className="text-[13.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>Fix: {preview.title}{colourOf(preview.r.title) ? ` (${colourOf(preview.r.title)})` : ""}</div>
                <div className="text-[11.5px] mb-3" style={{ color: "var(--text-muted)" }}>{preview.note}</div>
                <div className={`grid ${preview.before ? "grid-cols-2" : "grid-cols-1"} gap-3`}>
                  {preview.before && <div><div className="text-[11.5px] mb-1" style={{ color: "var(--text-dim)" }}>{preview.generated ? "Your photo (source)" : "Now (disapproved)"}</div><img src={preview.before} alt="" className="w-full max-h-[55vh] object-contain rounded-md" style={{ background: "#fff" }} /></div>}
                  <div><div className="text-[11.5px] mb-1" style={{ color: "var(--text-dim)" }}>New photo for Google</div><img src={preview.after} alt="" className="w-full max-h-[55vh] object-contain rounded-md" style={{ background: "#fff" }} /></div>
                </div>
                <div className="text-[10.5px] mt-2" style={{ color: "var(--text-dim)" }}>When you apply: we check for text, logos and watermarks, save it as &quot;{fileFor(preview.r, preview.title)}&quot; and put it on every variant of this colour. The flagged photo is deleted and Google checks again.</div>
                <div className="flex justify-end gap-2 mt-3">
                  <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Cancel</Button>
                  <Button size="sm" onClick={applyPreview}>Apply: swap photo in Shopify</Button>
                </div>
              </div>
            </div>
          )}

          {needsSetup && (
            <Panel title="Setup" sub="GMC Health reads Google's Merchant API with a service account. You do steps 1–3 yourself (keys never go through chat). Then fill in the IDs here." className="mb-4">
              <ol className="text-[12.5px] list-decimal pl-4 space-y-1 mb-3" style={{ color: "var(--text-muted)" }}>
                <li className={data.configured ? "line-through opacity-60" : ""}>Google Cloud console: create a project (or use one), turn on <b>Merchant API</b>, create a <b>service account</b> and download its JSON key.</li>
                <li className={data.configured ? "line-through opacity-60" : ""}>Vercel → pnl-dashboard → Settings → Environment Variables: add <code>GOOGLE_MERCHANT_SA_JSON</code> with the whole JSON file as the value, then redeploy.</li>
                <li>Merchant Center (each of the 4 accounts: S&amp;A, C&amp;C, W&amp;F, M&amp;S AU) → Settings → People and access: add {data.service_account ? <code>{data.service_account}</code> : "the service account's email"} with <b>Standard</b> access.</li>
                <li>Fill in each store&apos;s Merchant Center ID below. Then click <b>Register API access</b> once per store with your Google login email. Then click <b>Sync now</b>.</li>
              </ol>
              <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {stores.map((s) => (
                  <div key={s.store} className="rounded-xl p-3" style={{ background: "rgba(255,255,255,0.03)" }}>
                    <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>{storeLabel(s.store)}</div>
                    <div className="flex gap-1 mb-1">
                      <input value={ids[s.store] || ""} onChange={(e) => setIds({ ...ids, [s.store]: e.target.value })} placeholder="Merchant Center ID" disabled={!owner} className="flex-1 min-w-0 px-2 py-1 rounded-md text-[11.5px]" style={box} />
                      {owner && <Button size="sm" onClick={() => post(`id-${s.store}`, { action: "settings", store: s.store, merchant_id: ids[s.store] }, () => (ids[s.store] || "").trim() ? `Saved ${storeLabel(s.store)}'s Merchant Center ID.` : `${storeLabel(s.store)} has no Merchant Center linked now.`)} disabled={!!busy}>Save</Button>}
                    </div>
                    {owner && data.configured && s.merchant_id && (
                      <Button size="sm" variant="ghost" onClick={() => post(`reg-${s.store}`, { action: "register", store: s.store, email }, () => `API access registered for ${storeLabel(s.store)}.`)} disabled={!!busy}>Register API access</Button>
                    )}
                    <div className="text-[11.5px] mt-1" style={{ color: s.last_sync_error ? "var(--red)" : "var(--text-dim)" }}>
                      {s.last_sync_error ? s.last_sync_error : s.last_sync_at ? `Last sync ${new Date(s.last_sync_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "Not synced yet"}
                    </div>
                    {s.write_products === false && <div className="text-[11.5px] mt-1" style={{ color: "var(--amber, #fbbf24)" }}>The Shopify app has no write_products permission. So drafts and prices can&apos;t be changed yet.</div>}
                  </div>
                ))}
              </div>
              {owner && data.configured && (
                <div className="flex items-center gap-2 mt-2">
                  <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Contact email for Google API notices (optional)" className="flex-1 max-w-sm px-2 py-1 rounded-md text-[11.5px]" style={box} />
                </div>
              )}
            </Panel>
          )}

          {/* The feed changes per store sit once, in the bar at the top (FeedLimitBar) */}
          <div className="mb-4">
            <SlidingTabs label="GMC Health" value={tab} onChange={setTab} tabs={[
              { value: "disapproved", label: "Disapproved", count: disapprovedProducts, title: `${disapprovedProducts} products, ${issues.length.toLocaleString("en-GB")} variants` },
              { value: "draft", label: "Draft now", count: counterfeit.filter(draftable).length },
              { value: "price", label: "Price suggestions", count: priceData ? inStore(priceData.price_rows).filter((p) => p.status === "ok").length : undefined, title: "Prices that are OK to apply" },
              { value: "log", label: "Change log", count: Object.entries(data.change_counts).reduce((a, [s, n]) => a + (storeFilter === "all" || storeFilter === s ? n : 0), 0) },
            ]} />
          </div>
          {/* Filter row (owner, 17 Dec 2026: filters in one row above the list). Per store (owner, 11 Dec 2026: "able
              to sort per store like before"): one click per store, with its count */}
          <FilterBar right={tab === "disapproved" ? (
            <PillSelect label="Sort" value={sortBy} onChange={(v) => setSortBy(v as typeof sortBy)} options={[{ value: "fix", label: "Fix first" }, { value: "store", label: "Store" }]} align="right" />
          ) : undefined}>
            {[{ store: "all" }, ...stores].map((s) => {
              const n = new Set((data.issues || []).filter((i) => s.store === "all" || i.store === s.store).map((i) => `${i.store}|${i.product_id || i.offer_id}`)).size
              const on = storeFilter === s.store
              return (
                <button key={s.store} onClick={() => setStoreFilter(s.store)} className="px-2.5 py-1 rounded-full text-[11.5px] flex items-center gap-1.5"
                  style={{ background: on ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.04)", border: `1px solid ${on ? "rgba(255,255,255,0.25)" : "rgba(255,255,255,0.08)"}`, color: on ? "var(--text)" : "var(--text-muted)" }}>
                  {s.store !== "all" && <span className="w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[s.store] || "#666" }} />}
                  {s.store === "all" ? "All stores" : storeLabel(s.store)} <span style={{ color: "var(--text-dim)" }}>{n}</span>
                </button>
              )
            })}
            {/* one place: the price status filter was a native select on the panel; it is a filter, so it sits here (owner, 17 Dec 2026) */}
            {tab === "price" && (
              <PillSelect label="Status" value={priceFilter} onChange={(v) => setPriceFilter(v as typeof priceFilter)}
                options={[{ value: "all", label: "All" }, { value: "ok", label: "OK to apply" }, { value: "blocked", label: "Blocked" }, { value: "no_cogs", label: "No COGS" }]} />
            )}
          </FilterBar>
          {stores.some((s) => s.queued > 0) && (
            <div className="mb-2 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              Queued until there is room in the daily limit: {stores.filter((s) => s.queued > 0).map((s) => `${storeLabel(s.store)} ${s.queued}`).join(" · ")}.
            </div>
          )}
          {stores.some((s) => (s.pending_review || 0) > 0) && (
            <div className="mb-2 text-[11.5px]" style={{ color: "var(--text-muted)" }} title="Not rejected, nothing to do. Google takes up to 3 business days.">
              Waiting for Google&apos;s first review: {stores.filter((s) => (s.pending_review || 0) > 0).map((s) => `${storeLabel(s.store)} ${s.pending_review} product${s.pending_review === 1 ? "" : "s"}`).join(" · ")}
            </div>
          )}

          {tab === "disapproved" && (
            <>
              {/* How the list is made: folded (owner, 17 Dec 2026: "to many text") */}
              <More className="mb-2">
                <div>Only disapprovals that block Shopping ads or free listings (same count as Merchant Center). Updated every hour. <b>New this week</b> = first seen since Monday {dayLabel(data.monday)}. Spend and sales are for the last 30 days (spend from Google Ads, revenue in EUR).</div>
                <div>Rule (coach Kevin): disapproved and 0 sales → draft it, never delete · has sales → fix the photo.</div>
              </More>
              {productFilter && (
                <div className="mb-2"><Notice tone="info">Showing one product. <button className="underline" onClick={() => { setProductFilter(null); window.history.replaceState(null, "", "/gmc-health") }}>Show all disapproved products</button></Notice></div>
              )}
              {(() => {
                const zero = new Set(issues.filter((r) => r.counterfeit === false && zeroSales(r) && !draftLog(r)).map((r) => `${r.store}|${r.product_id}`)).size
                // Account problems (e.g. Helen Downey Misrepresentation, 300 products, 18 Dec 2026) are no product's sales:
                // they counted as "has sales", so the badge said 312 to fix where 12 had sales
                const withSales = new Set(issues.filter((r) => !r.account && !zeroSales(r)).map((r) => `${r.store}|${r.product_id}`)).size
                const acc = issues.filter((r) => r.account)
                const accProducts = new Set(acc.map((r) => `${r.store}|${r.product_id}`)).size
                const accStores = Array.from(new Set(acc.map((r) => storeLabel(r.store)))).join(", ")
                if (!data.stats_error && !zero && !withSales && !accProducts) return null
                return (
                  <div className="mb-3 flex flex-wrap items-center gap-2 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
                    {data.stats_error ? <Badge tone="amber">Sales did not load, so nothing is marked 0 sales</Badge> : <>
                      <span title="Coach Kevin: disapproved and 0 sales → draft it, never delete"><b style={{ color: "var(--text)" }}>{zero}</b> to draft (0 sales)</span><span aria-hidden>·</span><span title="Coach Kevin: has sales → fix the photo"><b style={{ color: "var(--text)" }}>{withSales}</b> to fix (has sales)</span>
                      {accProducts > 0 && <><span aria-hidden>·</span><span title="Google rejected the store itself, not single products: fixed at account level (see the account problem notice below), not by drafting"><b style={{ color: "var(--orange)" }}>{accProducts}</b> in {accStores}: account problem</span></>}
                      {owner && zero > 0 && <span className="ml-auto"><Button size="sm" onClick={() => draftZero(issues.filter((r) => !r.counterfeit))} disabled={!!busy}>{busy === "draft0" ? "Drafting…" : `Draft all ${zero} with 0 sales`}</Button></span>}
                    </>}
                  </div>
                )
              })()}
              {data.stats_error && <div className="mb-2"><Notice tone="warning">Spend/sales couldn&apos;t be loaded: {data.stats_error}</Notice></div>}
              {groups.length === 0 ? <EmptyState title={stores.some((s) => s.last_sync_at) ? "No disapproved products" : "Not synced yet"}>{stores.some((s) => s.last_sync_at) ? "Merchant Center has no disapproved products for these stores." : "Finish the setup above, then click Sync now."}</EmptyState> : groups.map((g) => {
                const first = g.rows[0]
                const spend = g.rows.reduce((a, r) => a + (r.stats?.spend || 0), 0)
                const mixed = g.rows.some((r) => (r.description || r.issue_code) !== (first.description || first.issue_code))
                return (
                  <Panel key={g.code} title={<span>{first.description || g.code} <span style={{ color: "var(--text-dim)", fontWeight: 400 }}>· {g.rows.length} item{g.rows.length > 1 ? "s" : ""} · {eur(spend)} spend</span></span>} className="mb-3" pad={false}>
                    <div className="px-6 pb-3 text-[12px]" style={{ color: "var(--text-muted)" }}>
                      {g.rows.some((r) => r.account) && (
                        <div className="mb-2"><Notice tone="warning">
                          <b>Account problem in {Array.from(new Set(g.rows.filter((r) => r.account).map((r) => storeLabel(r.store)))).join(", ")}:</b> this hits most of the store, so Google rejected the store itself, not single products. Drafting won&apos;t fix it and would take the store offline, so there&apos;s no Draft button here. Fix the store (contact page, address, returns and shipping policy, about us, no claims Google can&apos;t check), then request a review in Merchant Center.
                        </Notice></div>
                      )}
                      {/* One line; what Google itself says is in the hover */}
                      <div title={[first.resolution ? `Google: ${first.resolution}` : "", first.detail || "", g.code].filter(Boolean).join("\n")}>
                        How to fix: {first.fix}{first.documentation && <> · <a href={first.documentation} target="_blank" rel="noreferrer" className="hover:underline" style={{ color: "#64b5ff" }}>Google help page ↗</a></>}
                      </div>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full table-tight">
                        <thead><tr style={{ color: "var(--text-dim)" }}>
                          <th className={`${TH} text-left`} title={PRIORITY_HELP}>Fix first</th><th className={`${TH} text-left`}>Store</th><th className={`${TH} text-left`}>Product</th>{mixed && <th className={`${TH} text-left`}>Issue</th>}<th className={`${TH} text-left`}>Since</th>
                          <th className={`${TH} text-left`}>Countries</th><th className={`${TH} text-right`}>Spend 30d</th><th className={`${TH} text-right`}>Sales 30d</th>
                          <th className={`${TH} text-left`}>How to fix this one</th>
                        </tr></thead>
                        <tbody>
                          {g.rows.slice(0, shown(`g:${g.code}`)).map((r, ri) => {
                            const st = stores.find((s) => s.store === r.store)
                            const pr = prioOf(r)
                            const atFirstSync = st?.first_sync === r.first_seen
                            return (
                              <tr key={`${r.store}|${r.offer_id}`} className="row-hover" style={ROW_BORDER}>
                                <td className={TD}>{pr.eur > 0 ? <PriorityCell rank={ri + 1} p={pr} /> : <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>no sales</span>}</td>
                                <td className={TD}>{short(r.store)}</td>
                                <td className={TD} style={{ color: "var(--text)" }} title={[r.title, r.offer_id, r.issue_code, r.attribute].filter(Boolean).join("\n")}><div className="truncate max-w-[250px]">{r.title || r.offer_id}</div></td>
                                {mixed && <td className={TD} style={{ color: "var(--text-muted)" }} title={`${r.issue_code}${r.attribute ? ` · ${r.attribute}` : ""}`}><div className="truncate max-w-[180px]">{r.description || r.issue_code}</div></td>}
                                <td className={`${TD} whitespace-nowrap`}>{atFirstSync ? `on or before ${dayLabel(r.first_seen)}` : dayLabel(r.first_seen)} {r.first_seen >= data.monday && !atFirstSync && <Badge tone="blue">New this week</Badge>}</td>
                                <td className={TD}>{(r.countries || []).join(", ") || "—"}</td>
                                <td className={`${TD} text-right tabular-nums`}>{r.stats ? eur(r.stats.spend) : "—"}</td>
                                <td className={`${TD} text-right tabular-nums`}>{r.stats ? `${r.stats.units} · ${eur(r.stats.revenue_eur)}` : "—"}</td>
                                <td className={TD}>
                                  {(() => {
                                    const f = fixFor(r)
                                    const name = (r.title || "").split(" / ")[0]
                                    // Same look as every other small button on the dashboard (components/ui.tsx)
                                    const btn = "inline-flex items-center rounded-full px-3 py-1 text-[12px] font-medium whitespace-nowrap hover:brightness-110 disabled:opacity-40"
                                    const btnStyle = { background: "rgba(120,120,128,0.24)", color: "var(--text)" }
                                    const step = `${f.to !== "draft" && zeroSales(r) ? "No sales in the last 30 days → draft it (coach Kevin: don't fix it, don't delete it). It leaves Google Shopping." : f.to !== "draft" && f.photo ? `Has sales → fix the photo. ${f.step}` : f.step}`
                                    return (
                                      <div className="text-[11.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
                                        <div className="mb-1.5 truncate max-w-[270px]" title={`${step}${r.detail && f.to !== "draft" ? `\nGoogle: ${r.detail}` : ""}`}>{step}</div>
                                        <span className="inline-flex flex-wrap gap-1.5">
                                          {f.to !== "draft" && zeroSales(r) && (() => {
                                            const d = draftLog(r)
                                            return d ? (
                                              <Badge tone="green">{d.status === "queued" ? `Draft queued for ${dayLabel(d.planned_for)}` : "Drafted · leaves Google"}</Badge>
                                            ) : owner ? (
                                              <button className={btn} style={{ background: "rgba(255,69,58,0.14)", color: "var(--red)" }} onClick={() => draftZero([r])} disabled={!!busy}
                                                title="Coach Kevin: disapproved with 0 sales → draft it (never delete). We only fix the photo of products with sales.">
                                                {busy === "draft0" ? "Drafting…" : "Draft (0 sales)"}
                                              </button>
                                            ) : <Badge tone="red">0 sales → draft</Badge>
                                          })()}
                                          {f.photo && owner && r.variant_id && !zeroSales(r) && (() => {
                                            const done = photoDone(r)
                                            return done ? (
                                              <>
                                                <Badge tone="green">New photo {done.applied_at ? dayLabel(done.applied_at.slice(0, 10)) : ""} · waiting for Google</Badge>
                                                <button className={btn} style={{ color: "var(--text-muted)" }} onClick={() => uploadPhoto(r)} disabled={!!busy}>Upload again</button>
                                              </>
                                            ) : (
                                              <>
                                                {noAuto[`${r.store}|${r.product_id}`] ? (
                                                  <>
                                                    <Badge tone="amber" title={noAuto[`${r.store}|${r.product_id}`]}>Needs a new photo</Badge>
                                                    <button className={btn} style={{ background: "var(--accent)", color: "#fff" }} onClick={() => generatePhoto(r)} disabled={!!busy}
                                                      title="Pick a photo you own (sample shot or your supplier's clean photo). Gemini makes a studio photo on a model in this colour. You see a preview first.">
                                                      {busy === `gen-${r.offer_id}` ? "Generating…" : "Generate photo"}
                                                    </button>
                                                  </>
                                                ) : (
                                                  <button className={btn} style={{ background: "var(--accent)", color: "#fff" }} onClick={() => autoFix(r)} disabled={!!busy}
                                                    title="Claude checks the photo and cuts off supplier codes, promo text, badges or borders. You see a preview first. Brand watermarks are never removed.">
                                                    {busy === `auto-${r.offer_id}` ? "Checking photo…" : "Fix automatically"}
                                                  </button>
                                                )}
                                                <button className={btn} style={btnStyle} onClick={() => uploadPhoto(r)} disabled={!!busy}
                                                  title="Pick a clean photo. It goes on every variant that shows the flagged photo. The flagged photo is deleted.">
                                                  {busy === `img-${r.offer_id}` ? "Uploading…" : "Upload clean photo"}
                                                </button>
                                              </>
                                            )
                                          })()}
                                          {f.to === "draft" ? (
                                            <button className={btn} style={btnStyle} onClick={() => setTab("draft")}>{f.label}</button>
                                          ) : f.to === "gmc" ? (
                                            <a className={btn} style={btnStyle} href={gmcLink(st?.merchant_id)} target="_blank" rel="noreferrer" onClick={() => navigator.clipboard?.writeText(r.offer_id)} title="Opens Merchant Center. The item ID is copied, so you can paste it in the search.">{f.label}</a>
                                          ) : (
                                            <a className={btn} style={btnStyle} href={productHref(r.store, name, r.product_id, f.to === "admin")} target="_blank" rel="noreferrer">{f.label}</a>
                                          )}
                                          {f.to !== "gmc" && (
                                            <a className={btn} style={{ color: "var(--text-muted)" }} href={gmcLink(st?.merchant_id)} target="_blank" rel="noreferrer" onClick={() => navigator.clipboard?.writeText(r.offer_id)} title="Opens Merchant Center. The item ID is copied, so you can paste it in the search.">GMC</a>
                                          )}
                                        </span>
                                      </div>
                                    )
                                  })()}
                                </td>
                              </tr>
                            )
                          })}
                        </tbody>
                      </table>
                      {g.rows.length > shown(`g:${g.code}`) && <div className="px-4 py-3"><Button size="sm" onClick={() => showMore(`g:${g.code}`)}>Show {Math.min(STEP, g.rows.length - shown(`g:${g.code}`))} more ({g.rows.length - shown(`g:${g.code}`)} left)</Button></div>}
                    </div>
                  </Panel>
                )
              })}
            </>
          )}

          {tab === "draft" && (
            <Panel title="Draft now: live products disapproved for counterfeit" sub="You confirm each one. Drafting sets the product to draft in Shopify and saves product, date and reason (GMC: counterfeit). The daily draft limit per store and the 15% feed limit apply. The rest waits until tomorrow." pad={false}>
              {data.status_error && <div className="px-4 pb-2"><Notice tone="warning">Shopify status couldn&apos;t be read: {data.status_error}</Notice></div>}
              {counterfeit.length === 0 ? <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-muted)" }}>No products are disapproved for counterfeit.</div> : (
                <>
                  {/* One selection bar above the list (owner, 17 Dec 2026: every button in the same place) */}
                  {owner && (
                    <div className="px-4">
                      <SelectionBar count={Object.values(selDraft).filter(Boolean).length}
                        left={<>
                          <Button size="sm" variant="ghost" onClick={() => setSelDraft(Object.fromEntries(counterfeit.filter(draftable).map((c) => [`${c.store}|${c.product_id}`, true])))}>Select all live</Button>
                          {Object.values(selDraft).some(Boolean) && <Button size="sm" variant="ghost" onClick={() => setSelDraft({})}>Clear</Button>}
                        </>}>
                        <Button size="sm" variant="primary" disabled={!!busy || !Object.values(selDraft).some(Boolean)} onClick={() => {
                          const items = counterfeit.filter((c) => selDraft[`${c.store}|${c.product_id}`]).map((c) => ({ store: c.store, product_id: c.product_id, title: c.title }))
                          if (!confirm(`Set ${items.length} product${items.length > 1 ? "s" : ""} to draft in Shopify? They go offline in the store and in Google.`)) return
                          post("draft", { action: "draft", items }, summarize).then(() => setSelDraft({}))
                        }}>{busy === "draft" ? "Drafting…" : `Draft selected (${Object.values(selDraft).filter(Boolean).length})`}</Button>
                      </SelectionBar>
                    </div>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full table-tight">
                      <thead><tr style={{ color: "var(--text-dim)" }}>
                        <th className={TH}></th><th className={`${TH} text-left`}>Store</th><th className={`${TH} text-left`}>Product</th><th className={`${TH} text-left`}>Since</th>
                        <th className={`${TH} text-left`}>Shopify</th><th className={`${TH} text-right`}>Spend 30d</th><th className={`${TH} text-right`}>Sales 30d</th><th className={`${TH} text-left`}>Draft</th>
                      </tr></thead>
                      <tbody>
                        {counterfeit.slice(0, shown("counterfeit")).map((c) => {
                          const k = `${c.store}|${c.product_id}`
                          return (
                            <tr key={k} className="row-hover" style={ROW_BORDER}>
                              <td className={TD}>{owner && draftable(c) && <PickBox on={!!selDraft[k]} onChange={(v) => setSelDraft({ ...selDraft, [k]: v })} label="Tick to draft" />}</td>
                              <td className={TD}>{short(c.store)}</td>
                              <td className={TD} style={{ color: "var(--text)" }}>{c.title || c.product_id}<div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{c.offers.length} feed item{c.offers.length > 1 ? "s" : ""}</div></td>
                              <td className={TD}>{dayLabel(c.first_seen)}</td>
                              <td className={TD}><Badge tone={c.shopify_status === "active" ? "green" : "grey"}>{c.shopify_status || "unknown"}</Badge></td>
                              <td className={`${TD} text-right tabular-nums`}>{c.stats ? eur(c.stats.spend) : "—"}</td>
                              <td className={`${TD} text-right tabular-nums`}>{c.stats ? `${c.stats.units} · ${eur(c.stats.revenue_eur)}` : "—"}</td>
                              <td className={TD}>{c.draft ? <Badge tone={c.draft.status === "applied" ? "green" : "amber"}>{c.draft.status === "applied" ? `Drafted ${dayLabel(c.draft.planned_for)}` : `Queued for ${dayLabel(c.draft.planned_for)}`}</Badge> : c.shopify_status !== "active" ? "Not live" : "—"}</td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    {counterfeit.length > shown("counterfeit") && <div className="px-4 py-3"><Button size="sm" onClick={() => showMore("counterfeit")}>Show {Math.min(STEP, counterfeit.length - shown("counterfeit"))} more ({counterfeit.length - shown("counterfeit")} left)</Button></div>}
                  </div>
                </>
              )}
            </Panel>
          )}

          {tab === "price" && (
            <Panel title="Google's lower-price suggestions" sub={`Only OK to apply when COG% (supplier cost as % of price) stays at or below the store's max with the new price (${stores.map((s) => `${short(s.store)} ${s.max_cog_pct}%`).join(", ")}). COGS come from the 90-day product catalog, converted to the price's currency at today's ECB rate. Prices include VAT, like the other pages.`} pad={false}>
              {(priceData?.price_error || partErr.price) && <div className="px-4 pb-2"><Notice tone="warning">{priceData?.price_error || `The price suggestions couldn't be loaded: ${partErr.price}`}</Notice></div>}
              {!priceData ? (partErr.price ? null : <div className="px-4 pb-4 text-[12.5px] loading-pulse" style={{ color: "var(--text-muted)" }}>Loading price suggestions…</div>) : prices.length === 0 ? <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-muted)" }}>No lower-price suggestions{priceFilter !== "all" ? " in this filter" : ""}. Google only gives them for products with enough clicks.</div> : (
                <>
                  {/* One selection bar above the list (owner, 17 Dec 2026: every button in the same place) */}
                  {owner && (
                    <div className="px-4">
                      <SelectionBar count={Object.values(selPrice).filter(Boolean).length}
                        left={Object.values(selPrice).some(Boolean) ? <Button size="sm" variant="ghost" onClick={() => setSelPrice({})}>Clear</Button> : undefined}>
                        <Button size="sm" variant="primary" disabled={!!busy || !Object.values(selPrice).some(Boolean)}
                          title="Changes the product's price in Shopify on every variant, Google's suggestion rounded to the nearest …4.95/…9.95 (never over 32% COGS; compare-at moves with it, max 70% off), today or the next day when today's 15% feed limit is full, and saves it in Price Suggestions. Then wait 7 days before the next change."
                          onClick={() => {
                            const items = prices.filter((p) => selPrice[`${p.store}|${p.offer_id}`]).map((p) => ({ store: p.store, offer_id: p.offer_id }))
                            if (!confirm(`Change ${items.length} price${items.length > 1 ? "s" : ""} in Shopify to Google's suggestion, rounded to the nearest …4.95/…9.95, on every variant?`)) return
                            post("price", { action: "price", items }, summarize).then(() => setSelPrice({}))
                          }}>{busy === "price" ? "Applying…" : `Apply selected (${Object.values(selPrice).filter(Boolean).length})`}</Button>
                      </SelectionBar>
                    </div>
                  )}
                  <div className="overflow-x-auto">
                    <table className="w-full table-tight">
                      <thead><tr style={{ color: "var(--text-dim)" }}>
                        <th className={TH}></th><th className={`${TH} text-left`}>Store</th><th className={`${TH} text-left`}>Product</th>
                        <th className={`${TH} text-right`}>Price → suggested</th><th className={`${TH} text-right`}>COGS</th><th className={`${TH} text-right`}>COG% now → new</th>
                        <th className={`${TH} text-right`}>Clicks / conv.</th><th className={`${TH} text-left`}>Status</th>
                      </tr></thead>
                      <tbody>
                        {prices.slice(0, shown("prices")).map((p) => {
                          const k = `${p.store}|${p.offer_id}`
                          const logged = data.change_marks.find((c) => c.kind === "price" && c.store === p.store && c.product_id === p.product_id && (c.status === "queued" || c.status === "applied"))
                          return (
                            <tr key={k} className="row-hover" style={ROW_BORDER}>
                              <td className={TD}>{owner && p.status === "ok" && p.variant_id && !logged && <PickBox on={!!selPrice[k]} onChange={(v) => setSelPrice({ ...selPrice, [k]: v })} label="Tick to fix the price" />}</td>
                              <td className={TD}>{short(p.store)}</td>
                              <td className={TD} style={{ color: "var(--text)" }}>{p.title || p.offer_id}<div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{p.offer_id}</div></td>
                              <td className={`${TD} text-right tabular-nums`}>{money(p.price, p.currency)} → <b style={{ color: "var(--text)" }}>{money(p.suggested_price, p.currency)}</b><div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{Math.round(((p.suggested_price - p.price) / p.price) * 100)}%</div></td>
                              <td className={`${TD} text-right tabular-nums`}>{p.cogs_local != null ? money(p.cogs_local, p.currency) : "—"}{p.cogs_source && <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{p.cogs_source}</div>}</td>
                              <td className={`${TD} text-right tabular-nums`}>{p.cog_pct_now != null ? `${p.cog_pct_now}% → ${p.cog_pct_new}%` : "—"}</td>
                              <td className={`${TD} text-right tabular-nums`}>{pct(p.clicks)} / {pct(p.conversions)}</td>
                              <td className={TD}>
                                {logged ? <Badge tone={logged.status === "applied" ? "green" : "amber"}>{logged.status === "applied" ? "Applied" : `Queued ${dayLabel(logged.planned_for)}`}</Badge>
                                  : p.status === "ok" ? <Badge tone="green">OK to apply</Badge>
                                  : p.status === "blocked" ? <Badge tone="red">{`Blocked – COG% too high (${p.cog_pct_new}%)`}</Badge>
                                  : <Badge tone="grey">No COGS – can&apos;t check</Badge>}
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                    {prices.length > shown("prices") && <div className="px-4 py-3"><Button size="sm" onClick={() => showMore("prices")}>Show {Math.min(STEP, prices.length - shown("prices"))} more ({prices.length - shown("prices")} left)</Button></div>}
                  </div>
                </>
              )}
            </Panel>
          )}

          {tab === "log" && (
            <Panel title="Feed change log (last 14 days)" sub="Every price, title, draft and publish change made from the dashboard. Queued = over the daily limit. It runs the next morning." pad={false}>
              {partErr.log && <div className="px-4 pb-2"><Notice tone="warning">The change log couldn&apos;t be loaded: {partErr.log}</Notice></div>}
              {!log ? (partErr.log ? null : <div className="px-4 pb-4 text-[12.5px] loading-pulse" style={{ color: "var(--text-muted)" }}>Loading the change log…</div>) : changes.length === 0 ? <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-muted)" }}>No changes yet.</div> : (
                <div className="overflow-x-auto">
                  <table className="w-full table-tight">
                    <thead><tr style={{ color: "var(--text-dim)" }}>
                      <th className={`${TH} text-left`}>Date</th><th className={`${TH} text-left`}>Store</th><th className={`${TH} text-left`}>Product</th>
                      <th className={`${TH} text-left`}>Change</th><th className={`${TH} text-left`}>Reason</th><th className={`${TH} text-left`}>Status</th><th className={TH}></th>
                    </tr></thead>
                    <tbody>
                      {changes.slice(0, shown("changes")).map((c) => (
                        <tr key={c.id} className="row-hover" style={ROW_BORDER}>
                          <td className={TD}>{dayLabel(c.planned_for)}</td>
                          <td className={TD}>{short(c.store)}</td>
                          <td className={TD} style={{ color: "var(--text)" }}>{c.title || c.product_id}</td>
                          <td className={TD}>{c.kind}{c.old_value || c.new_value ? `: ${c.old_value ?? "?"} → ${c.new_value ?? "?"}` : ""}</td>
                          <td className={TD}>{c.reason || "—"}</td>
                          <td className={TD}><Badge tone={c.status === "applied" ? "green" : c.status === "queued" ? "amber" : c.status === "failed" ? "red" : "grey"}>{c.status}</Badge>{c.error && <div className="text-[10.5px]" style={{ color: "var(--red)" }}>{c.error}</div>}</td>
                          <td className={TD}>{owner && c.status === "queued" && <Button size="sm" variant="ghost" onClick={() => post(`cancel-${c.id}`, { action: "cancel", id: c.id }, () => "Cancelled.")} disabled={!!busy}>Cancel</Button>}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {changes.length > shown("changes") && <div className="px-4 py-3"><Button size="sm" onClick={() => showMore("changes")}>Show {Math.min(STEP, changes.length - shown("changes"))} more ({changes.length - shown("changes")} left)</Button></div>}
                </div>
              )}
            </Panel>
          )}
        </>
      )}
    </PageShell>
  )
}
