// The out-of-stock email to the customer, sent from the dashboard (lib/oos-email.ts). Owner only.
//   GET  ?id=<issue>              → the email filled in from the Shopify order (or what's missing), the store's inbox,
//                                   what the CommsLayer key still needs, the Slack note; or what was sent already
//   POST { id, subject, body }    → sends it, tells USAdrop to hold (step 2), posts Angel's note in the order's thread
//   POST { id, ask: "slack" }     → no email from us: asks Angel in the order's thread to email the customer (different
//                                   item or refund), tells USAdrop to hold (step 2)
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { casesNow } from "@/lib/case-run"
import { OOS_TEXT, OOS_SLACK_NOTE, isOrderOos, oosEmailFor, oosStep, type SupplierIssue } from "@/lib/supplier-issues"
import { orderFacts, inboxFor, missingScopes, oosSent, sendOosEmail, oosAsked, askAngel, askAngelText } from "@/lib/oos-email"

export const dynamic = "force-dynamic"
export const maxDuration = 60

async function load(id: number): Promise<SupplierIssue | null> {
  const { data } = await getServiceClient().from("supplier_issues").select("*").eq("id", id).maybeSingle()
  return (data as SupplierIssue) || null
}

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const id = Number(req.nextUrl.searchParams.get("id"))
  const it = id ? await load(id) : null
  if (!it || !isOrderOos(it)) return NextResponse.json({ error: "Not an out-of-stock issue with an order" }, { status: 400 })
  const [sent, asked] = await Promise.all([oosSent(id), oosAsked(id)])
  if (sent) return NextResponse.json({ sent })
  if (asked) return NextResponse.json({ asked })
  const [of, t] = await Promise.all([orderFacts(it), inboxFor(it.store)])
  const mail = "error" in of ? null : oosEmailFor(it, of.facts)
  return NextResponse.json({
    subject: mail?.subject || "", body: mail?.body || "",
    missing: "error" in of ? [of.error] : mail!.missing,
    inbox: t.target?.inbox || null, inbox_error: t.error || null, needs: t.target ? missingScopes(t.target) : [],
    slack_note: OOS_SLACK_NOTE, slack_ask: askAngelText(it),
  })
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = await req.json().catch(() => ({}))
  const it = Number(b.id) ? await load(Number(b.id)) : null
  if (!it || !isOrderOos(it)) return NextResponse.json({ error: "Not an out-of-stock issue with an order" }, { status: 400 })
  if (it.status === "resolved") return NextResponse.json({ error: "This issue is closed: reopen it first" }, { status: 400 })
  // Step 2 by itself: USAdrop holds the order (the same text as the "I emailed the customer" button)
  const hold = async () => {
    if (oosStep(it) === "asked") return
    const now = new Date().toISOString()
    await getServiceClient().from("supplier_issues").update({ status: "waiting_customer", messages: [...(it.messages || []), { by: "Keano", text: OOS_TEXT.asked, at: now }] }).eq("id", it.id)
    await casesNow("issues", req.nextUrl.origin, {}, it.id).catch(() => null)
  }
  if (b.ask === "slack") {
    const a = await askAngel(it)
    if (!a.ok) return NextResponse.json({ error: a.error }, { status: 400 })
    await hold()
    return NextResponse.json({ asked: await oosAsked(it.id), issue: await load(it.id) })
  }
  const subject = typeof b.subject === "string" ? b.subject.trim().slice(0, 200) : ""
  const body = typeof b.body === "string" ? b.body.trim().slice(0, 5000) : ""
  if (!subject || !body) return NextResponse.json({ error: "Subject and email text are needed" }, { status: 400 })
  const r = await sendOosEmail(it, subject, body)
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: 400 })
  await hold()
  return NextResponse.json({ sent: await oosSent(it.id), issue: await load(it.id) })
}
