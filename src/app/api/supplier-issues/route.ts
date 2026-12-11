// USAdrop Issues (replaces the shared Google Sheet). Owner and supplier (USAdrop login) both use it:
//  GET                      → all issues, newest first
//  POST   { store, product_name, product_id?, variant?, order_number?, problem, details?, alt_link? } → new issue
//  PATCH  { id, message? , details?, alt_link?, order_number?, decision?, status? }
// The supplier can add issues, messages, details and the 1688 link; only the owner decides (approve / reject)
// and closes an issue. Who wrote what comes from the login, not from the request.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { ISSUE_STORES, PROBLEMS, SETUP_HINT, type IssueMessage, type SupplierIssue } from "@/lib/supplier-issues"

export const dynamic = "force-dynamic"

const who = (role: string | null) => (role === "supplier" ? "USAdrop" : "Keano")
const clean = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "")
const linkOk = (v: string) => !v || /^https?:\/\//i.test(v)
const err = (e: { message: string }) => NextResponse.json({ error: /supplier_issues/.test(e.message) && /exist|schema cache/.test(e.message) ? SETUP_HINT : e.message }, { status: 500 })

export async function GET() {
  const role = await getRole()
  const { data, error } = await getServiceClient().from("supplier_issues").select("*").order("created_at", { ascending: false }).limit(500)
  if (error) return err(error)
  return NextResponse.json({ issues: data as SupplierIssue[], role })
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
  const now = new Date().toISOString()
  const { data, error } = await getServiceClient().from("supplier_issues").insert({
    store, product_name, problem, alt_link: alt_link || null, details: details || null,
    product_id: clean(b.product_id, 40) || null, variant: clean(b.variant, 200) || null, order_number: clean(b.order_number, 60) || null,
    created_by: by, status: role === "supplier" ? "waiting_owner" : "waiting_supplier",
    messages: details ? [{ by, text: details, at: now }] : [],
  }).select("*").single()
  if (error) return err(error)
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
  if (b.decision !== undefined || b.status !== undefined) {
    if (role !== "owner") return NextResponse.json({ error: "Only Keano decides and closes issues" }, { status: 403 })
    if (b.decision !== undefined) {
      if (!["pending", "approved", "rejected"].includes(b.decision)) return NextResponse.json({ error: "Bad decision" }, { status: 400 })
      patch.decision = b.decision
      notes.push(b.decision === "approved" ? "Approved the alternative" : b.decision === "rejected" ? "Rejected: please find another option" : "Decision reset")
      patch.status = b.decision === "pending" ? "waiting_owner" : "waiting_supplier"
    }
    if (b.status !== undefined) {
      if (!["waiting_owner", "waiting_supplier", "resolved"].includes(b.status)) return NextResponse.json({ error: "Bad status" }, { status: 400 })
      patch.status = b.status
      notes.push(b.status === "resolved" ? "Closed the issue" : "Reopened the issue")
    }
  }
  const text = clean(b.message)
  const add: IssueMessage[] = [...notes.map((t) => ({ by, text: t, at: now })), ...(text ? [{ by, text, at: now }] : [])]
  if (add.length) patch.messages = [...(issue.messages || []), ...add]
  // A message from one side puts the ball with the other side (unless the issue is closed or just decided)
  if (text && patch.status === undefined && issue.status !== "resolved") patch.status = role === "supplier" ? "waiting_owner" : "waiting_supplier"
  const { data, error } = await db.from("supplier_issues").update(patch).eq("id", id).select("*").single()
  if (error) return err(error)
  return NextResponse.json({ issue: data })
}
