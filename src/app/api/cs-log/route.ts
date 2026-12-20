import { NextResponse } from "next/server"
import { casesNow } from "@/lib/case-run"
import { getServiceClient } from "@/lib/supabase"
import { SHOPIFY_STORES } from "@/lib/constants"
import { REFUND_REASONS } from "@/lib/cs-log"
import { fetchEurRates, toEur } from "@/lib/currency"
import { approvalFor, openDisputes } from "@/lib/refund-control"
import { findOrder } from "@/lib/refund-link"
import { getRole } from "@/lib/auth-role"
import { safeHref } from "@/lib/safe-href"

export const dynamic = "force-dynamic"

// One route for both logs: ?kind=refund (cs_refunds) or ?kind=credit (cs_store_credits).
const TABLE = { refund: "cs_refunds", credit: "cs_store_credits" } as const
type Kind = keyof typeof TABLE

function kindOf(req: Request): Kind | null {
  const k = new URL(req.url).searchParams.get("kind")
  return k === "refund" || k === "credit" ? k : null
}
const setupHint = (msg: string) =>
  /relation .* does not exist|schema cache|permission denied/i.test(msg)
    ? `${msg}. Run supabase/cs-log.sql and supabase/refund-control.sql once in the Supabase SQL editor.`
    : msg
const num = (v: unknown) => (v === "" || v == null || isNaN(Number(v)) ? null : Number(v))
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null)
const CURRENCIES: string[] = ["EUR", "USD", "GBP", "AUD"]

function clean(kind: Kind, b: Record<string, unknown>): { row?: Record<string, unknown>; error?: string } {
  const store = str(b.store)
  if (!store || !SHOPIFY_STORES[store]) return { error: "Pick a store." }
  const reason = str(b.reason)
  if (!reason || !REFUND_REASONS.some((r) => r.value === reason)) return { error: "Pick a reason." }
  // Coach Kevin: every refund says EXACTLY what went wrong, not only the category
  const exact = str(b.reason_note)
  if (!exact || exact.length < (kind === "refund" ? 30 : 10)) return { error: kind === "refund" ? "Explain the issue in your own words (at least 30 characters): which product, what is wrong, proof, what you agreed." : "Write the exact problem (at least a short sentence): what went wrong with which product." }
  const amount = num(b.amount)
  if (amount == null || amount < 0) return { error: "Enter the amount." }
  // Only the shop currencies: an unknown one would be counted as EUR and could slip under the approval limit
  const currency = (str(b.currency) || "EUR").toUpperCase()
  if (!CURRENCIES.includes(currency)) return { error: "Pick EUR, USD, GBP or AUD." }
  const common = {
    store,
    customer_email: str(b.customer_email),
    // Only http(s) links: the Owner clicks this link on the refunds and store credit pages
    conversation_url: safeHref(str(b.conversation_url)) ?? null,
    amount,
    currency,
    percentage: num(b.percentage),
    reason,
    reason_note: str(b.reason_note),
    logged_by: str(b.logged_by),
  }
  if (kind === "refund") {
    const order = str(b.order_number)
    if (!order) return { error: "Enter the order number." }
    const type = b.refund_type === "full" || b.refund_type === "partial" || b.refund_type === "full_after_return" ? b.refund_type : null
    if (!type) return { error: "Pick the refund type." }
    return {
      row: {
        ...common,
        refund_date: str(b.refund_date) || new Date().toISOString().slice(0, 10),
        order_number: order.startsWith("#") ? order : `#${order}`,
        shopify_order_id: str(b.shopify_order_id),
        refund_type: type,
        order_total: num(b.order_total),
        items: Array.isArray(b.items) ? b.items : [],
        threat: b.threat === true,
      },
    }
  }
  const status = b.status === "used" || b.status === "expired" ? b.status : "issued"
  const order = str(b.order_number)
  return {
    row: {
      ...common,
      issue_date: str(b.issue_date) || new Date().toISOString().slice(0, 10),
      order_number: order ? (order.startsWith("#") ? order : `#${order}`) : null,
      code: str(b.code),
      status,
    },
  }
}

export async function GET(req: Request) {
  const kind = kindOf(req)
  if (!kind) return NextResponse.json({ error: "kind must be refund or credit" }, { status: 400 })
  const sp = new URL(req.url).searchParams
  if (kind === "refund" && sp.get("history")) {
    const { data, error } = await getServiceClient().from("cs_refund_history").select("*").eq("refund_id", Number(sp.get("history"))).order("changed_at", { ascending: false })
    if (error) return NextResponse.json({ error: setupHint(error.message) }, { status: 500 })
    return NextResponse.json({ history: data || [] })
  }
  const dateCol = kind === "refund" ? "refund_date" : "issue_date"
  const { data, error } = await getServiceClient().from(TABLE[kind]).select("*").order(dateCol, { ascending: false }).order("id", { ascending: false }).limit(1000)
  if (error) return NextResponse.json({ error: setupHint(error.message) }, { status: 500 })
  return NextResponse.json({ rows: data || [] })
}

export async function POST(req: Request) {
  const kind = kindOf(req)
  if (!kind) return NextResponse.json({ error: "kind must be refund or credit" }, { status: 400 })
  const body = await req.json()
  const { row, error } = clean(kind, body)
  if (error || !row) return NextResponse.json({ error: error || "Bad input." }, { status: 400 })
  const db = getServiceClient()
  if (kind === "refund") {
    // ---- Checks so every logged refund can be verified in Shopify (9 Dec 2026) ----
    // The form answers each "code" with a question and sends the request again with the matching flag.
    const digits = String(row.order_number).replace(/\D/g, "")
    // 1. Every refund is tied to the real Shopify order, also when CS didn't click Find
    const o = await findOrder(String(row.store), digits).catch(() => null)
    if (o) {
      if (row.shopify_order_id && String(row.shopify_order_id) !== o.id) return NextResponse.json({ error: `Order ${row.order_number} in Shopify is not the order you found. Click Find again.` }, { status: 400 })
      row.shopify_order_id = o.id
      if (!(row.items as unknown[]).length) row.items = o.items
      if (row.order_total == null) row.order_total = o.total
      if (!row.customer_email) row.customer_email = o.email
      if (String(row.currency) !== o.currency) row.currency = o.currency // always the shop currency, like Shopify
    } else if (body.no_shopify_order !== true) {
      return NextResponse.json({ code: "order_not_found", error: `Order ${row.order_number} isn't in ${row.store} in Shopify (or it's older than 60 days, which Shopify doesn't show us). Check the store and the order number.` }, { status: 400 })
    }
    // 2. "Cancelled" only before dispatch: an order that shipped needs the real reason
    if (o && row.reason === "cancel_before_dispatch" && o.fulfilled && !o.cancelled) {
      return NextResponse.json({ code: "shipped", error: `Order ${row.order_number} has already shipped (fulfilled in Shopify), so it can't be cancelled before dispatch. Pick the real reason (e.g. Changed mind, or a return), or cancel the shipment first.` }, { status: 400 })
    }
    // 3. Same order logged before? Only log again for a second, extra refund
    const prevQ = db.from("cs_refunds").select("id,refund_date,amount,currency,reason,logged_by,approval_status").eq("store", String(row.store)).neq("approval_status", "rejected")
    const { data: prevRows } = row.shopify_order_id
      ? await prevQ.or(`shopify_order_id.eq.${row.shopify_order_id},order_number.eq.${row.order_number}`)
      : await prevQ.eq("order_number", String(row.order_number))
    const prev = (prevRows || []) as { id: number; refund_date: string; amount: number; currency: string; reason: string; logged_by: string | null }[]
    if (prev.length && body.extra_refund !== true) {
      return NextResponse.json({
        code: "duplicate",
        existing: prev,
        error: `Order ${row.order_number} already has ${prev.length === 1 ? "a refund" : `${prev.length} refunds`} logged: ${prev.map((p) => `${p.refund_date} ${p.currency} ${Number(p.amount).toFixed(2)} (${p.logged_by || "?"})`).join(", ")}.`,
      }, { status: 409 })
    }
    // 4. Never more than the order was worth, all logged refunds together
    const total = o?.total ?? (row.order_total as number | null)
    const before = prev.reduce((a, p) => a + (Number(p.amount) || 0), 0)
    if (total && before + Number(row.amount) > total + 0.01) {
      return NextResponse.json({ error: `Too much: the order total is ${row.currency} ${total.toFixed(2)}${before > 0 ? ` and ${row.currency} ${before.toFixed(2)} is already logged` : ""}. You can log at most ${row.currency} ${Math.max(0, total - before).toFixed(2)}.` }, { status: 400 })
    }
    // Never refund an order with an open bank dispute: the customer would be paid twice.
    if (row.shopify_order_id) {
      const open = await openDisputes(String(row.store), String(row.shopify_order_id))
      if (open.length) {
        return NextResponse.json({ error: `This order has an open bank dispute (${open.map((d) => d.status.toLowerCase().replace(/_/g, " ")).join(", ")}). Never refund it: handle it on Disputes / Chargebacks.` }, { status: 409 })
      }
    }
    if (row.threat) row.refund_type = row.refund_type === "full_after_return" ? "full_after_return" : "full" // threat = refund in full at once
    row.amount_eur = await toEurOn(Number(row.amount), String(row.currency), String(row.refund_date))
    row.approval_status = approvalFor(row.amount_eur as number, !!row.threat)
    row.shopify_status = row.shopify_order_id ? "checking" : "no_order"
  }
  const res = await db.from(TABLE[kind]).insert(row).select("*").single()
  if (res.error) return NextResponse.json({ error: setupHint(res.error.message) }, { status: 500 })
  if (kind === "refund") await history(res.data.id, String(row.logged_by || "") || null, "created", { amount: row.amount, approval: row.approval_status, threat: row.threat })
  // Dashboard → Slack right away: a supplier problem (quality, size, delivery, out of stock) is posted now, not at the next run
  await casesNow("cslog", new URL(req.url).origin, {}).catch(() => null)
  return NextResponse.json({ row: res.data })
}

// PATCH ?kind=credit&id=3 { status: "used" }  (a store credit's status)
// PATCH ?kind=refund&id=3 { action: "approve" | "reject", by }  (Owner only)
// PATCH ?kind=refund&id=3 { action: "edit", by, ...fields }  (every change is kept in cs_refund_history)
export async function PATCH(req: Request) {
  const kind = kindOf(req)
  const id = Number(new URL(req.url).searchParams.get("id"))
  if (!kind || !id) return NextResponse.json({ error: "kind and id required" }, { status: 400 })
  const b = await req.json()
  const db = getServiceClient()
  if (kind === "credit") {
    if (!["issued", "used", "expired"].includes(b.status)) return NextResponse.json({ error: "Bad status." }, { status: 400 })
    const res = await db.from(TABLE.credit).update({ status: b.status }).eq("id", id).select("*").single()
    if (res.error) return NextResponse.json({ error: setupHint(res.error.message) }, { status: 500 })
    return NextResponse.json({ row: res.data })
  }

  const cur = await db.from("cs_refunds").select("*").eq("id", id).single()
  if (cur.error || !cur.data) return NextResponse.json({ error: setupHint(cur.error?.message || "Refund not found") }, { status: 404 })
  // No name typed on the page = the login's role, never "someone" in the history
  const by = str(b.by) || (await getRole().then((r) => (r ? ({ owner: "Owner", coach: "Coach", cs: "CS", supplier: "Supplier" } as Record<string, string>)[r] || r : ""), () => ""))

  if (b.action === "approve" || b.action === "reject") {
    const role = await getRole()
    if (role !== "owner") return NextResponse.json({ error: role ? "Only the Owner can approve or reject refunds." : "Log out and log in again as Owner to approve (your login is from before roles existed)." }, { status: 403 })
    const status = b.action === "approve" ? "approved" : "rejected"
    const res = await db.from("cs_refunds").update({ approval_status: status, approved_by: by || "Owner", approved_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq("id", id).select("*").single()
    if (res.error) return NextResponse.json({ error: setupHint(res.error.message) }, { status: 500 })
    await history(id, by || "Owner", status, { note: str(b.note) })
    return NextResponse.json({ row: res.data })
  }

  // "I refunded it": CS or Owner confirms by hand that the money went back. Shopify stays the main
  // check; this is the proof when Shopify can't be checked, and is flagged when Shopify disagrees.
  if (b.action === "confirm_refund" || b.action === "unconfirm_refund") {
    const on = b.action === "confirm_refund"
    if (on && !by) return NextResponse.json({ error: "Fill in your name first." }, { status: 400 })
    const res = await db.from("cs_refunds")
      .update({ refund_confirmed_by: on ? by : null, refund_confirmed_at: on ? new Date().toISOString() : null, updated_at: new Date().toISOString() })
      .eq("id", id).select("*").single()
    if (res.error) return NextResponse.json({ error: setupHint(res.error.message.includes("refund_confirmed") ? "Run supabase/refund-confirm.sql in Supabase first." : res.error.message) }, { status: 500 })
    await history(id, by || "Owner", on ? "confirmed_refunded" : "unconfirmed_refunded", {})
    return NextResponse.json({ row: res.data })
  }

  if (b.action === "edit") {
    const EDITABLE = ["refund_date", "refund_type", "reason", "reason_note", "percentage", "amount", "conversation_url", "threat", "shopify_order_id"] as const
    const upd: Record<string, unknown> = {}
    const diff: Record<string, { from: unknown; to: unknown }> = {}
    // The order and the products the refund is for (owner, 17 Dec 2026: "select the actual order and what product").
    // A changed order is checked in Shopify: its id, total and email come from Shopify, never from the browser.
    if (typeof b.order_number === "string" && b.order_number.trim()) {
      const want = b.order_number.trim().startsWith("#") ? b.order_number.trim() : `#${b.order_number.trim()}`
      if (want.replace(/\D/g, "") !== String(cur.data.order_number || "").replace(/\D/g, "")) {
        const o = await findOrder(String(cur.data.store), want.replace(/\D/g, "")).catch(() => null)
        if (!o) return NextResponse.json({ error: `Order ${want} isn't in ${cur.data.store} in Shopify. Check the number.` }, { status: 400 })
        for (const [k, v] of [["order_number", o.name], ["shopify_order_id", o.id], ["order_total", o.total], ["customer_email", o.email]] as const) {
          if (String(cur.data[k] ?? "") !== String(v ?? "")) { upd[k] = v; diff[k] = { from: cur.data[k], to: v } }
        }
        delete b.shopify_order_id
      }
    }
    if (Array.isArray(b.items)) {
      const items = (b.items as Record<string, unknown>[]).map((i) => ({
        title: String(i.title || "").slice(0, 300), variant: i.variant ? String(i.variant).slice(0, 200) : null,
        qty: Math.max(1, Math.round(Number(i.qty) || 1)), price: Math.round((Number(i.price) || 0) * 100) / 100,
        product_id: i.product_id ? String(i.product_id) : null, line_item_id: i.line_item_id ? String(i.line_item_id) : null,
      })).filter((i) => i.title)
      if (!items.length) return NextResponse.json({ error: "Tick at least one product." }, { status: 400 })
      if (JSON.stringify(items) !== JSON.stringify(cur.data.items || [])) { upd.items = items; diff.items = { from: cur.data.items, to: items } }
    }
    for (const k of EDITABLE) {
      if (!(k in b)) continue
      let v: unknown = b[k]
      if (k === "amount" || k === "percentage") v = num(v)
      else if (k === "threat") v = v === true
      else if (k === "conversation_url") v = safeHref(str(v)) ?? null
      else v = str(v)
      if (k === "refund_type" && !["full", "partial", "full_after_return"].includes(String(v))) continue
      if (k === "reason" && !REFUND_REASONS.some((r) => r.value === v)) continue
      if (k === "amount" && (v == null || (v as number) < 0)) return NextResponse.json({ error: "Enter the amount." }, { status: 400 })
      const before = cur.data[k]
      if (String(before ?? "") !== String(v ?? "")) {
        upd[k] = v
        diff[k] = { from: before, to: v }
      }
    }
    if (!Object.keys(upd).length) return NextResponse.json({ row: cur.data })
    // The amount itself is never changed here: only its EUR value, at the ECB rate of the (new) refund date
    if ("amount" in upd || "refund_date" in upd) upd.amount_eur = await toEurOn(Number(upd.amount ?? cur.data.amount), String(cur.data.currency), String(upd.refund_date ?? cur.data.refund_date))
    const amountEur = (upd.amount_eur ?? cur.data.amount_eur) as number | null
    const threat = (upd.threat ?? cur.data.threat) as boolean
    // A bigger amount after approval needs a new approval.
    const keep = cur.data.approval_status === "approved" && !("amount" in upd && Number(upd.amount) > Number(cur.data.amount)) ? "approved" : cur.data.approval_status === "rejected" ? "rejected" : null
    upd.approval_status = approvalFor(amountEur, threat, keep)
    if (upd.approval_status !== cur.data.approval_status) diff.approval_status = { from: cur.data.approval_status, to: upd.approval_status }
    upd.updated_at = new Date().toISOString()
    if ("amount" in upd || "shopify_order_id" in upd || "order_number" in upd) upd.shopify_status = "checking"
    const res = await db.from("cs_refunds").update(upd).eq("id", id).select("*").single()
    if (res.error) return NextResponse.json({ error: setupHint(res.error.message) }, { status: 500 })
    await history(id, by, "edited", diff)
    // A checked reason (e.g. an imported refund whose guessed reason CS fixed) is posted to the supplier right away
    if ("reason" in upd || "reason_note" in upd) await casesNow("cslog", new URL(req.url).origin, {}).catch(() => null)
    return NextResponse.json({ row: res.data })
  }
  return NextResponse.json({ error: "Unknown action." }, { status: 400 })
}

// EUR at the ECB rate of the refund date, the same rate P&L uses for that day (audit, 20 Dec 2026: this was the rate of
// the day it was logged, so the 30-day total and the approval tier drifted from P&L)
async function toEurOn(amount: number, currency: string, date: string): Promise<number> {
  if (currency !== "USD" && currency !== "GBP" && currency !== "AUD") return Math.round(amount * 100) / 100
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10)
  const rates = await fetchEurRates(day, day)
  return Math.round(toEur(amount, currency, day, rates) * 100) / 100
}

async function history(refundId: number, by: string | null, action: string, changes: Record<string, unknown>) {
  await getServiceClient().from("cs_refund_history").insert({ refund_id: refundId, changed_by: by, action, changes })
}

export async function DELETE(req: Request) {
  // Deleting a refund also deletes its history (on delete cascade), so only the Owner may do it
  const role = await getRole()
  if (role !== "owner") return NextResponse.json({ error: role ? "Only the Owner can delete a logged refund or store credit." : "Log out and log in again as Owner to delete." }, { status: 403 })
  const kind = kindOf(req)
  const id = Number(new URL(req.url).searchParams.get("id"))
  if (!kind || !id) return NextResponse.json({ error: "kind and id required" }, { status: 400 })
  const res = await getServiceClient().from(TABLE[kind]).delete().eq("id", id)
  if (res.error) return NextResponse.json({ error: setupHint(res.error.message) }, { status: 500 })
  return NextResponse.json({ ok: true })
}
