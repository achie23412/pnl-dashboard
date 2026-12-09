"use client"
// Small "↩ refund" link next to an order number on any page (Order Issues, Shipments, Fulfillment Risks,
// Disputes, Inbox Queue…). Comes straight from the refund log (/api/cs-log), with its Shopify status:
// ✓ refunded · ⏳ pending / verifying · ✗ still to refund. Click → the Refunds page filtered to that order.
// The log is loaded once per page view and shared by every badge.
import { useEffect, useState } from "react"
import { money, type CsRefund } from "@/lib/cs-log"

let pending: Promise<CsRefund[]> | null = null
const load = () =>
  (pending ??= fetch("/api/cs-log?kind=refund", { cache: "no-store" })
    .then((r) => r.json())
    .then((j) => ((j.rows || []) as CsRefund[]).filter((r) => r.approval_status !== "rejected"))
    .catch(() => {
      pending = null
      return [] as CsRefund[]
    }))

const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")

export function useOrderRefunds() {
  const [rows, setRows] = useState<CsRefund[]>([])
  useEffect(() => {
    let live = true
    load().then((r) => live && setRows(r))
    return () => {
      live = false
    }
  }, [])
  return (store: string | null | undefined, order: string | null | undefined) =>
    rows.filter((r) => (!store || r.store === store) && !!digits(order) && digits(r.order_number) === digits(order))
}

export function OrderRefundBadge({ store, order }: { store?: string | null; order?: string | null }) {
  const find = useOrderRefunds()
  const list = find(store, order)
  if (!list.length) return null
  const total = list.reduce((a, r) => a + (Number(r.amount) || 0), 0)
  const st = list.map((r) => r.shopify_status)
  const state = st.every((s) => s === "refunded")
    ? { icon: "✓", color: "var(--green)", text: "refunded in Shopify" }
    : st.some((s) => s === "pending") || list.some((r) => r.refund_confirmed_by)
      ? { icon: "⏳", color: "#ff9f0a", text: "refund pending / being verified" }
      : st.some((s) => s === "not_refunded" || s === "partial")
        ? { icon: "✗", color: "var(--red)", text: "still to refund" }
        : { icon: "…", color: "var(--text-dim)", text: "being checked in Shopify" }
  const q = new URLSearchParams({ order: `#${digits(order)}` })
  if (store) q.set("store", store)
  return (
    <a
      href={`/refunds?${q.toString()}`}
      onClick={(e) => e.stopPropagation()}
      title={`${list.length} refund${list.length !== 1 ? "s" : ""} logged · ${money(total, list[0].currency)} · ${state.text}. Click to open.`}
      className="inline-flex items-center gap-0.5 ml-1.5 px-1 rounded text-[10.5px] whitespace-nowrap align-middle hover:underline"
      style={{ background: "rgba(118,118,128,0.18)", color: state.color }}
    >
      ↩ {money(total, list[0].currency)} {state.icon}
    </a>
  )
}
