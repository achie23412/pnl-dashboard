"use client"
// One line under the page header on supplier / COGS pages: which Google stores USAdrop fulfils now,
// from which order (Store Settings → "Supplier: switch to USAdrop"). Hidden while nothing has switched.
//   kind "shipgoods-only": the page only has ShipGoods data, so newer orders of those stores aren't on it
//   kind "cogs": COGS of those orders come from the USAdrop quote sheet (store average until a quote exists)
//   kind "usadrop-included": the page counts those orders too (from Shopify, costed like the P&L)
import { useEffect, useState } from "react"
import Link from "next/link"

type Row = { store: string; usadrop_from_order?: string | null; usadrop_from_date?: string | null }
let cache: Promise<Row[]> | null = null
const load = () => (cache ||= fetch("/api/store-settings").then((r) => r.json()).then((j) => (j.rows || []) as Row[]).catch(() => { cache = null; return [] }))
const nice = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })

export type UsadropNoteKind = "shipgoods-only" | "cogs" | "usadrop-included"
export function UsadropNote({ kind }: { kind: UsadropNoteKind }) {
  const [rows, setRows] = useState<Row[] | null>(null)
  useEffect(() => { load().then(setRows) }, [])
  const on = (rows || []).filter((r) => r.usadrop_from_order)
  if (!on.length) return null
  const list = on.map((r) => (r.usadrop_from_date === "2000-01-01" ? `${r.store}: all orders` : `${r.store} from ${r.usadrop_from_order}${r.usadrop_from_date ? ` (${nice(r.usadrop_from_date)})` : ""}`)).join(" · ")
  return (
    <div className="mb-4 max-w-4xl rounded-xl px-3 py-2 text-[12px] leading-relaxed" style={{ background: "rgba(10,132,255,0.08)", border: "1px solid rgba(10,132,255,0.25)", color: "var(--text-dim)" }}>
      <span className="font-semibold" style={{ color: "var(--text)" }}>USAdrop fulfils: </span>{list}.{" "}
      {kind === "shipgoods-only"
        ? <>This list is ShipGoods data, so those stores&apos; newer orders aren&apos;t in it. Their USAdrop invoices and the check against the USAdrop quote are on <Link href="/cogs-invoices" className="underline" style={{ color: "var(--accent)" }}>COGS Invoices</Link> (upload the daily invoice Excel there).</>
        : kind === "usadrop-included"
          ? "Those orders are counted here too, from Shopify. Their cost = the USAdrop invoice amount, else USAdrop price × quantity. No estimates: an item without a USAdrop price counts $0 until USAdrop quotes or bills it. Older orders use ShipGoods data."
          : "COGS for those orders = the USAdrop invoice amount, else USAdrop price × quantity. No estimates: an item without a USAdrop price counts $0 until USAdrop quotes or bills it (list: Product Actions → Numbers → USAdrop invoices). Older orders keep ShipGoods costs."}{" "}
      <Link href="/store-settings" className="underline" style={{ color: "var(--accent)" }}>Change</Link>
    </div>
  )
}
