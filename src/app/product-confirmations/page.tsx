"use client"
import { useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { Panel, Badge, Button, Loading, EmptyState } from "@/components/ui"
import { db } from "@/lib/db-client"

interface Confirmation {
  id: number
  pid: string
  product_title: string
  store: string
  variant: string
  supplier_message: string
  my_reply: string
  status: "pending" | "replied" | "shipped"
  created_at: string
  updated_at: string
}

const STATUS_BADGE: Record<string, { label: string; tone: "red" | "amber" | "green" | "grey" }> = {
  pending: { label: "Needs reply", tone: "red" },
  replied: { label: "Replied", tone: "green" },
  shipped: { label: "Shipped", tone: "grey" },
}

export default function ProductConfirmationsPage() {
  const [items, setItems] = useState<Confirmation[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [filter, setFilter] = useState<"all" | "pending" | "replied" | "shipped">("all")
  const [editingReply, setEditingReply] = useState<number | null>(null)
  const [replyText, setReplyText] = useState("")
  const [form, setForm] = useState({
    pid: "", product_title: "", store: "Walsh & Farley", variant: "", supplier_message: "",
  })
  const [saving, setSaving] = useState(false)

  const load = useCallback(async () => {
    const { data } = await db.from<Confirmation[]>("product_confirmations")
      .select("*")
      .order("created_at", { ascending: false })
      .limit(500)
    setItems(data || [])
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])
  // Deep link from other pages: ?show=pending|replied|shipped
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "pending" || v === "replied" || v === "shipped") setFilter(v)
  }, [])

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    await db.from("product_confirmations").insert({
      pid: form.pid,
      product_title: form.product_title,
      store: form.store,
      variant: form.variant,
      supplier_message: form.supplier_message,
      status: "pending",
      my_reply: "",
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
    setForm({ pid: "", product_title: "", store: "Walsh & Farley", variant: "", supplier_message: "" })
    setShowForm(false)
    setSaving(false)
    load()
  }

  async function handleReply(id: number) {
    await db.from("product_confirmations").update({
      my_reply: replyText,
      status: "replied",
      updated_at: new Date().toISOString(),
    }).eq("id", id)
    setEditingReply(null)
    setReplyText("")
    load()
  }

  async function toggleStatus(item: Confirmation, newStatus: "pending" | "replied" | "shipped") {
    await db.from("product_confirmations").update({
      status: newStatus,
      updated_at: new Date().toISOString(),
    }).eq("id", item.id)
    load()
  }

  async function handleDelete(id: number) {
    if (!window.confirm("Delete this question? This can't be undone.")) return
    await db.from("product_confirmations").delete().eq("id", id)
    load()
  }

  const filtered = filter === "all" ? items : items.filter(i => i.status === filter)
  const counts = {
    all: items.length,
    pending: items.filter(i => i.status === "pending").length,
    replied: items.filter(i => i.status === "replied").length,
    shipped: items.filter(i => i.status === "shipped").length,
  }

  // Click a tile → the list shows exactly those (click again = all)
  const tile = (v: "pending" | "replied" | "shipped") => ({
    sub: filter === v ? "Showing only these · click again for all" : "Click to see only these",
    active: filter === v,
    onClick: () => {
      if (filter === v) setFilter("all")
      else {
        setFilter(v)
        setTimeout(() => document.getElementById("confirmations-list")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
      }
    },
  })

  const INPUT = "w-full px-2.5 py-1.5 rounded-md text-[12.5px] bg-[rgba(255,255,255,0.06)] border border-[rgba(255,255,255,0.1)] focus:border-[rgba(10,132,255,0.5)] outline-none"

  return (
    <PageShell
      title="Product Confirmations"
      breadcrumb="Supply Chain / Product Confirmations"
      description="To-do list: supplier questions (ShipGoods or USAdrop) about a product that need our reply. 1. Add the question. 2. Write down your reply here (it is not sent to the supplier: send it yourself in Slack or email). 3. Mark it shipped."
      stats={[
        { label: "Total", value: String(counts.all), sub: filter === "all" ? undefined : "Click to see all", active: filter === "all", onClick: () => setFilter("all") },
        { label: "Waiting for reply", value: String(counts.pending), color: counts.pending > 0 ? "var(--red)" : "var(--green)", ...tile("pending") },
        { label: "Replied", value: String(counts.replied), color: "var(--green)", ...tile("replied") },
        { label: "Shipped", value: String(counts.shipped), ...tile("shipped") },
      ]}
      actions={
        <Button onClick={() => setShowForm(!showForm)}>
          {showForm ? "Cancel" : "+ Add question"}
        </Button>
      }
    >
      {/* Add form */}
      {showForm && (
        <Panel title="Add a supplier question" className="mb-4">
          <form onSubmit={handleAdd} className="grid grid-cols-1 md:grid-cols-2 gap-std">
            <div>
              <label className="block text-[11.5px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>PID (product ID)</label>
              <input className={INPUT} placeholder="e.g. 15850045145414" value={form.pid} onChange={e => setForm({ ...form, pid: e.target.value })} style={{ color: "var(--text)" }} />
            </div>
            <div>
              <label className="block text-[11.5px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>Store</label>
              <select className={INPUT} value={form.store} onChange={e => setForm({ ...form, store: e.target.value })} style={{ color: "var(--text)" }}>
                <option>Walsh & Farley</option>
                <option>Carter & Collins</option>
                <option>Susan & Allen</option>
                <option>Helen Downey</option>
                <option>Blinky</option>
                <option>Lum&eacute;</option>
              </select>
            </div>
            <div className="md:col-span-2">
              <label className="block text-[11.5px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>Product name</label>
              <input className={INPUT} placeholder="Men's Wool Blend Overcoat..." value={form.product_title} onChange={e => setForm({ ...form, product_title: e.target.value })} required style={{ color: "var(--text)" }} />
            </div>
            <div>
              <label className="block text-[11.5px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>Variant (color / size)</label>
              <input className={INPUT} placeholder="Black / L" value={form.variant} onChange={e => setForm({ ...form, variant: e.target.value })} style={{ color: "var(--text)" }} />
            </div>
            <div>
              <label className="block text-[11.5px] font-medium mb-1" style={{ color: "var(--text-muted)" }}>What the supplier asked</label>
              <input className={INPUT} placeholder="ship / size m / find exact..." value={form.supplier_message} onChange={e => setForm({ ...form, supplier_message: e.target.value })} required style={{ color: "var(--text)" }} />
            </div>
            <div className="md:col-span-2 flex justify-end">
              <Button disabled={saving}>{saving ? "Saving..." : "Add"}</Button>
            </div>
          </form>
        </Panel>
      )}

      {/* Filter tabs */}
      <div id="confirmations-list" className="flex gap-2 mb-4 flex-wrap">
        {(["all", "pending", "replied", "shipped"] as const).map(f => (
          <button
            key={f}
            onClick={() => setFilter(f)}
            className="px-3 py-1.5 rounded-lg text-[12.5px] font-medium transition-colors"
            style={{
              background: filter === f ? "rgba(10,132,255,0.2)" : "rgba(255,255,255,0.05)",
              color: filter === f ? "#cfe6ff" : "var(--text-muted)",
              border: `1px solid ${filter === f ? "rgba(10,132,255,0.4)" : "rgba(255,255,255,0.08)"}`,
            }}
          >
            {f.charAt(0).toUpperCase() + f.slice(1)} ({counts[f]})
          </button>
        ))}
      </div>

      {/* Items list */}
      {loading ? (
        <Loading />
      ) : filtered.length === 0 ? (
        <EmptyState title={filter === "all" ? "No questions yet. Add one with the button above." : `No ${filter} items.`} />
      ) : (
        <div className="space-y-2">
          {filtered.map(item => {
            const badge = STATUS_BADGE[item.status] || STATUS_BADGE.pending
            return (
              <Panel key={item.id} className="!p-0">
                <div className="p-3 md:p-4">
                  {/* Top row: title + badge + actions */}
                  <div className="flex items-start justify-between gap-2 mb-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>
                          {item.product_title}
                        </span>
                        <Badge tone={badge.tone}>{badge.label}</Badge>
                      </div>
                      <div className="flex items-center gap-3 mt-1 text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                        <span>{item.store}</span>
                        {item.pid && <span>PID {item.pid}</span>}
                        {item.variant && <span>{item.variant}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {item.status === "pending" && (
                        <button
                          onClick={() => { setEditingReply(editingReply === item.id ? null : item.id); setReplyText(item.my_reply || "") }}
                          className="px-2 py-1 rounded text-[11.5px] font-medium"
                          style={{ background: "rgba(10,132,255,0.15)", color: "#cfe6ff", border: "1px solid rgba(10,132,255,0.3)" }}
                        >
                          Write down reply
                        </button>
                      )}
                      {item.status === "replied" && (
                        <button
                          onClick={() => toggleStatus(item, "shipped")}
                          className="px-2 py-1 rounded text-[11.5px] font-medium"
                          style={{ background: "rgba(48,209,88,0.12)", color: "var(--green)", border: "1px solid rgba(48,209,88,0.3)" }}
                        >
                          Mark shipped
                        </button>
                      )}
                      {item.status !== "pending" && (
                        <button
                          onClick={() => toggleStatus(item, "pending")}
                          className="px-2 py-1 rounded text-[11.5px] font-medium"
                          style={{ background: "rgba(255,255,255,0.05)", color: "var(--text-muted)", border: "1px solid rgba(255,255,255,0.08)" }}
                        >
                          Reopen
                        </button>
                      )}
                      <button
                        onClick={() => handleDelete(item.id)}
                        className="px-2 py-1 rounded text-[11.5px]"
                        style={{ color: "var(--text-dim)" }}
                        title="Delete"
                      >
                        ✕
                      </button>
                    </div>
                  </div>

                  {/* Supplier message */}
                  <div
                    className="rounded-lg px-3 py-2 text-[12.5px]"
                    style={{ background: "rgba(255,159,10,0.08)", border: "1px solid rgba(255,159,10,0.2)", color: "var(--orange)" }}
                  >
                    <span className="font-semibold text-[11.5px]" style={{ color: "var(--text-dim)" }}>Supplier: </span>
                    {item.supplier_message}
                  </div>

                  {/* My reply (if exists) */}
                  {item.my_reply && item.status !== "pending" && (
                    <div
                      className="rounded-lg px-3 py-2 mt-2 text-[12.5px]"
                      style={{ background: "rgba(48,209,88,0.08)", border: "1px solid rgba(48,209,88,0.2)", color: "var(--green)" }}
                    >
                      <span className="font-semibold text-[11.5px]" style={{ color: "var(--text-dim)" }}>My reply: </span>
                      {item.my_reply}
                    </div>
                  )}

                  {/* Reply input */}
                  {editingReply === item.id && (
                    <div className="mt-2 flex gap-2">
                      <input
                        className={`${INPUT} flex-1`}
                        placeholder="Your reply (saved here only, not sent to the supplier)…"
                        value={replyText}
                        onChange={e => setReplyText(e.target.value)}
                        onKeyDown={e => { if (e.key === "Enter" && replyText.trim()) handleReply(item.id) }}
                        autoFocus
                        style={{ color: "var(--text)" }}
                      />
                      <button
                        onClick={() => handleReply(item.id)}
                        disabled={!replyText.trim()}
                        className="px-3 py-1.5 rounded text-[11.5px] font-medium"
                        style={{ background: "rgba(10,132,255,0.2)", color: "#cfe6ff", border: "1px solid rgba(10,132,255,0.3)", opacity: replyText.trim() ? 1 : 0.4 }}
                      >
                        Save reply (not sent)
                      </button>
                    </div>
                  )}
                </div>
              </Panel>
            )
          })}
        </div>
      )}
    </PageShell>
  )
}
