"use client"
// USAdrop Issues (Supply Chain): order and supplier problems (colour difference, other style, size…) that USAdrop
// used to put in a Google Sheet ("Keano and USADOP forms"). Coach Kevin (11 Dec 2026): a separate tab in the
// dashboard where they click store + item, add their photos, and where you talk the issue through.
// Everything the sheet had, as one table (Date · Store · Product · Variant · Problem · Order · problem photos ·
// alternative link + photos · Keano's decision · USAdrop's "handled" tick · status), plus: product picker from the
// live store, several variants per issue, paste / drag photos, a thread per issue, search, and a menu badge.
// USAdrop logs in with its own supplier login (SUPPLIER_USER / SUPPLIER_PASS) and sees only this page.
// Data: supplier_issues table + private "supplier-issues" photo bucket (supabase/supplier-issues.sql).
import { useState, useEffect, useCallback, useMemo, useRef, Fragment } from "react"
import { PageShell } from "@/components/PageShell"
import SlackThreadsPanel from "@/components/SlackThreadsPanel"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { More, FoldLine } from "@/components/Section"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { STORE_COLORS, storeLabel } from "@/lib/constants"
import { ISSUE_STORES, ISSUE_DOMAINS, PROBLEMS, productFixes, autoFix, chartSizes, issueVariants, isOrderOos, oosStep, oosEmail, oosTemplate, hasSimilar, OOS_TEXT, OOS_UNDO, TITLE_FIX, type FixState, type ProductFix, type SupplierIssue, type IssueStatus, type PhotoKind, type IssuePhoto } from "@/lib/supplier-issues"
import { chartRead, isCountry, letterOrNone, listed, matchSizes, rowName } from "@/lib/issue-chart"
import { SlidingTabs } from "@/components/motion"
import { materialsIn } from "@/lib/title-materials"
import { changesFor, isEmpty, partsOf, slugMaterials, slugOf, stillNames, wantedProblem, type Changes, type Wanted } from "@/lib/listing-materials"
import type { TitleIdea } from "@/lib/issue-title"

type Product = { id: string; title: string; handle?: string; image: string | null; variants: string[] }
type Tone = "red" | "amber" | "green" | "grey" | "blue"

const STATUS: Record<IssueStatus, { label: string; tone: Tone }> = {
  waiting_owner: { label: "Waiting on Keano", tone: "amber" },
  waiting_supplier: { label: "Waiting on USAdrop", tone: "blue" },
  waiting_customer: { label: "Waiting on the customer", tone: "grey" },
  resolved: { label: "Resolved", tone: "grey" },
}
const DECISION: Record<string, { label: string; tone: Tone }> = {
  approved: { label: "Approved", tone: "green" },
  rejected: { label: "Rejected", tone: "red" },
  pending: { label: "To decide", tone: "grey" },
}
const input = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
const photoUrl = (p: IssuePhoto) => `/api/supplier-issues/photo?path=${encodeURIComponent(p.path)}`
const kindOf = (p: IssuePhoto): PhotoKind | "rejected" => p.kind || "problem"
// Photos from a paste or a drop (images only)
const imagesFrom = (list: FileList | DataTransferItemList | null | undefined): File[] => {
  if (!list) return []
  const out: File[] = []
  for (const x of Array.from(list as ArrayLike<File | DataTransferItem>)) {
    const f = x instanceof File ? x : x.kind === "file" ? x.getAsFile() : null
    if (f && f.type.startsWith("image/")) out.push(f)
  }
  return out
}

// Owner, 15 Dec 2026: "make the product link clickable so i can see it on store". The handle comes from the store's
// public feed (by product id, else by title); not found = the store's search for the title.
type Links = Record<string, { byId: Map<string, string>; byTitle: Map<string, string> }>
const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
const storeUrl = (it: SupplierIssue, links: Links) => {
  const d = ISSUE_DOMAINS[it.store]
  if (!d) return null
  const l = links[it.store]
  const h = l && ((it.product_id && l.byId.get(it.product_id)) || l.byTitle.get(norm(it.product_name)))
  return h ? `https://${d}/products/${h}` : `https://${d}/search?q=${encodeURIComponent(it.product_name)}`
}

async function uploadPhotos(id: number, files: File[], kind: PhotoKind, onIssue: (it: SupplierIssue) => void, onStep?: (s: string) => void) {
  const errors: string[] = []
  for (let i = 0; i < files.length; i++) {
    onStep?.(`Uploading photo ${i + 1} of ${files.length}…`)
    const fd = new FormData(); fd.append("id", String(id)); fd.append("kind", kind); fd.append("file", files[i])
    const r = await fetch("/api/supplier-issues/photo", { method: "POST", body: fd })
    const j = await r.json().catch(() => ({}))
    if (r.ok) onIssue(j.issue); else errors.push(`${files[i].name || "photo"}: ${j.error || "upload failed"}`)
  }
  if (errors.length) window.alert(errors.join("\n"))
}

export default function SupplierIssuesPage() {
  const [issues, setIssues] = useState<SupplierIssue[]>([])
  const [role, setRole] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [show, setShow] = useState<"open" | IssueStatus | "all">("open")
  const [fStore, setFStore] = useState("")
  const [q, setQ] = useState("")
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<number | null>(null)
  const [links, setLinks] = useState<Links>({})
  const isOwner = role === "owner"
  const canEdit = role === "owner" || role === "supplier"
  const me = role === "supplier" ? "USAdrop" : "Keano"

  const load = useCallback(async () => {
    const r = await fetch("/api/supplier-issues", { cache: "no-store" })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) setError(j.error || `Loading failed (${r.status})`)
    else { setIssues(j.issues || []); setRole(j.role || null); setError(null) }
    setLoading(false)
  }, [])
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t) }, [load])
  // Deep link ?id=12 opens that issue
  useEffect(() => { const id = Number(new URLSearchParams(window.location.search).get("id")); if (id) { setOpenId(id); setShow("all") } }, [])

  // Store handles for the product links, once per store that has issues
  const storesWithIssues = useMemo(() => Array.from(new Set(issues.map((i) => i.store))).filter((st) => ISSUE_DOMAINS[st]).sort().join("|"), [issues])
  useEffect(() => {
    for (const st of storesWithIssues.split("|").filter(Boolean)) {
      if (links[st]) continue
      fetch(`/api/supplier-issues/products?store=${encodeURIComponent(st)}`).then((r) => r.json()).then((j: { products?: Product[] }) => {
        const ps = j.products || []
        setLinks((x) => ({ ...x, [st]: { byId: new Map(ps.filter((p) => p.handle).map((p) => [p.id, p.handle!])), byTitle: new Map(ps.filter((p) => p.handle).map((p) => [norm(p.title), p.handle!])) } }))
      }).catch(() => null)
    }
  }, [storesWithIssues]) // eslint-disable-line react-hooks/exhaustive-deps

  const replace = (it: SupplierIssue) => setIssues((xs) => xs.map((x) => (x.id === it.id ? { ...it, auto_off: x.auto_off } : x)))
  const patch = async (id: number, body: Record<string, unknown>) => {
    const r = await fetch("/api/supplier-issues", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { window.alert(j.error || `Saving failed (${r.status})`); return false }
    replace(j.issue)
    if (j.note) window.alert(j.note)
    return true
  }

  const count = (s: IssueStatus) => issues.filter((i) => i.status === s).length
  const mine: IssueStatus = isOwner ? "waiting_owner" : "waiting_supplier"
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  const visible = issues
    .filter((i) => (show === "all" ? true : show === "open" ? i.status !== "resolved" : i.status === show))
    .filter((i) => !fStore || i.store === fStore)
    .filter((i) => { const hay = `${i.product_name} ${i.variant || ""} ${i.order_number || ""} ${i.problem} ${i.details || ""}`.toLowerCase(); return words.every((w) => hay.includes(w)) })
    // The side that has to act sees its issues first, then the newest activity
    .sort((a, b) => (a.status === mine ? 0 : 1) - (b.status === mine ? 0 : 1) || b.updated_at.localeCompare(a.updated_at))

  return (
    <PageShell
      title="USAdrop Issues"
      breadcrumb="Supply Chain → USAdrop Issues"
      description="Order and supplier problems from USAdrop (colour difference, other style, size…), with their photos and the alternative they suggest. Keano approves or rejects; USAdrop ticks it as handled. Replaces the shared Google Sheet."
      // one place: the tiles are numbers only, the "Show" filter in the filter row does the filtering (owner, 17 Dec 2026)
      stats={[
        { label: "Waiting on Keano", value: loading ? "—" : String(count("waiting_owner")), color: count("waiting_owner") ? "#f0a35e" : undefined, sub: "USAdrop asked or suggested something" },
        { label: "Waiting on USAdrop", value: loading ? "—" : String(count("waiting_supplier")), sub: "Keano answered or decided" },
        { label: "Waiting on the customer", value: loading ? "—" : String(count("waiting_customer")), sub: "Out of stock: Keano asked the customer" },
        { label: "Resolved", value: loading ? "—" : String(count("resolved")), sub: "Closed issues" },
      ]}
      actions={canEdit ? <Button variant="primary" onClick={() => setAdding((v) => !v)}>{adding ? "Close" : "+ New issue"}</Button> : undefined}
    >
      {error && <Notice tone="error">{error}</Notice>}
      {adding && <NewIssue onDone={(it) => { setIssues((xs) => [it, ...xs]); setAdding(false); setOpenId(it.id) }} />}

      <FilterBar right={<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search product, order #, variant…" className="px-3 py-1.5 rounded-full text-[12.5px] w-[240px]" style={input} />}>
        <PillSelect label="Show" value={show} onChange={(v) => setShow(v as typeof show)} options={[{ value: "open", label: "Open" }, { value: "waiting_owner", label: "Waiting on Keano" }, { value: "waiting_supplier", label: "Waiting on USAdrop" }, { value: "waiting_customer", label: "Waiting on the customer" }, { value: "resolved", label: "Resolved" }, { value: "all", label: "All" }]} />
        <PillSelect label="Store" value={fStore || "all"} onChange={(v) => setFStore(v === "all" ? "" : v)} options={[{ value: "all", label: "All stores" }, ...ISSUE_STORES.map((s) => ({ value: s, count: issues.filter((i) => i.store === s && i.status !== "resolved").length }))]} />
      </FilterBar>

      {isOwner && !loading && <FixesPanel issues={issues.filter((i) => !fStore || i.store === fStore)} links={links} patch={patch} open={(id) => setOpenId(id)} />}

      {loading ? <Loading /> : !visible.length ? (
        <EmptyState title={q ? "Nothing matches the search" : show === "resolved" ? "No resolved issues yet" : "No open issues"}>{show === "open" && !q ? "New problems from USAdrop show up here." : null}</EmptyState>
      ) : (
        <div className="glass rounded-2xl overflow-x-auto">
          <table className="w-full text-left">
            <thead>
              <tr>
                {["Date", "Store", "Product · variant", "Problem", "Order", "Photos", "Alternative", "Decision", "USAdrop", "Status"].map((h) => <th key={h} className={TH}>{h}</th>)}
              </tr>
            </thead>
            <tbody>
              {visible.map((it) => {
                const open = openId === it.id
                const probs = it.photos.filter((p) => kindOf(p) === "problem")
                const alts = it.photos.filter((p) => kindOf(p) === "alternative")
                const last = it.messages[it.messages.length - 1]
                return (
                  <Fragment key={it.id}>
                    <tr style={{ ...ROW_BORDER, background: open ? "rgba(255,255,255,0.03)" : undefined }} className="row-hover cursor-pointer" onClick={() => setOpenId(open ? null : it.id)}>
                      <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-dim)" }}>{day(it.created_at)}</td>
                      <td className={`${TD} whitespace-nowrap`}><span className="inline-block w-2 h-2 rounded-full mr-1.5" style={{ background: STORE_COLORS[it.store] || "#888" }} />{storeLabel(it.store)}</td>
                      <td className={TD} style={{ minWidth: 260 }}>
                        <div>{(() => { const u = storeUrl(it, links); return u ? <a href={u} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="hover:underline" style={{ color: "var(--text)" }} title="Open on the store">{it.product_name} <span style={{ color: "#64b5ff" }}>↗</span></a> : <span style={{ color: "var(--text)" }}>{it.product_name}</span> })()}</div>
                        <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{it.variant || "—"}{last ? ` · ${last.by}: ${last.text.slice(0, 60)}${last.text.length > 60 ? "…" : ""}` : ""}</div>
                      </td>
                      <td className={`${TD} whitespace-nowrap`}><Badge tone="amber">{it.problem}</Badge></td>
                      <td className={`${TD} whitespace-nowrap`}>{it.order_number || "—"}</td>
                      <td className={TD}><Thumbs list={probs} /></td>
                      <td className={TD}>
                        <div className="flex items-center gap-1.5">
                          <Thumbs list={alts} />
                          {it.alt_link ? <a href={it.alt_link} target="_blank" rel="noopener noreferrer" onClick={(e) => e.stopPropagation()} className="text-[12px] underline whitespace-nowrap" style={{ color: "#64b5ff" }}>1688 link</a> : !alts.length ? <span style={{ color: "var(--text-dim)" }}>—</span> : null}
                        </div>
                      </td>
                      <td className={`${TD} whitespace-nowrap`}><Badge tone={(DECISION[it.decision] || DECISION.pending).tone}>{(DECISION[it.decision] || DECISION.pending).label}</Badge></td>
                      <td className={`${TD} whitespace-nowrap`}>{it.supplier_done ? <Badge tone="green">Handled</Badge> : <span style={{ color: "var(--text-dim)" }}>—</span>}</td>
                      <td className={`${TD} whitespace-nowrap`}><Badge tone={STATUS[it.status].tone}>{STATUS[it.status].label}</Badge></td>
                    </tr>
                    {open && (
                      <tr style={{ background: "rgba(255,255,255,0.02)" }}>
                        <td colSpan={10} className="px-3 md:px-5 pb-5 pt-2"><IssueDetail it={it} me={me} isOwner={isOwner} canEdit={canEdit} patch={patch} replace={replace} />{isOwner && productFixes(it).length > 0 && <div className="mt-4"><FixRows it={it} fixes={productFixes(it)} patch={patch} /></div>}</td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
      <More className="mt-2">Click a row to see the photos, the alternative and the messages. Orange rows wait on you.</More>
      <div className="mt-4" />
      <SlackThreadsPanel title="Our Slack posts to USAdrop (in sync with this dashboard)" />
    </PageShell>
  )
}

function Thumbs({ list }: { list: IssuePhoto[] }) {
  if (!list.length) return <span style={{ color: "var(--text-dim)" }}>—</span>
  return (
    <div className="flex items-center gap-1">
      {list.slice(0, 3).map((p) => <img key={p.path} src={photoUrl(p)} alt="" className="w-8 h-8 rounded object-cover" style={{ border: "1px solid rgba(255,255,255,0.1)" }} />)}
      {list.length > 3 && <span className="text-[11px]" style={{ color: "var(--text-dim)" }}>+{list.length - 3}</span>}
    </div>
  )
}

// A photo box: shows the photos, takes clicks, pastes (Cmd+V) and drops
function PhotoBox({ title, hint, list, canEdit, busy, onAdd, onRemove }: { title: string; hint: string; list: IssuePhoto[] | File[]; canEdit: boolean; busy?: boolean; onAdd: (files: File[]) => void; onRemove: (i: number) => void }) {
  const ref = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false)
  return (
    <div
      tabIndex={canEdit ? 0 : -1}
      onPaste={(e) => { if (!canEdit) return; const f = imagesFrom(e.clipboardData?.items); if (f.length) { e.preventDefault(); onAdd(f) } }}
      onDragOver={(e) => { if (canEdit) { e.preventDefault(); setOver(true) } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { if (!canEdit) return; e.preventDefault(); setOver(false); const f = imagesFrom(e.dataTransfer?.files); if (f.length) onAdd(f) }}
      className="rounded-xl p-3 outline-none focus:ring-1"
      style={{ border: `1px dashed ${over ? "#64b5ff" : "rgba(255,255,255,0.14)"}`, background: over ? "rgba(100,181,255,0.06)" : undefined }}
    >
      <div className="text-[12px] font-semibold" style={{ color: "var(--text)" }}>{title}</div>
      <div className="text-[11px] mb-2" style={{ color: "var(--text-dim)" }}>{hint}{canEdit ? " · click +, paste (Cmd+V) or drop photos here" : ""}</div>
      <div className="flex flex-wrap gap-2">
        {list.map((p, i) => {
          const src = p instanceof File ? URL.createObjectURL(p) : photoUrl(p)
          const name = p instanceof File ? p.name : `${p.name} · by ${p.by}`
          return (
            <div key={i} className="relative">
              <a href={p instanceof File ? undefined : src} target="_blank" rel="noopener noreferrer" title={name}><img src={src} alt={name} className="w-24 h-24 rounded-lg object-cover" style={{ border: "1px solid rgba(255,255,255,0.1)" }} /></a>
              {canEdit && <button type="button" onClick={() => onRemove(i)} className="absolute top-1 right-1 rounded-full w-5 h-5 text-[11px] leading-5 text-center" style={{ background: "rgba(0,0,0,0.65)", color: "#fff" }} title="Remove photo">×</button>}
            </div>
          )
        })}
        {canEdit && (
          <>
            <button type="button" onClick={() => ref.current?.click()} disabled={busy} className="w-24 h-24 rounded-lg text-[12px]" style={{ border: "1px dashed rgba(255,255,255,0.2)", color: "var(--text-dim)" }}>{busy ? "Uploading…" : "+ Photos"}</button>
            <input ref={ref} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { onAdd(imagesFrom(e.target.files)); e.target.value = "" }} />
          </>
        )}
      </div>
    </div>
  )
}

// Store → product (from the live store, with photo) → one or more variants, then the problem and photos
function NewIssue({ onDone }: { onDone: (it: SupplierIssue) => void }) {
  const [store, setStore] = useState<string>(ISSUE_STORES[0])
  const [products, setProducts] = useState<Product[]>([])
  const [pLoading, setPLoading] = useState(false)
  const [pid, setPid] = useState("")
  const [variants, setVariants] = useState<string[]>([])
  const [freeVariant, setFreeVariant] = useState("")
  const [order, setOrder] = useState("")
  const [problem, setProblem] = useState<string>(PROBLEMS[0])
  const [details, setDetails] = useState("")
  const [alt, setAlt] = useState("")
  const [probFiles, setProbFiles] = useState<File[]>([])
  const [altFiles, setAltFiles] = useState<File[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    setPid(""); setVariants([]); setProducts([]); setPLoading(true)
    fetch(`/api/supplier-issues/products?store=${encodeURIComponent(store)}`).then((r) => r.json()).then((j) => setProducts(j.products || [])).catch(() => setProducts([])).finally(() => setPLoading(false))
  }, [store])
  const product = useMemo(() => products.find((p) => p.id === pid) || null, [products, pid])

  const save = async () => {
    if (!product) { setErr("Pick a product"); return }
    if (problem === "Out of stock" && !variants.length && !freeVariant.trim()) { setErr("Out of stock: tick the colour/size that is out of stock (or type \"all\" if the whole product is out of stock)"); return }
    setErr(null); setBusy("Saving…")
    try {
      const variant = [...variants, ...(freeVariant.trim() ? [freeVariant.trim()] : [])].join(", ")
      const r = await fetch("/api/supplier-issues", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store, product_name: product.title, product_id: product.id, variant, order_number: order, problem, details, alt_link: alt }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || `Saving failed (${r.status})`); return }
      let it: SupplierIssue = j.issue
      const keep = (x: SupplierIssue) => { it = x }
      await uploadPhotos(it.id, probFiles, "problem", keep, setBusy)
      await uploadPhotos(it.id, altFiles, "alternative", keep, setBusy)
      onDone(it)
    } finally { setBusy(null) }
  }

  const label = "text-[12px]"
  return (
    <Panel title="New issue" sub="Store, product, variant(s) and order, then photos of the problem and of the alternative.">
      <div className="grid gap-3 md:grid-cols-2">
        <label className={label} style={{ color: "var(--text-dim)" }}>Store
          <div className="mt-1"><PillSelect fullWidth value={store} onChange={setStore} options={[...ISSUE_STORES]} /></div>
        </label>
        <label className={label} style={{ color: "var(--text-dim)" }}>Product {pLoading && "(loading…)"}
          <div className="mt-1"><PillSelect fullWidth value={pid} onChange={(v) => { setPid(v); setVariants([]) }} placeholder={pLoading ? "loading…" : "search a product…"} options={products.map((p) => ({ value: p.id, label: p.title }))} /></div>
        </label>
        {product && (
          <div className="md:col-span-2 flex items-start gap-3">
            {product.image && <img src={`${product.image}${product.image.includes("?") ? "&" : "?"}width=160`} alt="" className="w-16 h-16 rounded-lg object-cover" />}
            <div className="min-w-0">
              <div className="text-[13px]" style={{ color: "var(--text)" }}>{product.title}</div>
              {product.variants.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {product.variants.map((v) => {
                    const on = variants.includes(v)
                    return <button key={v} type="button" onClick={() => setVariants((xs) => (on ? xs.filter((x) => x !== v) : [...xs, v]))} className="px-2 py-1 rounded-full text-[11.5px]" style={{ border: `1px solid ${on ? "#64b5ff" : "rgba(255,255,255,0.12)"}`, background: on ? "rgba(100,181,255,0.15)" : undefined, color: on ? "#fff" : "var(--text-dim)" }}>{v}</button>
                  })}
                </div>
              )}
              <div className="mt-1 text-[11px]" style={{ color: "var(--text-dim)" }}>{product.variants.length ? "Tick every variant with this problem." : ""}</div>
            </div>
          </div>
        )}
        {(!product || !product.variants.length) && (
          <label className={label} style={{ color: "var(--text-dim)" }}>Variant
            <input value={freeVariant} onChange={(e) => setFreeVariant(e.target.value)} placeholder="e.g. Grey / L" className="mt-1 w-full px-3 py-2 rounded-lg text-[13px]" style={input} />
          </label>
        )}
        <label className={label} style={{ color: "var(--text-dim)" }}>Order(s) affected
          <input value={order} onChange={(e) => setOrder(e.target.value)} placeholder="e.g. #1234, #1235" className="mt-1 w-full px-3 py-2 rounded-lg text-[13px]" style={input} />
        </label>
        <label className={label} style={{ color: "var(--text-dim)" }}>Problem
          <div className="mt-1"><PillSelect fullWidth value={problem} onChange={setProblem} options={[...PROBLEMS]} /></div>
        </label>
        {problem === "Out of stock" && (
          <div className="md:col-span-2 callout text-[12.5px]">
            <b>Out of stock on an order:</b> tick the colour/size that is out of stock (type &ldquo;all&rdquo; if the whole product is out), add a <b>similar item</b> (photos and/or 1688 link, with its price in the comments) and write if it will be back soon. <b>Don&apos;t ship anything until Keano says yes</b>: Keano asks the customer first.
          </div>
        )}
        <label className={label} style={{ color: "var(--text-dim)" }}>1688 link for the alternative (optional)
          <input value={alt} onChange={(e) => setAlt(e.target.value)} placeholder="https://detail.1688.com/offer/…" className="mt-1 w-full px-3 py-2 rounded-lg text-[13px]" style={input} />
        </label>
        <label className={`md:col-span-2 ${label}`} style={{ color: "var(--text-dim)" }}>What is wrong / comments
          <textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={3} placeholder="e.g. The grey from the factory is lighter than the photo on the site. The alternative below is closer." className="mt-1 w-full px-3 py-2 rounded-lg text-[13px]" style={input} />
        </label>
        <PhotoBox title="Problem photos" hint="What came from the factory (max 4 MB each)" list={probFiles} canEdit onAdd={(f) => setProbFiles((xs) => [...xs, ...f].slice(0, 8))} onRemove={(i) => setProbFiles((xs) => xs.filter((_, k) => k !== i))} />
        <PhotoBox title="Alternative photos" hint="The option you suggest instead" list={altFiles} canEdit onAdd={(f) => setAltFiles((xs) => [...xs, ...f].slice(0, 8))} onRemove={(i) => setAltFiles((xs) => xs.filter((_, k) => k !== i))} />
      </div>
      {err && <div className="mt-3"><Notice tone="error">{err}</Notice></div>}
      <div className="mt-4 flex gap-2"><Button variant="primary" disabled={!!busy || !product} onClick={save}>{busy || "Add issue"}</Button></div>
    </Panel>
  )
}

function IssueDetail({ it, me, isOwner, canEdit, patch, replace }: { it: SupplierIssue; me: string; isOwner: boolean; canEdit: boolean; patch: (id: number, b: Record<string, unknown>) => Promise<boolean>; replace: (it: SupplierIssue) => void }) {
  const [msg, setMsg] = useState("")
  const [busy, setBusy] = useState<PhotoKind | "msg" | null>(null)
  const send = async (body: Record<string, unknown>) => { setBusy("msg"); const ok = await patch(it.id, body); setBusy(null); return ok }
  const add = async (files: File[], kind: PhotoKind) => { if (!files.length) return; setBusy(kind); await uploadPhotos(it.id, files, kind, replace); setBusy(null) }
  const remove = async (p: IssuePhoto) => {
    if (!window.confirm("Remove this photo?")) return
    const r = await fetch(`/api/supplier-issues/photo?id=${it.id}&path=${encodeURIComponent(p.path)}`, { method: "DELETE" })
    const j = await r.json().catch(() => ({}))
    if (r.ok && j.issue) replace(j.issue)
  }
  const probs = it.photos.filter((p) => kindOf(p) === "problem")
  const alts = it.photos.filter((p) => kindOf(p) === "alternative")
  const old = it.photos.filter((p) => kindOf(p) === "rejected")
  const rejected = it.decision === "rejected" && it.status !== "resolved"
  // Keano's last words when rejecting (the message sent with the Reject)
  const reason = (() => {
    const i = it.messages.map((m) => m.text).lastIndexOf("Rejected: please find another option")
    const next = i >= 0 ? it.messages.slice(i + 1).find((m) => m.by === "Keano" && !/^Rejected option:/.test(m.text)) : undefined
    return next?.text
  })()
  const reject = () => {
    const r = window.prompt("Why? USAdrop sees this and looks for another option (you can leave it empty):", "")
    if (r === null) return
    send({ decision: "rejected", ...(r.trim() ? { message: r.trim() } : {}) })
  }

  return (
    <>
    {rejected && (
      <div className="mb-3 callout text-[12.5px]" style={{ color: "var(--text)" }}>
        <b style={{ color: "var(--red)" }}>Rejected.</b>{reason ? <> Keano: &ldquo;{reason}&rdquo;</> : null}{" "}
        {isOwner
          ? "Waiting for USAdrop's new option; it comes back to you to decide again."
          : <>Please find another option: add new <b>Alternative photos</b> and/or a new 1688 link, or reply below, then click <b>Send new option to Keano</b>.</>}
      </div>
    )}
    {isOrderOos(it) && it.status !== "resolved" && <OosBox it={it} isOwner={isOwner} canEdit={canEdit} send={send} busy={!!busy} onIssue={replace} />}
    <div className="grid gap-4 lg:grid-cols-[1fr_1fr]">
      <div className="flex flex-col gap-3">
        <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>
          Added {when(it.created_at)} by {it.created_by || "?"} · last change {when(it.updated_at)}
          {it.order_number && <> · Order {it.order_number}</>}
        </div>
        <PhotoBox title="Problem photos" hint="What came from the factory" list={probs} canEdit={canEdit} busy={busy === "problem"} onAdd={(f) => add(f, "problem")} onRemove={(i) => remove(probs[i])} />
        <PhotoBox title={rejected ? "New alternative photos" : "Alternative photos"} hint={rejected ? "The new option USAdrop suggests" : "The option USAdrop suggests"} list={alts} canEdit={canEdit} busy={busy === "alternative"} onAdd={(f) => add(f, "alternative")} onRemove={(i) => remove(alts[i])} />
        {old.length > 0 && <PhotoBox title="Earlier options (rejected)" hint="Kept for the history" list={old} canEdit={false} onAdd={() => {}} onRemove={() => {}} />}
        <div className="text-[12.5px]">
          Alternative link: {it.alt_link ? <a href={it.alt_link} target="_blank" rel="noopener noreferrer" className="underline break-all" style={{ color: "#64b5ff" }}>{it.alt_link}</a> : <span style={{ color: "var(--text-dim)" }}>none yet</span>}
          {canEdit && <button className="ml-2 text-[11.5px] underline" style={{ color: "var(--text-dim)" }} onClick={() => { const l = window.prompt("1688 link for the alternative (empty = remove):", it.alt_link || ""); if (l !== null) send({ alt_link: l }) }}>{it.alt_link ? "change" : "add"}</button>}
        </div>
        {canEdit && (
          <div className="flex flex-wrap gap-2 text-[12px]">
            <button className="underline" style={{ color: "var(--text-dim)" }} onClick={() => { const v = window.prompt("Variant(s), e.g. Grey / L, Navy / XL:", it.variant || ""); if (v !== null) send({ variant: v }) }}>Edit variant</button>
            <button className="underline" style={{ color: "var(--text-dim)" }} onClick={() => { const v = window.prompt("Order(s) affected, e.g. #1133, #1147:", it.order_number || ""); if (v !== null) send({ order_number: v }) }}>Edit order #</button>
            <span style={{ color: "var(--text-dim)" }}>Problem:</span>
            <PillSelect value={it.problem} onChange={(v) => send({ problem: v })} options={[...PROBLEMS]} />
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <div className="text-[12px] font-semibold" style={{ color: "var(--text)" }}>Messages</div>
        <div className="flex flex-col gap-1.5 max-h-[320px] overflow-y-auto">
          {it.messages.length === 0 && <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>No messages yet.</div>}
          {it.messages.map((m, i) => (
            <div key={i} className="text-[12.5px] rounded-lg px-3 py-2" style={{ background: m.by === "USAdrop" ? "rgba(100,181,255,0.08)" : "rgba(255,255,255,0.05)", marginLeft: m.by === me ? 24 : 0, marginRight: m.by === me ? 0 : 24 }}>
              <span className="font-semibold" style={{ color: "var(--text)" }}>{m.by}</span>
              <span className="ml-2 text-[11px]" style={{ color: "var(--text-dim)" }}>{when(m.at)}</span>
              <div className="mt-0.5 whitespace-pre-wrap" style={{ color: "var(--text)" }}>{m.text}</div>
            </div>
          ))}
        </div>
        {canEdit && (
          <>
            <div className="flex gap-2">
              <textarea value={msg} rows={2} onChange={(e) => setMsg(e.target.value)} onKeyDown={async (e) => { if (e.key === "Enter" && !e.shiftKey && msg.trim() && !busy) { e.preventDefault(); if (await send({ message: msg })) setMsg("") } }} placeholder={`Write as ${me}… (Enter sends, Shift+Enter new line)`} className="flex-1 px-3 py-2 rounded-lg text-[13px]" style={input} />
              <Button size="sm" disabled={!!busy || !msg.trim()} onClick={async () => { if (await send({ message: msg })) setMsg("") }}>Send</Button>
            </div>
            <div className="flex flex-wrap gap-2 mt-1">
              {/* Less text (owner, 17 Dec 2026): the help line under these buttons now sits in each button's title (hover) */}
              {isOwner && it.decision !== "approved" && <Button size="sm" variant="primary" disabled={!!busy} title="Tells USAdrop to go ahead with this alternative; they tick Handled when it's done (that closes it)" onClick={() => send({ decision: "approved" })}>Approve alternative</Button>}
              {isOwner && it.decision !== "rejected" && <Button size="sm" variant="danger" disabled={!!busy} title="Sends it back to USAdrop for another option" onClick={reject}>Reject</Button>}
              {!isOwner && rejected && <Button size="sm" variant="primary" disabled={!!busy || (!alts.length && !it.alt_link && !msg.trim())} title={!alts.length && !it.alt_link ? "Add new alternative photos or a 1688 link first (or write a reply)" : "Keano rejected the last option: send a new one, or reply if there is no other option"} onClick={async () => { if (await send({ resend: true, ...(msg.trim() ? { message: msg } : {}) })) setMsg("") }}>Send new option to Keano</Button>}
              {!isOwner && !rejected && <Button size="sm" variant={it.supplier_done ? "secondary" : "primary"} disabled={!!busy} title="Tick Handled when you've ordered the approved alternative or fixed it. After an approval that closes the issue." onClick={() => send({ supplier_done: !it.supplier_done })}>{it.supplier_done ? "Undo handled" : "Mark handled"}</Button>}
              {isOwner && (it.status === "resolved"
                ? <Button size="sm" disabled={!!busy} onClick={() => send({ status: "waiting_owner" })}>Reopen</Button>
                : <Button size="sm" disabled={!!busy} onClick={() => send({ status: "resolved" })}>Mark resolved</Button>)}
            </div>
          </>
        )}
      </div>
    </div>
    </>
  )
}

// Out of stock on an order (agreed 17 Dec 2026 with coach Kevin and USAdrop; lib/supplier-issues.ts OOS_TEXT).
// Keano: 1) email the customer (CS playbook C8 / C9, USAdrop's similar item as option 1), 2) "Asked the customer" tells
// USAdrop to hold the order, 3) one click sends the customer's answer to USAdrop. USAdrop sees what to do now.
// Since 18 Dec 2026 (owner: "can we automate the sent email to customer and put a note for angel ... in slack"): step 1
// sends the email itself, filled in from the Shopify order (api/supplier-issues/oos-email): from the store's CommsLayer
// inbox, assigned to Angel, then USAdrop holds the order and Angel's note goes in the order's USAdrop thread.
type OosPreview = { subject: string; body: string; missing: string[]; inbox: string | null; inbox_error: string | null; needs: string[]; slack_note: string; slack_ask: string }
type OosAskedInfo = { at: string; slack_error: string | null; slack: { posted: boolean; replies: { at: string; text: string }[] } }
type OosSentInfo = { at: string; url: string; inbox: string; slack_error?: string | null; slack: { posted: boolean; replies: { at: string; text: string }[] } }
const oosWhen = (at: string) => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })
function OosBox({ it, isOwner, canEdit, send, busy, onIssue }: { it: SupplierIssue; isOwner: boolean; canEdit: boolean; send: (b: Record<string, unknown>) => Promise<boolean>; busy: boolean; onIssue: (it: SupplierIssue) => void }) {
  const step = oosStep(it)
  const similar = hasSimilar(it)
  const [copied, setCopied] = useState(false)
  const email = oosEmail(it)
  const [pv, setPv] = useState<OosPreview | null>(null)
  const [sent, setSent] = useState<OosSentInfo | null>(null)
  const [subj, setSubj] = useState("")
  const [text, setText] = useState("")
  const [mailErr, setMailErr] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [asked, setAsked] = useState<OosAskedInfo | null>(null)
  useEffect(() => {
    if (!isOwner || !canEdit) return
    let on = true
    fetch(`/api/supplier-issues/oos-email?id=${it.id}`, { cache: "no-store" }).then((r) => r.json()).then((j) => {
      if (!on) return
      if (j.sent) setSent(j.sent)
      else if (j.asked) setAsked(j.asked)
      else if (j.error) setMailErr(j.error)
      else { setPv(j); setSubj(j.subject || ""); setText(j.body || ""); setMailErr(null) }
    }).catch((e) => { if (on) setMailErr(String(e)) })
    return () => { on = false }
  }, [it.id, it.updated_at, isOwner, canEdit])
  const blocked = !pv ? mailErr || "Loading the email…" : pv.missing.length ? `Can't send: ${pv.missing.join("; ")}` : pv.inbox_error || (pv.needs.length ? `The CommsLayer key in Vercel needs ${pv.needs.join(" and ")} before the dashboard can send` : null)
  const sendMail = async () => {
    // Step 2 clicked by hand already: the customer may have had this email from outside the dashboard (no double emails)
    const twice = step ? `Step 2 was already clicked, so the customer may have had this email already. Sending it again emails them twice.\n\n` : ""
    if (!pv || !window.confirm(`${twice}Send this email to the customer of order ${it.order_number} from the ${pv.inbox} inbox in CommsLayer?\n\nIt's assigned to Angel, USAdrop is told to hold the order, and Angel's note goes in the order's thread in #usadrop-open-orders.`)) return
    setSending(true); setMailErr(null)
    const r = await fetch("/api/supplier-issues/oos-email", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: it.id, subject: subj, body: text }) }).catch(() => null)
    const j = r ? await r.json().catch(() => ({})) : {}
    setSending(false)
    if (!r?.ok) { setMailErr(j.error || `Not sent (HTTP ${r?.status ?? "no answer"})`); return }
    if (j.sent) setSent(j.sent)
    if (j.issue) onIssue(j.issue)
  }
  // Ask Angel in Slack to email the customer herself (owner, 18 Dec 2026): the order's thread in #usadrop-open-orders
  const askSlack = async () => {
    if (!pv || !window.confirm(`Post this in the order's thread in #usadrop-open-orders?\n\n@Angel ${pv.slack_ask}${step === "asked" ? "" : "\n\nUSAdrop is also told to hold the order (step 2)."}`)) return
    setSending(true); setMailErr(null)
    const r = await fetch("/api/supplier-issues/oos-email", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: it.id, ask: "slack" }) }).catch(() => null)
    const j = r ? await r.json().catch(() => ({})) : {}
    setSending(false)
    if (!r?.ok) { setMailErr(j.error || `Not posted (HTTP ${r?.status ?? "no answer"})`); return }
    if (j.asked) setAsked(j.asked)
    if (j.issue) onIssue(j.issue)
  }
  const box = { color: "var(--text)" }
  const now = step === "asked" ? "Keano is asking the customer. Hold the order."
    : step === "similar" ? "The customer took the similar item: USAdrop ships it."
    : step === "other" ? "The customer picked another product: USAdrop says stock and price, then Keano approves."
    : step === "refund" ? "The customer wants a refund: USAdrop cancels the order and credits it; Keano refunds in Shopify."
    : similar ? "USAdrop offered a similar item: email the customer." : "Waiting for USAdrop's similar item (or email the customer without one)."
  if (!isOwner) {
    const todo = step === "asked" ? <>Keano is asking the customer now. <b>Hold this order and don&apos;t ship anything</b> until Keano replies here.</>
      : step === "similar" ? <>The customer said yes: <b>ship the similar item</b>, then click Mark handled.</>
      : step === "other" ? <>The customer picked another product (link in the messages). <b>Reply with stock and price</b>; don&apos;t ship it until Keano says yes.</>
      : step === "refund" ? <>The customer wants a refund: <b>cancel this order and don&apos;t ship it</b>. If you already billed it, take it off the next invoice. Then click Mark handled.</>
      : <>Add a <b>similar item</b> (Alternative photos and/or the 1688 link, price in a message). <b>Don&apos;t ship anything</b> until Keano says yes: Keano asks the customer first.</>
    return <div className="mb-3 callout text-[12.5px]" style={box}><b>Out of stock on order {it.order_number}:</b> {todo}</div>
  }
  return (
    <div className="mb-3 callout text-[12.5px]" style={box}>
      <div><b>Out of stock on order {it.order_number}</b>{it.variant ? ` (${it.variant})` : ""}: {now}</div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="font-semibold">1.</span>
        {sent ? (
          <span>Emailed the customer {oosWhen(sent.at)} from {sent.inbox} (<a href={sent.url} target="_blank" rel="noreferrer" className="underline">open in CommsLayer</a>). Angel&apos;s note {sent.slack.posted ? "is in the order's thread in #usadrop-open-orders" : sent.slack_error ? `isn't in Slack yet: ${sent.slack_error}` : "goes in the order's thread in #usadrop-open-orders"}.</span>
        ) : asked ? (
          <span>Asked Angel in Slack {oosWhen(asked.at)} to email the customer (different item or refund). {asked.slack.posted ? "It's in the order's thread in #usadrop-open-orders." : asked.slack_error ? `Not in Slack yet: ${asked.slack_error}` : "It goes in the order's thread in #usadrop-open-orders."}</span>
        ) : (
          <>
            {canEdit && <Button size="sm" variant="primary" disabled={busy || sending || !!blocked} title={blocked || ""} onClick={sendMail}>{sending ? "Sending…" : "Send the email to the customer"}</Button>}
            {canEdit && pv && <Button size="sm" variant={blocked ? "primary" : "secondary"} disabled={busy || sending} title="Angel emails the customer herself: different item or refund" onClick={askSlack}>Ask Angel in Slack</Button>}
            {(!canEdit || (blocked && pv)) && <Button size="sm" disabled={busy} onClick={async () => { await navigator.clipboard.writeText(pv && !pv.missing.length ? `Subject: ${subj}\n\n${text}` : email).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 2000) }}>{copied ? "Copied" : "Copy the email"}</Button>}
            <span style={{ color: "var(--text-dim)" }}>CS playbook {oosTemplate(it)}{similar ? ", USAdrop's similar-item photo attached" : ""}. {pv?.inbox ? `From the ${pv.inbox} inbox, assigned to Angel.` : ""}</span>
          </>
        )}
      </div>
      {!sent && !asked && pv && (blocked || mailErr) && <div className="mt-1 text-[11.5px]" style={{ color: "#ff9f0a" }}>{mailErr || blocked}</div>}
      {asked && mailErr && <div className="mt-1 text-[11.5px]" style={{ color: "#ff9f0a" }}>{mailErr}</div>}
      {!sent && !asked && (
        <FoldLine plain className="mt-1" title={pv && !pv.missing.length ? "See or edit the email" : "See the email"}>
          {pv && !pv.missing.length ? (
            <div className="mt-1 space-y-1">
              <input className="w-full rounded px-2 py-1 text-[12px]" style={{ background: "rgba(0,0,0,0.25)", color: "var(--text)" }} value={subj} onChange={(e) => setSubj(e.target.value)} />
              <textarea className="w-full rounded px-2 py-1 text-[12px]" rows={11} style={{ background: "rgba(0,0,0,0.25)", color: "var(--text)" }} value={text} onChange={(e) => setText(e.target.value)} />
              <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>The store&apos;s inbox adds its own sign-off. Slack note in the order&apos;s thread in #usadrop-open-orders: @Angel {pv.slack_note}</div>
            </div>
          ) : <pre className="mt-1 whitespace-pre-wrap text-[11.5px] rounded p-2" style={{ background: "rgba(0,0,0,0.25)" }}>{email}</pre>}
        </FoldLine>
      )}
      {(sent || asked)?.slack.replies.length ? <div className="mt-1 text-[11.5px]">{(sent || asked)!.slack.replies.map((r) => <div key={r.at}><b>Angel in Slack</b> {oosWhen(r.at)}: {r.text}</div>)}</div> : null}
      {canEdit && (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="font-semibold">2.</span>
            <Button size="sm" variant={step ? "secondary" : "primary"} disabled={busy || step === "asked"} onClick={() => send({ oos: "asked" })}>{step === "asked" ? "Customer asked: USAdrop holds the order" : "I emailed the customer: tell USAdrop to hold"}</Button>
            {step === "asked" && !sent && !asked && <button className="text-[11.5px] underline" style={{ color: "var(--text-dim)" }} disabled={busy} onClick={() => { if (window.confirm(`Take step 2 back? USAdrop gets: "${OOS_UNDO}"`)) send({ message: OOS_UNDO }) }}>Undo</button>}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="font-semibold">3.</span>
            <span style={{ color: "var(--text-dim)" }}>The customer chose:</span>
            <Button size="sm" variant="primary" disabled={busy || !similar} title={similar ? "" : "USAdrop hasn't added a similar item yet"} onClick={() => { if (window.confirm(`Tell USAdrop to ship the similar item for order ${it.order_number}?`)) send({ oos: "similar" }) }}>Similar item</Button>
            <Button size="sm" disabled={busy} onClick={() => { const l = window.prompt("Link of the product the customer picked (same value, from our store):", ""); if (l && l.trim()) send({ oos: "other", link: l.trim() }) }}>Another product</Button>
            <Button size="sm" variant="danger" disabled={busy} onClick={() => { if (window.confirm(`Tell USAdrop to cancel order ${it.order_number} and not ship it?\n\nYou refund the customer in Shopify yourself, then send CS playbook T03-cancelled.`)) send({ oos: "refund" }) }}>Refund</Button>
          </div>
          {step === "refund" && <div className="mt-2 text-[11.5px]" style={{ color: "#ff9f0a" }}>Your part: refund the customer in Shopify and send T03-cancelled. If USAdrop already billed the order, the credit is asked on the weekly Supplier credits post once the order is cancelled in Shopify.</div>}
          <More label="What USAdrop gets" className="mt-2">What USAdrop gets: &ldquo;{OOS_TEXT.asked}&rdquo; then the customer&apos;s answer. What USAdrop says is out of stock turns off in our store by itself.</More>
        </>
      )}
    </div>
  )
}

// Product fixes found in the issues (owner only): what to change on our own product page. Approve applies the fixes
// the dashboard can do (offline, size, size chart, page without materials) in Shopify at once and reads them back; Put back
// online / Put everything back / Undo reverses it. Photos stay a to-do done by hand. Disapprove = not needed.
// Rows: every fix of an open issue, plus approved fixes of closed issues that aren't done in Shopify yet. USAdrop's size
// chart goes on by itself when it has every size we sell (owner, 30 Dec 2026); else it waits here with the match filled in.
function FixesPanel({ issues, links, patch, open }: { issues: SupplierIssue[]; links: Links; patch: (id: number, b: Record<string, unknown>) => Promise<boolean>; open: (id: number) => void }) {
  const [tab, setTab] = useState<"todo" | "approved" | "rejected">("todo")
  const rows = issues.flatMap((it) => productFixes(it).map((f) => ({ it, f, st: it.product_fixes?.[f.key] })))
    .filter((r) => r.st || r.f.key !== "pause" || !r.it.auto_off) // turned off by itself: nothing to decide
    .filter((r) => r.it.status !== "resolved" || (r.st?.status === "approved" && autoFix(r.f.key) && !r.st.applied)
      || (r.f.key === "size-chart" && !!chartRead(r.it) && (!r.st || (!!r.st.auto && Date.now() - Date.parse(r.st.at) < 7 * 86400000)))) // a chart that waits for you, or went on by itself this week
  const pick = rows.filter((r) => (tab === "todo" ? !r.st : r.st?.status === tab))
  if (!rows.length) return null
  const n = (t: typeof tab) => rows.filter((r) => (t === "todo" ? !r.st : r.st?.status === t)).length
  const notDone = rows.filter((r) => r.st?.status === "approved" && autoFix(r.f.key) && !r.st.applied).length
  return (
    <div className="mb-8">
    <Panel title="Fixes for our products (found in these issues)" sub="Only you see this.">
      <div className="flex flex-wrap items-center gap-1.5 mb-3">
        <SlidingTabs label="Fixes for our products" value={tab} onChange={setTab} tabs={[{ value: "todo", label: "To decide", count: n("todo") }, { value: "approved", label: "Approved", count: n("approved") }, { value: "rejected", label: "Disapproved", count: n("rejected") }]} />
        {notDone > 0 && <span className="text-[12px] ml-2" style={{ color: "#ff9f0a" }}>{notDone} approved but not in Shopify yet: see Approved</span>}
      </div>
      {!pick.length ? <div className="text-[12.5px]" style={{ color: "var(--text-dim)" }}>Nothing here.</div> : (
        <div className="overflow-x-auto">
        <table className="w-full text-left">
          <thead><tr>{["Store", "Product", "Fix", "Why", ""].map((h) => <th key={h} className={TH}>{h}</th>)}</tr></thead>
          <tbody>
            {pick.map(({ it, f, st }) => {
              const u = storeUrl(it, links)
              return (
                <WithTitle key={`${it.id}-${f.key}`} it={it} f={f} st={st}>{(title, chart) => (
                <tr style={title || chart ? { ...ROW_BORDER, verticalAlign: "top" } : ROW_BORDER}>
                  <td className={`${TD} whitespace-nowrap`}><span className="inline-block w-2 h-2 rounded-full mr-1.5" style={{ background: STORE_COLORS[it.store] || "#888" }} />{storeLabel(it.store)}</td>
                  <td className={TD} style={{ minWidth: 220 }}>
                    {u ? <a href={u} target="_blank" rel="noopener noreferrer" className="hover:underline" style={{ color: "var(--text)" }}>{it.product_name} <span style={{ color: "#64b5ff" }}>↗</span></a> : it.product_name}
                    <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{it.variant || "—"}{it.order_number ? ` · ${it.order_number}` : ""} · <button className="underline" onClick={() => open(it.id)}>open issue</button>{it.status === "resolved" ? " (closed)" : ""}</div>
                  </td>
                  {/* A size chart needs the room: the reason goes under the title instead of in its own column */}
                  <td className={TD} colSpan={chart ? 2 : 1} style={{ color: "var(--text)", minWidth: chart ? "min(430px, 76vw)" : title ? "min(340px, 76vw)" : undefined }}>{f.title}{title && <TitleBox t={title} store={it.store} />}{chart && <><div className="text-[12px]" style={{ color: "var(--text-dim)" }}>{f.why}</div><ChartBox c={chart} /></>}</td>
                  {!chart && <td className={`${TD} text-[12px]`} style={{ color: "var(--text-dim)", maxWidth: 380 }}>{f.why}</td>}
                  <td className={TD} style={{ minWidth: 250 }}><FixButtons it={it} f={f} st={st} patch={patch} title={title} chart={chart} /></td>
                </tr>
                )}</WithTitle>
              )
            })}
          </tbody>
        </table>
        </div>
      )}
      <More className="mt-3">Read from the problem, the variant and USAdrop&apos;s messages. Approve makes the change in Shopify right away and reads it back (offline, sold out size, size chart, page without materials); photos are done by hand. USAdrop&apos;s size chart goes on the product by itself when it has every size we sell; a chart that misses a size waits here with the match filled in. Put back online or Put everything back undoes it. A page without materials gets a new title, description, key features, URL, Google search text and photo texts in one Approve: one feed change. The old link sends shoppers to the new one and the size chart moves along. Photo file names stay as they are.</More>
    </Panel>
    </div>
  )
}

// "New title, description and URL without materials" (owner, 23 Dec 2026): the suggestion comes from the server
// (issue-title.ts), Keano can change every part before Approve. The same rules here and on the server (listing-materials.ts).
// One question per issue, also when the row and the open issue both show it.
type Draft = { title?: string; description?: string; features?: string; handle?: string }
type TitleState = { data: TitleIdea | null; error: string | null; want: Wanted; changes: Changes; problem: string | null; done: boolean; features: string; set: (d: Draft) => void; retry: () => void }
const titleAsked = new Map<number, Promise<TitleIdea>>()
const askTitle = (id: number) => {
  const old = titleAsked.get(id)
  if (old) return old
  const p = fetch(`/api/supplier-issues/title?id=${id}`, { cache: "no-store" }).then(async (r) => {
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error || `Loading failed (${r.status})`)
    return j as TitleIdea
  })
  titleAsked.set(id, p)
  p.catch(() => titleAsked.delete(id))
  return p
}
// What Approve sends: the suggestion with what Keano typed over it. The URL follows the title until it is typed itself
function wanted(d: TitleIdea, x: Draft): Wanted {
  const title = x.title ?? d.idea
  return {
    title,
    ...(d.text ? { description: x.description ?? d.text.description, features: (x.features ?? d.text.features.join("\n")).split("\n").map((f) => f.trim()).filter(Boolean) } : {}),
    ...(slugMaterials(d.page.handle).length ? { handle: x.handle ?? slugOf(title) } : {}),
  }
}
function WithTitle({ it, f, st, children }: { it: SupplierIssue; f: ProductFix; st?: FixState; children: (t: TitleState | null, c: ChartState | null) => JSX.Element }) {
  const chart = useChart(it, f, st)
  const on = f.key === TITLE_FIX && st?.status !== "rejected" && !st?.applied
  const [data, setData] = useState<TitleIdea | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [typed, setTyped] = useState<Draft>({ title: st?.new_title || undefined, description: st?.new_text?.description, features: st?.new_text?.features.join("\n"), handle: st?.new_handle || undefined })
  const [n, setN] = useState(0)
  useEffect(() => {
    if (!on) return
    let gone = false
    setError(null)
    askTitle(it.id).then((d) => { if (!gone) setData(d) }).catch((e) => { if (!gone) setError(e instanceof Error ? e.message : String(e)) })
    return () => { gone = true }
  }, [on, it.id, n])
  const want: Wanted = data ? wanted(data, typed) : { title: "" }
  return children(on ? {
    data, error, want, changes: data ? changesFor(data.page, want) : {}, problem: data ? wantedProblem(want, data.page) : null,
    done: !!data && !stillNames(data.page).length, features: typed.features ?? data?.text?.features.join("\n") ?? "", set: (d) => setTyped((x) => ({ ...x, ...d })), retry: () => setN((x) => x + 1),
  } : null, chart)
}

// USAdrop's size chart with the size match: filled in by the dashboard, Keano can change it before Approve. An issue from
// before 30 Dec 2026 has no saved chart, only the two lists of sizes: the same letters are filled in.
type ChartState = { ours: string[]; options: string[]; map: Record<string, string>; many: string[]; pick: (ours: string, theirs: string) => void; read: ReturnType<typeof chartRead>; photo: IssuePhoto | null; open: boolean; asks: boolean }
function useChart(it: SupplierIssue, f: ProductFix, st?: FixState): ChartState | null {
  const read = f.key === "size-chart" ? chartRead(it) : null
  const old = f.key === "size-chart" && !read ? chartSizes(it) : null
  const [typed, setTyped] = useState<Record<string, string>>({})
  if (!read && !old) return null
  const m = read ? matchSizes(read, read.ours, it.store, it.product_name) : null
  const first = m ? m.map : Object.fromEntries(old!.ours.flatMap((o) => { const x = old!.sup.find((s) => letterOrNone(s) && letterOrNone(s) === letterOrNone(o)); return x ? [[o, x]] : [] }))
  const map = { ...first, ...(st?.mapping || {}), ...typed }
  return {
    ours: read ? read.ours : old!.ours, options: read ? read.rows.map((_, i) => rowName(read, i)) : old!.sup, map, read,
    many: (m?.many || []).filter((o) => !map[o]), photo: it.photos.find((p) => p.path === read?.photo) || null,
    open: !st || (st.status === "approved" && !st.applied), asks: !it.order_number, pick: (o, t) => setTyped((x) => ({ ...x, [o]: t })),
  }
}
function ChartBox({ c }: { c: ChartState }) {
  const dim = { color: "var(--text-dim)" }
  const none = c.ours.filter((o) => !c.map[o] && !c.many.includes(o))
  const row = (o: string) => c.read?.rows[c.options.indexOf(c.map[o])]
  // Shoes: the USAdrop cell already names the countries' numbers, so those columns are left out here
  const cols = (c.read?.columns || []).map((name, i) => ({ name, i })).filter((x) => !(isCountry(x.name) && c.options.some((o) => o.includes(" / "))))
  const th = "text-left font-medium pr-3 pb-1 whitespace-nowrap", td = "pr-3 py-0.5 whitespace-nowrap"
  return (
    <div className="mt-1 text-[11.5px] leading-snug">
      {c.many.length > 0 && <div style={{ color: "#ff9f0a" }}>Pick the row for {listed(c.many)}</div>}
      <FoldLine plain defaultOpen={c.open && c.many.length > 0} title={<span className="text-[12px]">{c.read ? `See the chart: ${c.read.columns.join(", ")}` : "Which supplier size is each of ours?"}</span>}>
        <div className="overflow-x-auto">
          <table style={{ color: "var(--text)" }}>
            <thead><tr style={dim}><th className={th}>Ours</th><th className={th}>USAdrop</th>{cols.map((x) => <th key={x.name} className={th}>{x.name}</th>)}</tr></thead>
            <tbody>
              {c.ours.map((o) => (
                <tr key={o}>
                  <td className={td}>{o}</td>
                  <td className={td}>{c.open ? <PillSelect value={c.map[o] || ""} onChange={(v) => c.pick(o, v)} options={[{ value: "", label: "—" }, ...c.options.map((x) => ({ value: x, label: x }))]} /> : c.map[o] || "—"}</td>
                  {cols.map((x) => <td key={x.name} className={td} style={row(o) ? undefined : dim}>{row(o)?.[x.i + 1] ?? "—"}</td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {none.length > 0 && c.open && <div className="mt-1" style={dim}>No row for {listed(none)}: left out of the chart{c.asks ? `, USAdrop is asked for ${none.length > 1 ? "them" : "it"}` : ""}.</div>}
      </FoldLine>
      {c.photo && <a href={photoUrl(c.photo)} target="_blank" rel="noopener noreferrer" style={{ color: "#64b5ff" }}>USAdrop&apos;s photo ↗</a>}
    </div>
  )
}
function TitleBox({ t, store }: { t: TitleState; store: string }) {
  const small = "text-[11.5px] leading-snug mt-1"
  const dim = { color: "var(--text-dim)" }
  if (t.error) return <div className={small} style={{ color: "#ff6961" }}>No new text: {t.error} <button className="underline" onClick={t.retry}>Try again</button></div>
  if (!t.data) return <div className={small} style={dim}>Writing the new title and description…</div>
  const d = t.data, c = t.changes, left = materialsIn(t.want.title)
  if (t.done) return <div className={small} style={dim}>Already done: nothing on the page in Shopify names a material (&quot;{d.current}&quot;)</div>
  const box = "w-full mt-1 px-2.5 py-1.5 rounded-lg text-[12.5px] leading-snug"
  const words = (by: string) => (by === "words" ? " · only the material words taken out" : "")
  const also = partsOf({ ...c, title: undefined })
  // A text that changes by itself: new on top, the old one under it
  const swap = (label: string, p: { from: string; to: string }) => <div key={label + p.from}><div style={dim}>{label}</div><div style={{ color: "var(--text)" }}>{p.to}</div><div className="line-through" style={dim}>{p.from}</div></div>
  return (
    <>
      {d.by === "none" ? <div className={small} style={dim}>The title names no material and stays: &quot;{d.current}&quot;</div> : (
        <>
          <textarea value={t.want.title} onChange={(e) => t.set({ title: e.target.value.replace(/\n/g, " ") })} rows={Math.max(2, Math.ceil(t.want.title.length / 40))} aria-label="New product title" className={`${box} resize-none`} style={input} />
          <div className={small} style={dim} title={d.why ? `${d.why}, so only the material words were taken out.` : undefined}>
            {t.want.title.trim().length} characters{words(d.by)}
            {left.length > 0 && <span style={{ color: "#ff6961" }}> · still names {left.join(", ").toLowerCase()}</span>}
          </div>
        </>
      )}
      {also && (
        <FoldLine plain className="mt-1" title={<span className="text-[12px]">Also changes: {also}</span>}>
          <div className="flex flex-col gap-2.5 text-[11.5px] leading-snug">
            {d.text && (
              <>
                <label className="block"><span style={dim} title={d.text.why ? `${d.text.why}, so only the material words were taken out.` : undefined}>Description{words(d.text.by)}</span>
                  <textarea value={t.want.description} onChange={(e) => t.set({ description: e.target.value })} rows={Math.max(5, Math.ceil((t.want.description || "").length / 44) + 1)} className={box} style={input} /></label>
                <label className="block"><span style={dim}>Key features, one on each line</span>
                  <textarea value={t.features} onChange={(e) => t.set({ features: e.target.value })} rows={4} className={box} style={input} /></label>
              </>
            )}
            {t.want.handle != null && (
              <label className="block"><span style={dim}>URL: {ISSUE_DOMAINS[store]}/products/… (the old link opens the new one)</span>
                <textarea value={t.want.handle} onChange={(e) => t.set({ handle: e.target.value.toLowerCase().replace(/\s+/g, "-") })} rows={Math.ceil(t.want.handle.length / 40) + 1} className={`${box} resize-none break-all`} style={input} /></label>
            )}
            {c.seoTitle && swap("Google search title", c.seoTitle)}
            {c.seoText && swap("Google search text", c.seoText)}
            {c.photos?.length ? <div className="flex flex-col gap-1.5">{Array.from(new Map(c.photos.map((p) => [p.from, p])).values()).map((p) => swap("Photo text", p))}</div> : null}
          </div>
        </FoldLine>
      )}
      {t.problem && !left.length && <div className={small} style={{ color: "#ff6961" }}>{t.problem.charAt(0).toUpperCase() + t.problem.slice(1)}</div>}
      {d.own && <div className={small} style={{ color: "#ff9f0a" }}>The description has its own photo, table, heading or link: change it by hand, it still names a material.</div>}
    </>
  )
}
// What the browser asks before Approve: every change, old and new
const askPage = (store: string, c: Changes) => [
  "Change this product page in Shopify now?", "", store,
  ...(c.title ? [`Old title: ${c.title.from}`, `New title: ${c.title.to}`] : []),
  ...(c.handle ? [`New URL: /products/${c.handle.to}`, "(the old link opens the new one)"] : []),
  ...(partsOf({ ...c, title: undefined, handle: undefined }) ? [`Also: ${partsOf({ ...c, title: undefined, handle: undefined })}`] : []),
  "", 'It counts as one feed change. "Put everything back" undoes it.',
].join("\n")

// The buttons of one fix. Every button that changes Shopify says exactly what and asks first.
function FixButtons({ it, f, st, patch, title, chart }: { it: SupplierIssue; f: ProductFix; st?: FixState; patch: (id: number, b: Record<string, unknown>) => Promise<boolean>; title?: TitleState | null; chart?: ChartState | null }) {
  const [busy, setBusy] = useState(false)
  const where = `${storeLabel(it.store)} · ${it.product_name}`
  const go = async (v: "approved" | "rejected" | null, extra: Record<string, unknown> = {}, ask?: string) => {
    if (ask && !window.confirm(ask)) return
    titleAsked.delete(it.id) // the page in Shopify changes: read again next time
    setBusy(true); await patch(it.id, { fix_key: f.key, fix_decision: v, ...extra }); setBusy(false)
  }
  const small = "text-[11.5px] leading-snug"
  const vars = issueVariants(it)
  const size = f.key.startsWith("remove-size:") ? f.key.slice("remove-size:".length) : null
  const picked = chart ? chart.ours.filter((o) => chart.map[o]).length : 0
  const auto = autoFix(f.key)

  // What Approve does (for a fix the dashboard can do)
  const applyControls = (
    f.key === TITLE_FIX ? (
      title?.done ? <Button size="sm" variant="primary" disabled={busy} onClick={() => go("approved", { fix_title: title.want.title })}>{busy ? "Working…" : "Done"}</Button>
      : <Button size="sm" variant="primary" disabled={busy || !title?.data || !!title.problem || isEmpty(title.changes)} title={title?.problem || ""}
          onClick={() => go("approved", { fix_title: title!.want.title.trim(), ...(title!.want.description != null ? { fix_text: { description: title!.want.description, features: title!.want.features } } : {}), ...(title!.want.handle ? { fix_handle: title!.want.handle } : {}) }, askPage(it.store, title!.changes))}>{busy ? "Working…" : "Approve: change all"}</Button>
    ) : f.key === "pause" ? (
      <span className="flex flex-wrap gap-1.5">
        {vars.length > 0 && <Button size="sm" variant="primary" disabled={busy} onClick={() => go("approved", { fix_scope: "variants" }, `Mark as sold out in Shopify now?\n\n${where}\n${vars.map((v) => `- ${v}`).join("\n")}\n\nThe rest of the product stays on sale. "Put back online" undoes it.`)}>{busy ? "Working…" : `Offline: only ${vars.join(", ")}`}</Button>}
        <Button size="sm" variant={vars.length ? "secondary" : "primary"} disabled={busy} onClick={() => go("approved", { fix_scope: "product" }, `Set the whole product to draft in Shopify now?\n\n${where}\n\nIt leaves the store and the feed until you click "Put back online".`)}>{busy ? "Working…" : "Offline: whole product"}</Button>
      </span>
    ) : size ? (
      <Button size="sm" variant="primary" disabled={busy} onClick={() => go("approved", {}, `Mark size ${size} (every colour) as sold out in Shopify now?\n\n${where}\n\n"Put back online" undoes it.`)}>{busy ? "Working…" : `Approve: size ${size} sold out`}</Button>
    ) : chart ? (
      <Button size="sm" variant="primary" disabled={busy || picked < 2 || chart.many.length > 0} title={chart.many.length ? `Pick the row for ${listed(chart.many)} first` : picked < 2 ? "Pick at least 2 sizes" : ""}
        onClick={() => {
          const none = chart.ours.filter((o) => !chart.map[o])
          go("approved", { fix_mapping: Object.fromEntries(chart.ours.map((o) => [o, chart.map[o] || ""])) }, `Put USAdrop's size chart on this product now?\n\n${where}\n\n${chart.ours.filter((o) => chart.map[o]).map((o) => (o === chart.map[o] ? o : `${o} = ${chart.map[o]}`)).join("\n")}${none.length ? `\n\nNot in the chart: ${listed(none)}.${it.order_number ? "" : " USAdrop is asked for " + (none.length > 1 ? "them" : "it") + " on this issue."}` : ""}\n\nThe size buttons stay as they are, and it is no feed change.`)
        }}>
        {busy ? "Working…" : "Approve: use this chart"}
      </Button>
    ) : null
  )

  // Out of stock: the automation did it already, and turns it on again when USAdrop says it's back
  if (!st && f.key === "pause" && it.auto_off) return <Badge tone="green">Turned off by itself on {day(it.auto_off)}</Badge>
  if (!st) return (
    <div className="flex flex-wrap gap-1.5 items-center min-w-[260px]">
      {auto ? applyControls : <Button size="sm" variant="primary" disabled={busy} onClick={() => go("approved")}>Approve (done by hand)</Button>}
      <Button size="sm" variant="danger" disabled={busy} onClick={() => go("rejected")}>Disapprove</Button>
    </div>
  )
  if (st.status === "rejected") return <span className="flex items-center gap-2"><Badge tone="grey">Disapproved</Badge><Button size="sm" disabled={busy} onClick={() => go(null)}>Undo</Button></span>
  if (st.applied) {
    const back = !!(st.applied.undo?.product || st.applied.undo?.variants?.length)
    const page = st.applied.undo?.listing || st.applied.undo?.title
    return (
      <div className="flex flex-col gap-1 items-start">
        {st.applied.left?.length ? <Badge tone="amber">Partly done in Shopify</Badge> : <Badge tone="green">{st.auto ? "Done by itself" : "Done in Shopify"}</Badge>}
        <div className={small} style={{ color: "var(--text-dim)" }}>{st.applied.what} · {new Date(st.applied.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}</div>
{st.applied.left?.length ? <div className={small} style={{ color: "#ff9f0a" }}>Not done: {st.applied.left.join("; ")}</div> : null}
        <Button size="sm" disabled={busy} onClick={() => go(null, {}, page ? `Put the old page back in Shopify?\n\n${where}\n\nEverything this Approve changed goes back. What was changed by hand since then stays. It counts as a feed change.` : back ? `Put it back online in Shopify?\n\n${where}\n${st.applied!.what}` : f.key === "size-chart" ? "Pick other sizes for this chart? The chart on the store stays as it is until you approve again." : "Take the approval back?")}>{busy ? "Working…" : page ? "Put everything back" : back ? "Put back online" : chart ? "Change the match" : "Undo"}</Button>
      </div>
    )
  }
  if (!auto) return <span className="flex items-center gap-2"><Badge tone="amber">Approved: do by hand</Badge><Button size="sm" disabled={busy} onClick={() => go(null)}>Undo</Button></span>
  return (
    <div className="flex flex-col gap-1.5 items-start">
      <Badge tone="amber">Approved, not in Shopify yet</Badge>
      {st.error && <div className={small} style={{ color: "#ff6961" }}>Not done: {st.error}</div>}
      {!st.error && f.key !== TITLE_FIX && <div className={small} style={{ color: "var(--text-dim)" }}>Approved before this was automatic. Pick below to do it now.</div>}
      {applyControls}
      <Button size="sm" disabled={busy} onClick={() => go(null)}>Undo approval</Button>
    </div>
  )
}

function FixRows({ it, fixes, patch }: { it: SupplierIssue; fixes: ProductFix[]; patch: (id: number, b: Record<string, unknown>) => Promise<boolean> }) {
  return (
    <div className="rounded-lg px-3 py-2" style={{ border: "1px solid rgba(255,255,255,0.1)" }}>
      <div className="text-[12px] font-semibold mb-1.5" style={{ color: "var(--text)" }}>Fixes for our product (only you see this)</div>
      {fixes.map((f) => (
        <WithTitle key={f.key} it={it} f={f} st={it.product_fixes?.[f.key]}>{(title, chart) => (
        <div className="flex flex-wrap items-start justify-between gap-3 py-1.5" style={ROW_BORDER}>
          <div className={`text-[12.5px] ${title || chart ? "flex-1 min-w-[240px]" : ""}`}><div style={{ color: "var(--text)" }}>{f.title}</div><div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{f.why}</div>{title && <TitleBox t={title} store={it.store} />}{chart && <ChartBox c={chart} />}</div>
          <FixButtons it={it} f={f} st={it.product_fixes?.[f.key]} patch={patch} title={title} chart={chart} />
        </div>
        )}</WithTitle>
      ))}
    </div>
  )
}
