// USAdrop Issues (replaces the shared Google Sheet). Owner and supplier (USAdrop login) both use it:
//  GET                      → all issues, newest first
//  POST   { store, product_name, product_id?, variant?, order_number?, problem, details?, alt_link? } → new issue
//  PATCH  { id, message? , details?, alt_link?, order_number?, variant?, problem?, decision?, status?, supplier_done? }
// The supplier can add issues, messages, details and the 1688 link; only the owner decides (approve / reject)
// and closes an issue. Who wrote what comes from the login, not from the request.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { casesNow } from "@/lib/case-run"
import { ISSUE_STORES, PROBLEMS, SETUP_HINT, autoFix, type FixState, type IssueMessage, type SupplierIssue, OOS_TEXT, isOrderOos, hasSimilar } from "@/lib/supplier-issues"
import { applyFix, undoFix } from "@/lib/issue-fix-apply"
import { offByIssue } from "@/lib/stock-memory"

export const dynamic = "force-dynamic"
export const maxDuration = 60 // an approved fix is applied in Shopify (and a size chart read) in the same call

const who = (role: string | null) => (role === "supplier" ? "USAdrop" : "Keano")
const clean = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "")
const linkOk = (v: string) => !v || /^https?:\/\//i.test(v)
const err = (e: { message: string }) => NextResponse.json({ error: /supplier_issues/.test(e.message) && /exist|schema cache/.test(e.message) ? SETUP_HINT : e.message }, { status: 500 })

export async function GET(req: NextRequest) {
  const role = await getRole()
  // ?count=1: only how many wait on this login (menu badge)
  if (req.nextUrl.searchParams.get("count")) {
    const status = role === "supplier" ? "waiting_supplier" : "waiting_owner"
    const { count } = await getServiceClient().from("supplier_issues").select("id", { count: "exact", head: true }).eq("status", status)
    return NextResponse.json({ waiting: count || 0 })
  }
  const { data, error } = await getServiceClient().from("supplier_issues").select("*").order("created_at", { ascending: false }).limit(500)
  if (error) return err(error)
  const issues = data as SupplierIssue[]
  // Turned off by itself already: Keano doesn't have to decide that any more. Not readable = the page works as before
  const off = role === "owner" ? await offByIssue(issues).catch(() => ({} as Record<number, string>)) : {}
  return NextResponse.json({ issues: issues.map((i) => (off[i.id] ? { ...i, auto_off: off[i.id] } : i)), role })
}

export async function POST(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "supplier") return NextResponse.json({ error: "Only the owner or USAdrop can add issues" }, { status: 403 })
  const b = await req.json().catch(() => ({}))
  const store = clean(b.store, 60), product_name = clean(b.product_name, 300), problem = clean(b.problem, 60)
  if (!(ISSUE_STORES as readonly string[]).includes(store)) return NextResponse.json({ error: "Pick a store" }, { status: 400 })
  if (!product_name) return NextResponse.json({ error: "Pick a product" }, { status: 400 })
  if (!(PROBLEMS as readonly string[]).includes(problem)) return NextResponse.json({ error: "Pick the problem" }, { status: 400 })
  const alt_link = clean(b.alt_link, 1000)
  if (!linkOk(alt_link)) return NextResponse.json({ error: "The alternative link must start with http" }, { status: 400 })
  const by = who(role)
  const details = clean(b.details)
  // Out of stock (agreed 17 Dec 2026): say which colour/size, so only that variant goes offline and the customer
  // gets the right email. "all" = the whole product.
  if (problem === "Out of stock" && !clean(b.variant, 200)) return NextResponse.json({ error: "Out of stock: tick the colour/size that is out of stock (or write \"all\" if the whole product is out of stock)" }, { status: 400 })
  const now = new Date().toISOString()
  const { data, error } = await getServiceClient().from("supplier_issues").insert({
    store, product_name, problem, alt_link: alt_link || null, details: details || null,
    product_id: clean(b.product_id, 40) || null, variant: clean(b.variant, 200) || null, order_number: clean(b.order_number, 60) || null,
    created_by: by, status: role === "supplier" ? "waiting_owner" : "waiting_supplier",
    messages: details ? [{ by, text: details, at: now }] : [],
  }).select("*").single()
  if (error) return err(error)
  // Dashboard → Slack right away: the new issue gets its case now (only this issue)
  await casesNow("issues", req.nextUrl.origin, {}, (data as { id: number }).id).catch(() => null)
  return NextResponse.json({ issue: data })
}

export async function PATCH(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "supplier") return NextResponse.json({ error: "Only the owner or USAdrop can change issues" }, { status: 403 })
  const b = await req.json().catch(() => ({}))
  const id = Number(b.id)
  if (!id) return NextResponse.json({ error: "No issue" }, { status: 400 })
  const db = getServiceClient()
  const cur = await db.from("supplier_issues").select("*").eq("id", id).single()
  if (cur.error || !cur.data) return err(cur.error || { message: "Issue not found" })
  const issue = cur.data as SupplierIssue
  const by = who(role)
  const now = new Date().toISOString()
  const patch: Record<string, unknown> = { updated_at: now }
  const notes: string[] = []
  if (typeof b.alt_link === "string") {
    const l = clean(b.alt_link, 1000)
    if (!linkOk(l)) return NextResponse.json({ error: "The alternative link must start with http" }, { status: 400 })
    patch.alt_link = l || null
    if (l) notes.push(`Alternative link: ${l}`)
  }
  if (typeof b.order_number === "string") patch.order_number = clean(b.order_number, 60) || null
  if (typeof b.details === "string") patch.details = clean(b.details) || null
  if (typeof b.variant === "string") patch.variant = clean(b.variant, 300) || null
  if (typeof b.problem === "string") {
    if (!(PROBLEMS as readonly string[]).includes(b.problem)) return NextResponse.json({ error: "Bad problem" }, { status: 400 })
    patch.problem = b.problem
  }
  // The sheet's "Supplier Response" tick: USAdrop says it is handled (e.g. ordered the approved alternative).
  // Done after an approval closes the issue; done without one puts it with Keano to check.
  // Reject → back to USAdrop for another option (owner, 11 Dec 2026). The rejected alternative (photos + link) is
  // kept apart as history, so the Alternative box is empty for the new one. USAdrop replies and/or adds a new
  // alternative, then "Send new option to Keano" puts it back with Keano to decide again.
  if (b.resend === true) {
    if (issue.decision !== "rejected") return NextResponse.json({ error: "Only a rejected issue can get a new option" }, { status: 400 })
    patch.decision = "pending"
    patch.status = "waiting_owner"
    patch.supplier_done = false
    notes.push("New option sent: please look again")
  }
  if (typeof b.supplier_done === "boolean") {
    patch.supplier_done = b.supplier_done
    notes.push(b.supplier_done ? "Marked as handled by USAdrop" : "Handled tick removed")
    if (b.supplier_done) patch.status = issue.decision === "approved" ? "resolved" : "waiting_owner"
    else if (issue.status === "resolved") patch.status = "waiting_supplier"
  }
  // Keano's yes / no on a product fix (owner only; not a message, so nothing goes to USAdrop or Slack). Since 17 Dec
  // 2026 (owner: "are these pushed? do it automatic") Approve applies the fixes the dashboard can do in Shopify at once
  // and reads them back (issue-fix-apply.ts); sending Approve again retries one that failed. Undo / Disapprove of an
  // applied fix first puts Shopify back; if that fails, nothing changes here.
  if (typeof b.fix_key === "string") {
    if (role !== "owner") return NextResponse.json({ error: "Only Keano decides product fixes" }, { status: 403 })
    const key = clean(b.fix_key, 80), fixes: Record<string, FixState> = { ...(issue.product_fixes || {}) }
    const was = fixes[key]
    let note: string | undefined // what went back, said on the page when a part didn't
    if (was?.applied && b.fix_decision !== "approved") {
      const u = await undoFix(issue, was)
      if (!u.ok) return NextResponse.json({ error: `Not put back in Shopify, so the fix stays: ${u.error}` }, { status: 400 })
      if (/^Not |\. Not /.test(u.what)) note = u.what
    }
    if (b.fix_decision === "approved" || b.fix_decision === "rejected") {
      const st: FixState = { ...(was || {}), status: b.fix_decision, at: now }
      if (b.fix_decision === "rejected") { st.applied = null; st.error = null }
      if (b.fix_scope === "variants" || b.fix_scope === "product") st.scope = b.fix_scope
      if (b.fix_mapping && typeof b.fix_mapping === "object") {
        st.mapping = Object.fromEntries(Object.entries(b.fix_mapping as Record<string, unknown>).slice(0, 20).map(([k, v]) => [clean(k, 20), clean(v, 20)]).filter(([k]) => k))
      }
      if (typeof b.fix_title === "string") {
        // The page without materials: title, description + key features and URL (the last two only when they change)
        st.new_title = clean(b.fix_title, 300).replace(/\s+/g, " ")
        const t = b.fix_text as { description?: unknown; features?: unknown } | undefined
        st.new_text = t && Array.isArray(t.features) ? { description: clean(t.description, 5000), features: t.features.slice(0, 20).map((f) => clean(f, 500)).filter(Boolean) } : null
        st.new_handle = clean(b.fix_handle, 255).toLowerCase() || null
      }
      if (st.status === "approved" && autoFix(key) && !st.applied) {
        const r = await applyFix(issue, key, st)
        st.applied = r.applied || null
        st.error = r.error || null
      }
      fixes[key] = st
    } else delete fixes[key]
    // The chart fix adds a message to the issue: keep it (only product_fixes is written here)
    const { data, error } = await db.from("supplier_issues").update({ product_fixes: fixes }).eq("id", id).select("*").single()
    if (error) return err(/product_fixes/.test(error.message) ? { message: "Run supabase/supplier-issues.sql again in Supabase (adds product_fixes)" } : error)
    return NextResponse.json({ issue: data, ...(note ? { note } : {}) })
  }
  // Out of stock on an order (lib/supplier-issues.ts OOS_TEXT): Keano asks the customer, then sends the answer to USAdrop
  let oosText = ""
  if (b.oos !== undefined) {
    if (role !== "owner") return NextResponse.json({ error: "Only Keano sends the customer's answer" }, { status: 403 })
    if (!isOrderOos(issue)) return NextResponse.json({ error: "Only for an out-of-stock issue with an order number" }, { status: 400 })
    if (issue.status === "resolved") return NextResponse.json({ error: "This issue is closed: reopen it first" }, { status: 400 })
    if (b.oos === "asked") {
      patch.status = "waiting_customer"
      oosText = OOS_TEXT.asked
    } else if (b.oos === "similar") {
      if (!hasSimilar(issue)) return NextResponse.json({ error: "USAdrop hasn't added a similar item yet (photos or a link)" }, { status: 400 })
      patch.decision = "approved"
      patch.status = "waiting_supplier"
      patch.supplier_done = false
      oosText = OOS_TEXT.similar
    } else if (b.oos === "other") {
      const l = clean(b.link, 1000)
      if (!l || !/^https?:\/\//i.test(l)) return NextResponse.json({ error: "Paste the link of the product the customer picked" }, { status: 400 })
      patch.decision = "pending"
      patch.status = "waiting_supplier"
      patch.supplier_done = false
      oosText = `${OOS_TEXT.other} ${l}\nPlease tell us here if it's in stock and its price. Don't ship it until we say yes.`
    } else if (b.oos === "refund") {
      patch.decision = "pending"
      patch.status = "waiting_supplier"
      patch.supplier_done = false
      oosText = OOS_TEXT.refund
    } else return NextResponse.json({ error: "Bad step" }, { status: 400 })
  }
  if (b.decision !== undefined || b.status !== undefined) {
    if (role !== "owner") return NextResponse.json({ error: "Only Keano decides and closes issues" }, { status: 403 })
    if (b.decision !== undefined) {
      if (!["pending", "approved", "rejected"].includes(b.decision)) return NextResponse.json({ error: "Bad decision" }, { status: 400 })
      patch.decision = b.decision
      notes.push(b.decision === "approved" ? "Approved the alternative" : b.decision === "rejected" ? "Rejected: please find another option" : "Decision reset")
      patch.status = b.decision === "pending" ? "waiting_owner" : "waiting_supplier"
      if (b.decision === "rejected") {
        patch.supplier_done = false
        patch.photos = (issue.photos || []).map((p) => (p.kind === "alternative" ? { ...p, kind: "rejected" } : p))
        if (issue.alt_link) { notes.push(`Rejected option: ${issue.alt_link}`); patch.alt_link = null }
      }
    }
    if (b.status !== undefined) {
      if (!["waiting_owner", "waiting_supplier", "waiting_customer", "resolved"].includes(b.status)) return NextResponse.json({ error: "Bad status" }, { status: 400 })
      patch.status = b.status
      notes.push(b.status === "resolved" ? "Closed the issue" : "Reopened the issue")
    }
  }
  const text = clean(b.message)
  const add: IssueMessage[] = [...notes.map((t) => ({ by, text: t, at: now })), ...(oosText ? [{ by, text: oosText, at: now }] : []), ...(text ? [{ by, text, at: now }] : [])]
  if (add.length) patch.messages = [...(issue.messages || []), ...add]
  // A message from one side puts the ball with the other side (unless the issue is closed or just decided)
  if (text && patch.status === undefined && issue.status !== "resolved") patch.status = role === "supplier" ? "waiting_owner" : "waiting_supplier"
  const { data, error } = await db.from("supplier_issues").update(patch).eq("id", id).select("*").single()
  if (error) return err(error)
  // Dashboard → Slack right away: the message, decision or "resolved" goes into the issue's Slack thread now (only this issue)
  await casesNow("issues", req.nextUrl.origin, {}, id).catch(() => null)
  return NextResponse.json({ issue: data })
}
