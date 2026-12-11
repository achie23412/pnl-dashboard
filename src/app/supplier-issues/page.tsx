"use client"
// USAdrop Issues (Supply Chain): order and supplier problems (colour difference, other style, size…) that USAdrop
// used to put in a Google Sheet. Coach Kevin (11 Dec 2026): a separate tab in the dashboard where they click
// store + item, add their photos, and where you talk the issue through. USAdrop logs in with its own supplier
// login (SUPPLIER_USER / SUPPLIER_PASS) and sees only this page. Keano approves or rejects an alternative and
// closes the issue. Data: supplier_issues table + private "supplier-issues" photo bucket (supabase/supplier-issues.sql).
import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { PageShell } from "@/components/PageShell"
import { PillSelect, FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState } from "@/components/ui"
import { STORE_COLORS } from "@/lib/constants"
import { ISSUE_STORES, PROBLEMS, type SupplierIssue, type IssueStatus } from "@/lib/supplier-issues"

type Product = { id: string; title: string; image: string | null; variants: string[] }

const STATUS: Record<IssueStatus, { label: string; tone: "red" | "amber" | "green" | "grey" | "blue" }> = {
  waiting_owner: { label: "Waiting on Keano", tone: "amber" },
  waiting_supplier: { label: "Waiting on USAdrop", tone: "blue" },
  resolved: { label: "Resolved", tone: "grey" },
}
const DECISION: Record<string, { label: string; tone: "green" | "red" | "grey" }> = {
  approved: { label: "Alternative approved", tone: "green" },
  rejected: { label: "Alternative rejected", tone: "red" },
  pending: { label: "No decision yet", tone: "grey" },
}
const input = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })

export default function SupplierIssuesPage() {
  const [issues, setIssues] = useState<SupplierIssue[]>([])
  const [role, setRole] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [show, setShow] = useState<"open" | "resolved" | "all">("open")
  const [fStore, setFStore] = useState("")
  const [adding, setAdding] = useState(false)
  const isOwner = role === "owner"
  const me = role === "supplier" ? "USAdrop" : "Keano"

  const load = useCallback(async () => {
    const r = await fetch("/api/supplier-issues", { cache: "no-store" })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) setError(j.error || `Loading failed (${r.status})`)
    else { setIssues(j.issues || []); setRole(j.role || null); setError(null) }
    setLoading(false)
  }, [])
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t) }, [load])

  const replace = (it: SupplierIssue) => setIssues((xs) => xs.map((x) => (x.id === it.id ? it : x)))
  const patch = async (id: number, body: Record<string, unknown>) => {
    const r = await fetch("/api/supplier-issues", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, ...body }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok) { window.alert(j.error || `Saving failed (${r.status})`); return false }
    replace(j.issue)
    return true
  }

  const count = (s: IssueStatus) => issues.filter((i) => i.status === s).length
  const visible = issues.filter((i) => (show === "all" ? true : show === "resolved" ? i.status === "resolved" : i.status !== "resolved") && (!fStore || i.store === fStore))
  // The side that has to act sees its issues first
  const mine: IssueStatus = isOwner ? "waiting_owner" : "waiting_supplier"
  visible.sort((a, b) => (a.status === mine ? 0 : 1) - (b.status === mine ? 0 : 1) || b.updated_at.localeCompare(a.updated_at))

  return (
    <PageShell
      title="USAdrop Issues"
      breadcrumb="Supply Chain → USAdrop Issues"
      description="Order and supplier problems from USAdrop (colour difference, other style, size…). USAdrop picks the store and product, adds photos and an alternative link; Keano approves or rejects it here. Replaces the shared Google Sheet."
      stats={[
        { label: "Waiting on Keano", value: loading ? "—" : String(count("waiting_owner")), color: count("waiting_owner") ? "var(--amber, #f0a35e)" : undefined, sub: "USAdrop asked something" },
        { label: "Waiting on USAdrop", value: loading ? "—" : String(count("waiting_supplier")), sub: "Keano answered or decided" },
        { label: "Resolved", value: loading ? "—" : String(count("resolved")), sub: "Closed issues", onClick: () => setShow("resolved"), active: show === "resolved" },
      ]}
      actions={role === "owner" || role === "supplier" ? <Button variant="primary" onClick={() => setAdding((v) => !v)}>{adding ? "Close" : "New issue"}</Button> : undefined}
    >
      {error && <Notice tone="error">{error}</Notice>}
      {adding && <NewIssue onDone={(it) => { setIssues((xs) => [it, ...xs]); setAdding(false) }} />}

      <FilterBar>
        <PillSelect label="Show" value={show} onChange={(v) => setShow(v as typeof show)} options={[{ value: "open", label: "Open" }, { value: "resolved", label: "Resolved" }, { value: "all", label: "All" }]} />
        <PillSelect label="Store" value={fStore || "all"} onChange={(v) => setFStore(v === "all" ? "" : v)} options={[{ value: "all", label: "All stores" }, ...ISSUE_STORES.map((s) => ({ value: s, count: issues.filter((i) => i.store === s && i.status !== "resolved").length }))]} />
      </FilterBar>

      {loading ? <Loading /> : !visible.length ? (
        <EmptyState title={show === "resolved" ? "No resolved issues yet" : "No open issues"}>{show === "open" ? "New problems from USAdrop show up here." : null}</EmptyState>
      ) : (
        <div className="flex flex-col gap-3">
          {visible.map((it) => <IssueCard key={it.id} it={it} me={me} isOwner={isOwner} canEdit={role === "owner" || role === "supplier"} patch={patch} replace={replace} />)}
        </div>
      )}
    </PageShell>
  )
}

// Store → product (from the live store, with photo) → variant, then the problem
function NewIssue({ onDone }: { onDone: (it: SupplierIssue) => void }) {
  const [store, setStore] = useState<string>(ISSUE_STORES[0])
  const [products, setProducts] = useState<Product[]>([])
  const [pLoading, setPLoading] = useState(false)
  const [pid, setPid] = useState("")
  const [variant, setVariant] = useState("")
  const [order, setOrder] = useState("")
  const [problem, setProblem] = useState<string>(PROBLEMS[0])
  const [details, setDetails] = useState("")
  const [alt, setAlt] = useState("")
  const [files, setFiles] = useState<File[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    setPid(""); setVariant(""); setProducts([]); setPLoading(true)
    fetch(`/api/supplier-issues/products?store=${encodeURIComponent(store)}`).then((r) => r.json()).then((j) => setProducts(j.products || [])).catch(() => setProducts([])).finally(() => setPLoading(false))
  }, [store])
  const product = useMemo(() => products.find((p) => p.id === pid) || null, [products, pid])

  const save = async () => {
    if (!product) { setErr("Pick a product"); return }
    setErr(null); setBusy("Saving…")
    try {
      const r = await fetch("/api/supplier-issues", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store, product_name: product.title, product_id: product.id, variant, order_number: order, problem, details, alt_link: alt }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) { setErr(j.error || `Saving failed (${r.status})`); return }
      let it: SupplierIssue = j.issue
      for (let i = 0; i < files.length; i++) {
        setBusy(`Uploading photo ${i + 1} of ${files.length}…`)
        const fd = new FormData(); fd.append("id", String(it.id)); fd.append("file", files[i])
        const u = await fetch("/api/supplier-issues/photo", { method: "POST", body: fd })
        const uj = await u.json().catch(() => ({}))
        if (u.ok) it = uj.issue
        else setErr(`${files[i].name}: ${uj.error || "upload failed"}`)
      }
      onDone(it)
    } finally { setBusy(null) }
  }

  return (
    <Panel title="New issue" sub="Pick the store and the product, add photos of what arrives from the factory, and an alternative link if there is one.">
      <div className="grid gap-3 md:grid-cols-2">
        <label className="text-[12px]" style={{ color: "var(--text-dim)" }}>Store
          <div className="mt-1"><PillSelect fullWidth value={store} onChange={setStore} options={[...ISSUE_STORES]} /></div>
        </label>
        <label className="text-[12px]" style={{ color: "var(--text-dim)" }}>Product {pLoading && "(loading…)"}
          <div className="mt-1"><PillSelect fullWidth value={pid} onChange={(v) => { setPid(v); setVariant("") }} placeholder={pLoading ? "loading…" : "search a product…"} options={products.map((p) => ({ value: p.id, label: p.title }))} /></div>
        </label>
        {product && (
          <div className="md:col-span-2 flex items-center gap-3">
            {product.image && <img src={`${product.image}${product.image.includes("?") ? "&" : "?"}width=120`} alt="" className="w-14 h-14 rounded-lg object-cover" />}
            <div className="text-[13px]" style={{ color: "var(--text)" }}>{product.title}</div>
          </div>
        )}
        <label className="text-[12px]" style={{ color: "var(--text-dim)" }}>Variant
          <div className="mt-1">{product && product.variants.length
            ? <PillSelect fullWidth value={variant} onChange={setVariant} placeholder="colour / size…" options={product.variants} />
            : <input value={variant} onChange={(e) => setVariant(e.target.value)} placeholder="e.g. Grey / L" className="w-full px-3 py-2 rounded-lg text-[13px]" style={input} />}</div>
        </label>
        <label className="text-[12px]" style={{ color: "var(--text-dim)" }}>Order affected
          <input value={order} onChange={(e) => setOrder(e.target.value)} placeholder="e.g. #1133" className="mt-1 w-full px-3 py-2 rounded-lg text-[13px]" style={input} />
        </label>
        <label className="text-[12px]" style={{ color: "var(--text-dim)" }}>Problem
          <div className="mt-1"><PillSelect fullWidth value={problem} onChange={setProblem} options={[...PROBLEMS]} /></div>
        </label>
        <label className="text-[12px]" style={{ color: "var(--text-dim)" }}>1688 link for the alternative (optional)
          <input value={alt} onChange={(e) => setAlt(e.target.value)} placeholder="https://detail.1688.com/offer/…" className="mt-1 w-full px-3 py-2 rounded-lg text-[13px]" style={input} />
        </label>
        <label className="md:col-span-2 text-[12px]" style={{ color: "var(--text-dim)" }}>What is wrong
          <textarea value={details} onChange={(e) => setDetails(e.target.value)} rows={3} placeholder="e.g. The grey from the factory is lighter than the photo on the site." className="mt-1 w-full px-3 py-2 rounded-lg text-[13px]" style={input} />
        </label>
        <label className="md:col-span-2 text-[12px]" style={{ color: "var(--text-dim)" }}>Photos (max 4 MB each)
          <input type="file" accept="image/*" multiple onChange={(e) => setFiles(Array.from(e.target.files || []).slice(0, 8))} className="mt-1 block text-[12.5px]" />
          {files.length > 0 && <span className="ml-1">{files.length} photo{files.length === 1 ? "" : "s"} picked</span>}
        </label>
      </div>
      {err && <div className="mt-3"><Notice tone="error">{err}</Notice></div>}
      <div className="mt-4 flex gap-2"><Button variant="primary" disabled={!!busy || !product} onClick={save}>{busy || "Add issue"}</Button></div>
    </Panel>
  )
}

function IssueCard({ it, me, isOwner, canEdit, patch, replace }: { it: SupplierIssue; me: string; isOwner: boolean; canEdit: boolean; patch: (id: number, b: Record<string, unknown>) => Promise<boolean>; replace: (it: SupplierIssue) => void }) {
  const [msg, setMsg] = useState("")
  const [busy, setBusy] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const st = STATUS[it.status]
  const dec = DECISION[it.decision] || DECISION.pending
  const send = async (body: Record<string, unknown>) => { setBusy(true); const ok = await patch(it.id, body); setBusy(false); return ok }
  const upload = async (list: FileList | null) => {
    if (!list?.length) return
    setBusy(true)
    for (const f of Array.from(list).slice(0, 8)) {
      const fd = new FormData(); fd.append("id", String(it.id)); fd.append("file", f)
      const r = await fetch("/api/supplier-issues/photo", { method: "POST", body: fd })
      const j = await r.json().catch(() => ({}))
      if (r.ok) replace(j.issue); else window.alert(`${f.name}: ${j.error || "upload failed"}`)
    }
    setBusy(false)
  }
  const removePhoto = async (path: string) => {
    if (!window.confirm("Remove this photo?")) return
    const r = await fetch(`/api/supplier-issues/photo?id=${it.id}&path=${encodeURIComponent(path)}`, { method: "DELETE" })
    const j = await r.json().catch(() => ({}))
    if (r.ok && j.issue) replace(j.issue)
  }

  return (
    <div className="glass rounded-2xl card-pad">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-[12px]" style={{ color: "var(--text-dim)" }}>
            <span className="inline-block w-2 h-2 rounded-full" style={{ background: STORE_COLORS[it.store] || "#888" }} />
            <span>{it.store}</span>
            {it.order_number && <span>· Order {it.order_number}</span>}
            <span>· added {when(it.created_at)} by {it.created_by || "?"}</span>
          </div>
          <div className="mt-1 text-[14.5px] font-semibold" style={{ color: "var(--text)" }}>{it.product_name}{it.variant ? <span className="font-normal" style={{ color: "var(--text-dim)" }}> · {it.variant}</span> : null}</div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          <Badge tone="amber">{it.problem}</Badge>
          <Badge tone={dec.tone}>{dec.label}</Badge>
          <Badge tone={st.tone}>{st.label}</Badge>
        </div>
      </div>

      {it.alt_link && (
        <div className="mt-2 text-[12.5px]">Alternative: <a href={it.alt_link} target="_blank" rel="noopener noreferrer" className="underline" style={{ color: "#64b5ff" }}>{it.alt_link.replace(/^https?:\/\//, "").slice(0, 70)}…</a></div>
      )}

      <div className="mt-3 flex flex-wrap gap-2">
        {it.photos.map((p) => (
          <div key={p.path} className="relative">
            <a href={`/api/supplier-issues/photo?path=${encodeURIComponent(p.path)}`} target="_blank" rel="noopener noreferrer" title={`${p.name} · by ${p.by}`}>
              <img src={`/api/supplier-issues/photo?path=${encodeURIComponent(p.path)}`} alt={p.name} className="w-24 h-24 rounded-lg object-cover" style={{ border: "1px solid rgba(255,255,255,0.1)" }} />
            </a>
            {canEdit && <button onClick={() => removePhoto(p.path)} className="absolute top-1 right-1 rounded-full w-5 h-5 text-[11px] leading-5 text-center" style={{ background: "rgba(0,0,0,0.6)", color: "#fff" }} title="Remove photo">×</button>}
          </div>
        ))}
        {canEdit && (
          <>
            <button onClick={() => fileRef.current?.click()} disabled={busy} className="w-24 h-24 rounded-lg text-[12px]" style={{ border: "1px dashed rgba(255,255,255,0.2)", color: "var(--text-dim)" }}>+ Photos</button>
            <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { upload(e.target.files); e.target.value = "" }} />
          </>
        )}
      </div>

      <div className="mt-3 flex flex-col gap-1.5">
        {it.messages.map((m, i) => (
          <div key={i} className="text-[12.5px] rounded-lg px-3 py-2" style={{ background: m.by === "USAdrop" ? "rgba(100,181,255,0.07)" : "rgba(255,255,255,0.04)" }}>
            <span className="font-semibold" style={{ color: "var(--text)" }}>{m.by}</span>
            <span className="ml-2 text-[11px]" style={{ color: "var(--text-dim)" }}>{when(m.at)}</span>
            <div className="mt-0.5 whitespace-pre-wrap" style={{ color: "var(--text)" }}>{m.text}</div>
          </div>
        ))}
      </div>

      {canEdit && (
        <div className="mt-3 flex flex-col gap-2">
          <div className="flex gap-2">
            <input value={msg} onChange={(e) => setMsg(e.target.value)} onKeyDown={async (e) => { if (e.key === "Enter" && msg.trim() && !busy) { if (await send({ message: msg })) setMsg("") } }} placeholder={`Write as ${me}…`} className="flex-1 px-3 py-2 rounded-lg text-[13px]" style={input} />
            <Button size="sm" disabled={busy || !msg.trim()} onClick={async () => { if (await send({ message: msg })) setMsg("") }}>Send</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => { const l = window.prompt("1688 link for the alternative (empty = remove):", it.alt_link || ""); if (l !== null) send({ alt_link: l }) }}>{it.alt_link ? "Change alternative link" : "Add alternative link"}</Button>
            {isOwner && it.decision !== "approved" && <Button size="sm" variant="primary" disabled={busy} onClick={() => send({ decision: "approved" })}>Approve alternative</Button>}
            {isOwner && it.decision !== "rejected" && <Button size="sm" variant="danger" disabled={busy} onClick={() => send({ decision: "rejected" })}>Reject</Button>}
            {isOwner && (it.status === "resolved"
              ? <Button size="sm" disabled={busy} onClick={() => send({ status: "waiting_owner" })}>Reopen</Button>
              : <Button size="sm" disabled={busy} onClick={() => send({ status: "resolved" })}>Mark resolved</Button>)}
          </div>
        </div>
      )}
    </div>
  )
}
