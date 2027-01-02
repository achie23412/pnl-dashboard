import { NextResponse } from "next/server"
import { casesNow } from "@/lib/case-run"
import { getServiceClient } from "@/lib/supabase"
import { SHOPIFY_STORES, STOPPED_STORES } from "@/lib/constants"
import { REFUND_REASONS, isOurCode, money } from "@/lib/cs-log"
import { makeCode, setCode } from "@/lib/store-credit"
import { eurToSave, fetchEurRates } from "@/lib/currency"
import { approvalFor, openDisputes, openDisputesByNumber, refundedInShopify } from "@/lib/refund-control"
import { findOrder } from "@/lib/refund-link"
import { duplicateText, editedNote, isExtra, tooMuch, withExtra, withoutExtra } from "@/lib/refund-rows"
import { whopAccounts } from "@/lib/whop"
import { selectAll } from "@/lib/opportunity-db"
import { getRole } from "@/lib/auth-role"
import { safeHref } from "@/lib/safe-href"

export const dynamic = "force-dynamic"
export const maxDuration = 60 // making a code asks Shopify a few things in a row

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
  try {
    // Every row: the list stopped at the newest 1,000 without saying so (audit, 22 Dec 2026)
    const rows = await selectAll<Record<string, unknown> & { id: number }>(getServiceClient(), TABLE[kind], "*", undefined, "id")
    rows.sort((a, b) => String(b[dateCol]).localeCompare(String(a[dateCol])) || b.id - a.id)
    return NextResponse.json({ rows })
  } catch (e) {
    return NextResponse.json({ error: setupHint(e instanceof Error ? e.message : String(e)) }, { status: 500 })
  }
}

// "This order got store credit: $80.00 (CREDIT-…)." and what to do with a code that isn't used yet. Expired switches only
// our own codes off in Shopify (store-credit.ts), a code made by hand has to be switched off there.
function creditText(credits: { amount: number; currency: string; code: string | null; status: string }[]): string {
  const unused = credits.filter((c) => c.status === "issued" && c.code)
  const list = (xs: typeof credits) => xs.map((c) => c.code).join(", ")
  const own = unused.filter((c) => isOurCode(c.code)), byHand = unused.filter((c) => !isOurCode(c.code))
  return [
    `This order got store credit: ${credits.map((c) => `${money(Number(c.amount), c.currency)}${c.code ? ` (${c.code})` : ""}`).join(", ")}.`,
    own.length && `Not used yet? Set ${list(own)} to Expired on Store Credit first.`,
    byHand.length && `Not used yet? Switch ${list(byHand)} off in Shopify and set it to Expired on Store Credit first.`,
  ].filter(Boolean).join(" ")
}

// The checks for a new refund and for an edit that raises the amount or changes the order (an edit used to skip them;
// audit, 22 Dec 2026). null = fine. A "code" is a question: the page asks it and sends the request again with the flag.
async function refundProblem(
  r: { id?: number; store: string; order_number: string; shopify_order_id: string | null; amount: number; currency: string; total: number | null },
  need: { duplicate: boolean; amount: boolean; dispute: boolean },
  flags: { extra_refund?: unknown; dispute_checked?: unknown },
): Promise<NextResponse | null> {
  if (need.duplicate || need.amount) {
    // Same order logged before? Only log again for a second, extra refund
    let q = getServiceClient().from("cs_refunds").select("id,refund_date,amount,currency,reason,logged_by,approval_status").eq("store", r.store).neq("approval_status", "rejected")
    if (r.id) q = q.neq("id", r.id)
    const { data, error } = r.shopify_order_id
      ? await q.or(`shopify_order_id.eq.${r.shopify_order_id},order_number.eq.${r.order_number}`)
      : await q.eq("order_number", r.order_number)
    if (error) return NextResponse.json({ error: `Could not check what is already logged on this order (${setupHint(error.message)}). Nothing is saved: try again.` }, { status: 500 })
    const prev = (data || []) as { id: number; refund_date: string; amount: number; currency: string; reason: string; logged_by: string | null }[]
    if (need.duplicate && prev.length && flags.extra_refund !== true) {
      return NextResponse.json({ code: "duplicate", existing: prev, error: duplicateText(r.order_number, prev) }, { status: 409 })
    }
    const over = need.amount ? tooMuch(r.amount, prev, r.total, r.currency) : null
    if (over) return NextResponse.json({ error: over }, { status: 400 })
    if (need.amount) {
      // A store credit is money the customer already got: a refund on top of it gave them both (31 Dec 2026). Only the
      // Owner can go over it, like creditProblem. An unknown order total can't be checked, so it counts as too much.
      const got = await getServiceClient().from("cs_store_credits").select("amount,currency,code,status").eq("store", r.store).eq("order_number", r.order_number).neq("status", "expired")
      if (got.error) return NextResponse.json({ error: `Could not check for store credit on this order (${setupHint(got.error.message)}). Nothing is saved: try again.` }, { status: 500 })
      const credits = (got.data || []) as { amount: number; currency: string; code: string | null; status: string }[]
      const both = !credits.length ? null : r.total ? tooMuch(r.amount, [...prev, ...credits], r.total, r.currency) : "The order total isn't known."
      if (both && (await getRole()) !== "owner") return NextResponse.json({ error: `${both} ${creditText(credits)} Only the Owner can log more.` }, { status: 400 })
    }
  }
  if (need.dispute) {
    // Never refund an order with an open bank dispute: the customer would be paid twice. An order Shopify doesn't give us
    // is looked up by its number. Not checked = a question, never a silent yes (audit, 22 Dec 2026)
    const open = await (r.shopify_order_id ? openDisputes(r.store, r.shopify_order_id) : openDisputesByNumber(r.store, r.order_number.replace(/\D/g, ""))).catch(() => null)
    if (open?.length) {
      return NextResponse.json({ error: `This order has an open bank dispute (${open.map((d) => d.status.toLowerCase().replace(/_/g, " ")).join(", ")}). Never refund it: handle it on Disputes / Chargebacks.` }, { status: 409 })
    }
    if (!open && flags.dispute_checked !== true) {
      return NextResponse.json({ code: "dispute_unknown", error: "Could not check for a bank dispute." }, { status: 409 })
    }
  }
  return null
}

// The checks for a store credit that gets a real code: it is money, so the order has to be real, not credited twice, never
// above what the customer paid, and never during a bank dispute (CS playbook: more than 100% only by the Owner). null = fine.
async function creditProblem(row: Record<string, unknown>, body: Record<string, unknown>): Promise<NextResponse | null> {
  const no = (error: string, status = 400, code?: string) => NextResponse.json({ error, ...(code ? { code } : {}) }, { status })
  const store = String(row.store)
  const digits = String(row.order_number || "").replace(/\D/g, "")
  if (!digits) return no("Enter the order number: the code is made for that order.")
  if (!(Number(row.amount) >= 0.01)) return no("Enter the amount.")
  row.amount = Math.round(Number(row.amount) * 100) / 100
  const o = await findOrder(store, digits).catch((e) => (e instanceof Error ? e : new Error(String(e))))
  if (o instanceof Error) return no(`Could not check order ${row.order_number}: ${o.message}. Nothing is saved: try again in a minute.`, 503)
  if (!o) return no(`Order ${row.order_number} isn't in ${store} in Shopify, or it's older than 60 days (Shopify doesn't show us those). Check the number, or make the code in Shopify and type it in the code field.`)
  Object.assign(row, { order_number: o.name, currency: o.currency, customer_email: row.customer_email || o.email })
  const db = getServiceClient()
  // What Shopify itself paid back counts too: a refund nobody logged is only copied into our log once a day (31 Dec 2026)
  const [credits, refunds, inShopify] = await Promise.all([
    db.from("cs_store_credits").select("issue_date,amount,code,status").eq("store", store).eq("order_number", o.name).neq("status", "expired"),
    db.from("cs_refunds").select("amount").eq("store", store).eq("order_number", o.name).neq("approval_status", "rejected"),
    refundedInShopify(store, o.id).catch(() => null),
  ])
  const bad = credits.error || refunds.error
  if (bad) return no(`Could not check what order ${o.name} already got (${setupHint(bad.message)}). Nothing is saved: try again.`, 500)
  if (!inShopify) return no(`Could not check what Shopify already refunded on order ${o.name}. Nothing is saved: try again in a minute.`, 503)
  const given = (credits.data || []) as { issue_date: string; amount: number; code: string | null }[]
  if (given.length && body.extra_credit !== true) {
    return no(`Order ${o.name} already has store credit: ${given.map((c) => `${c.issue_date} ${money(Number(c.amount), o.currency)}${c.code ? ` (${c.code})` : ""}`).join(", ")}.`, 409, "duplicate")
  }
  // The same refund stands in both, so the higher one counts, never the sum
  const logged = ((refunds.data || []) as { amount: number }[]).reduce((a, r) => a + (Number(r.amount) || 0), 0)
  const paid = inShopify.total + inShopify.pending
  const over = tooMuch(Number(row.amount), [...given, { amount: Math.max(logged, paid) }], o.total, o.currency)
  if (over && (await getRole()) !== "owner") return no(`${over}${paid > logged ? ` Shopify already refunded ${money(paid, o.currency)}.` : ""} Only the Owner can give more.`)
  return refundProblem(
    { store, order_number: o.name, shopify_order_id: o.id, amount: Number(row.amount), currency: o.currency, total: o.total },
    { duplicate: false, amount: false, dispute: true }, body,
  )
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
    const store = String(row.store)
    const o = await findOrder(store, digits).catch((e) => (e instanceof Error ? e : new Error(String(e))))
    // No answer from Shopify is not "this order isn't in Shopify": nothing is saved without the check (audit, 22 Dec
    // 2026). Only a stopped store, whose app can be gone for good, still gets the "log it anyway" question.
    if (o instanceof Error && !STOPPED_STORES[store]) {
      return NextResponse.json({ error: `Could not check order ${row.order_number}: ${o.message}. Nothing is saved: try again in a minute.` }, { status: 503 })
    }
    const found = o instanceof Error ? null : o
    if (found) {
      if (row.shopify_order_id && String(row.shopify_order_id) !== found.id) return NextResponse.json({ error: `Order ${row.order_number} in Shopify is not the order you found. Click Find again.` }, { status: 400 })
      row.shopify_order_id = found.id
      if (!(row.items as unknown[]).length) row.items = found.items
      if (row.order_total == null) row.order_total = found.total
      if (!row.customer_email) row.customer_email = found.email
      if (String(row.currency) !== found.currency) row.currency = found.currency // always the shop currency, like Shopify
    } else if (body.no_shopify_order !== true) {
      const whop = whopAccounts().some((a) => a.label === store) ? " Whop disputes are not checked here: look at Disputes first." : ""
      return NextResponse.json({ code: "order_not_found", error: o instanceof Error
        ? `Order ${row.order_number} can't be checked: ${o.message}.${whop}`
        : `Order ${row.order_number} isn't in ${row.store} in Shopify (or it's older than 60 days, which Shopify doesn't show us). Check the store and the order number.${whop}` }, { status: 400 })
    }
    // 2. "Cancelled" only before dispatch: an order that shipped needs the real reason
    if (found && row.reason === "cancel_before_dispatch" && found.fulfilled && !found.cancelled) {
      return NextResponse.json({ code: "shipped", error: `Order ${row.order_number} has already shipped (fulfilled in Shopify), so it can't be cancelled before dispatch. Pick the real reason (e.g. Changed mind, or a return), or cancel the shipment first.` }, { status: 400 })
    }
    // 3. Not logged twice, never more than the order was worth, never during a bank dispute
    const problem = await refundProblem(
      { store, order_number: found?.name || String(row.order_number), shopify_order_id: row.shopify_order_id ? String(row.shopify_order_id) : null, amount: Number(row.amount), currency: String(row.currency), total: found?.total ?? (row.order_total as number | null) },
      { duplicate: true, amount: true, dispute: true }, body,
    )
    if (problem) return problem
    // CS said "second, extra refund": kept with the row, so the merge never turns it into the first one (audit, 22 Dec 2026)
    if (body.extra_refund === true) row.reason_note = withExtra(row.reason_note as string)
    if (row.threat) row.refund_type = row.refund_type === "full_after_return" ? "full_after_return" : "full" // threat = refund in full at once
    row.amount_eur = await toEurOn(Number(row.amount), String(row.currency), String(row.refund_date))
    row.approval_status = approvalFor(row.amount_eur as number | null, !!row.threat)
    row.shopify_status = row.shopify_order_id ? "checking" : "no_order"
  }
  // No code typed in = the dashboard makes one in Shopify (owner, 28 Dec 2026). Shopify first, so a code on the page always works
  let blocked: string[] | undefined
  if (kind === "credit" && !row.code) {
    const problem = await creditProblem(row, body)
    if (problem) return problem
    try {
      const made = await makeCode(String(row.store), { amount: Number(row.amount), currency: String(row.currency), order: String(row.order_number) })
      row.code = made.code
      blocked = made.blocked
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 502 })
    }
  }
  const res = await db.from(TABLE[kind]).insert(row).select("*").single()
  if (res.error) {
    // Not saved: a code nobody sees must not stay live
    const off = blocked ? await setCode(String(row.store), String(row.code), false).then(() => "", () => ` Code ${row.code} is still live in Shopify: delete it there under Discounts.`) : ""
    return NextResponse.json({ error: setupHint(res.error.message) + off }, { status: 500 })
  }
  if (kind === "refund") await history(res.data.id, String(row.logged_by || "") || null, "created", { amount: row.amount, approval: row.approval_status, threat: row.threat })
  // Dashboard → Slack right away: a supplier problem (quality, size, delivery, out of stock) is posted now, not at the next run
  await casesNow("cslog", new URL(req.url).origin, {}).catch(() => null)
  return NextResponse.json({ row: res.data, ...(blocked ? { blocked } : {}) })
}

// PATCH ?kind=credit&id=3 { status: "used" }  (a store credit's status; Expired switches our own code off in Shopify)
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
    const cur = await db.from(TABLE.credit).select("*").eq("id", id).single()
    if (cur.error || !cur.data) return NextResponse.json({ error: setupHint(cur.error?.message || "Store credit not found") }, { status: 404 })
    if (isOurCode(cur.data.code) && (b.status === "expired") !== (cur.data.status === "expired")) {
      try {
        await setCode(String(cur.data.store), String(cur.data.code), b.status !== "expired")
      } catch (e) {
        return NextResponse.json({ error: `Nothing is changed. ${e instanceof Error ? e.message : String(e)}` }, { status: 502 })
      }
    }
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
    const EDITABLE = ["refund_date", "refund_type", "reason", "percentage", "amount", "conversation_url", "threat", "shopify_order_id"] as const
    const upd: Record<string, unknown> = {}
    const diff: Record<string, { from: unknown; to: unknown }> = {}
    // The order and the products the refund is for (owner, 17 Dec 2026: "select the actual order and what product").
    // A changed order is checked in Shopify: its id, total and email come from Shopify, never from the browser.
    if (typeof b.order_number === "string" && b.order_number.trim()) {
      const want = b.order_number.trim().startsWith("#") ? b.order_number.trim() : `#${b.order_number.trim()}`
      if (want.replace(/\D/g, "") !== String(cur.data.order_number || "").replace(/\D/g, "")) {
        const o = await findOrder(String(cur.data.store), want.replace(/\D/g, "")).catch((e) => (e instanceof Error ? e : new Error(String(e))))
        if (o instanceof Error) return NextResponse.json({ error: `Could not check order ${want}: ${o.message}. Nothing is changed: try again in a minute.` }, { status: 503 })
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
    // A higher amount or another order gets the same checks as a new refund. The order link of the same order number
    // ("Link order to Shopify") on a row that is already marked as an extra refund doesn't ask that again.
    const otherOrder = "shopify_order_id" in upd || "order_number" in upd
    const ownExtra = isExtra(cur.data) && !("order_number" in upd)
    if (otherOrder || Number(upd.amount) > Number(cur.data.amount)) {
      const problem = await refundProblem(
        {
          id, store: String(cur.data.store), order_number: String(upd.order_number ?? cur.data.order_number), shopify_order_id: str(upd.shopify_order_id ?? cur.data.shopify_order_id),
          amount: Number(upd.amount ?? cur.data.amount), currency: String(cur.data.currency), total: num(upd.order_total ?? cur.data.order_total),
        },
        { duplicate: otherOrder && !ownExtra, amount: true, dispute: true }, b,
      )
      if (problem) return problem
    }
    // The note keeps its marks (the import finds its own rows by them), and loses "reason guessed" once a person changed
    // the reason or the note. Another order: an extra refund there or not, as just answered (refund-rows.ts)
    let note = editedNote(cur.data.reason_note, "reason_note" in b ? str(b.reason_note) : undefined, "reason" in upd)
    if ("order_number" in upd) note = withoutExtra(note)
    if (otherOrder && b.extra_refund === true) note = withExtra(note)
    if ((note ?? "") !== (cur.data.reason_note ?? "")) { upd.reason_note = note; diff.reason_note = { from: cur.data.reason_note, to: note } }
    if (!Object.keys(upd).length) return NextResponse.json({ row: cur.data })
    // The amount itself is never changed here: only its EUR value, at the ECB rate of the (new) refund date
    if ("amount" in upd || "refund_date" in upd) upd.amount_eur = await toEurOn(Number(upd.amount ?? cur.data.amount), String(cur.data.currency), String(upd.refund_date ?? cur.data.refund_date))
    const amountEur = ("amount_eur" in upd ? upd.amount_eur : cur.data.amount_eur) as number | null // not known yet stays so, never the old amount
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
// the day it was logged, so the 30-day total and the approval tier drifted from P&L). null = the ECB rates couldn't be
// read: the refund is saved without a euro amount, and the next refund import fills it in (fillOpenEuros)
async function toEurOn(amount: number, currency: string, date: string): Promise<number | null> {
  if (currency === "EUR") return Math.round(amount * 100) / 100
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : new Date().toISOString().slice(0, 10)
  return eurToSave(amount, currency, day, await fetchEurRates(day, day))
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
  if (kind === "credit") {
    // A deleted credit's code stops working too
    const cur = await getServiceClient().from(TABLE.credit).select("store,code").eq("id", id).single()
    if (cur.error || !cur.data) return NextResponse.json({ error: setupHint(cur.error?.message || "Store credit not found") }, { status: 404 })
    if (isOurCode(cur.data.code)) {
      try {
        await setCode(String(cur.data.store), String(cur.data.code), false)
      } catch (e) {
        return NextResponse.json({ error: `Not deleted. ${e instanceof Error ? e.message : String(e)}` }, { status: 502 })
      }
    }
  }
  const res = await getServiceClient().from(TABLE[kind]).delete().eq("id", id)
  if (res.error) return NextResponse.json({ error: setupHint(res.error.message) }, { status: 500 })
  return NextResponse.json({ ok: true })
}
