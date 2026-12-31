import { NextRequest, NextResponse } from "next/server"
import type { AiRead } from "@/lib/ai-read"
import { loadButtons, saveButtons } from "@/lib/slack-buttons"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { slackPaused, setSlackPaused } from "@/lib/coach-report"
import { getCaseById, patchCase, openCase, loadHolidays, saveHolidays, scorecard, isOrderKind, SUPPLIER_NAME, CLOSED, STATUS_LABEL, type Case, type Supplier } from "@/lib/slack-cases"
import { stopOrder } from "@/lib/slack-lists"
import { saveAgreed, handleFromLink } from "@/lib/usadrop-agreed"
import { shopOrder, adminUrl, brand, ADDRESS_CHECK_KEY } from "@/lib/case-sources"
import { cancelRefunded } from "@/lib/refund-cancel"
import { askedToCancel } from "@/lib/refund-cancel-rules"
import { announce, addHoliday } from "@/lib/case-more"
import { pushAll } from "@/lib/case-run"
import { loadUsadropSwitch, isUsadropOrderNo } from "@/lib/usadrop-switch"
import { syncPriceSlack } from "@/lib/price-slack"
import { syncQcSlack } from "@/lib/qc-trigger"
import { addressEmailed, addressGo } from "@/lib/address-rules"
import { backPatch, ON_NOTE, stillOutPatch, type StockData } from "@/lib/stock-auto-rules"

export const dynamic = "force-dynamic"
export const maxDuration = 120

// Supplier cases (slack-workflows.md). GET: the board for Workflows (open cases, Overdue at supplier, scorecard, holidays,
// pause). POST { action, … }: the dashboard buttons. Customer service never types a Slack format (improvement 1): every
// button changes the case and the case engine edits the Slack message / adds the thread line.
const now = () => new Date().toISOString()
const CS_ACTIONS = new Set(["emailed", "correct_address", "address_ok", "resend", "refund", "change", "cancel_refunded", "reply"])

export async function GET() {
  const role = await getRole()
  if (role !== "owner" && role !== "coach" && role !== "cs") return NextResponse.json({ error: "Not available for this login" }, { status: 403 })
  const db = getServiceClient()
  const since = new Date(Date.now() - 7 * 86400000).toISOString()
  const [open, closed] = await Promise.all([
    db.from("slack_cases").select("*").is("closed_at", null).neq("kind", "overflow").neq("kind", "list").order("opened_at", { ascending: true }).limit(1000),
    db.from("slack_cases").select("*").gte("closed_at", since).neq("kind", "overflow").neq("kind", "list").order("closed_at", { ascending: false }).limit(200),
  ])
  if (open.error) return NextResponse.json({ error: /does not exist|schema cache/.test(open.error.message) ? "Run supabase/slack-cases.sql in Supabase first" : open.error.message }, { status: 500 })
  // The customer's email/phone stay on the dashboard for customer service (never in Slack)
  const slim = (c: Case) => ({ ...c, history: (c.history || []).slice(-12), data: { ...c.data, outbox: undefined, rendered: undefined } })
  return NextResponse.json({
    role,
    paused: await slackPaused(),
    buttons: await loadButtons().then((b) => ({ on: !!b.on, clicks: (b.clicks || []).slice(-5) }), () => null),
    open: ((open.data || []) as Case[]).map(slim),
    closed: ((closed.data || []) as Case[]).map(slim),
    scorecard: role === "cs" ? [] : await scorecard(30).catch(() => []),
    holidays: await loadHolidays(),
    labels: STATUS_LABEL,
    // What the address checks saw on the last 2-hourly run (owner, 21 Dec 2026)
    address_check: (await db.from("sync_status").select("result").eq("key", ADDRESS_CHECK_KEY).maybeSingle()).data?.result ?? null,
  })
}

type Body = {
  action: string; id?: number; text?: string; address?: string; price?: number; decision?: "scale" | "hold" | "drop" | "accept" | "raise" | "keep"
  store?: string; order_number?: string; request?: "Cancel" | "Change"; details?: string; on?: boolean
  orders?: { store: string; order_id: string; order?: string }[]
  supplier?: Supplier | "all"; what?: string; from?: string; to?: string; which?: string; what_we_do?: string; holiday?: boolean; note?: string
}

export async function POST(req: NextRequest) {
  const role = await getRole()
  const b = (await req.json().catch(() => ({}))) as Body
  if (role !== "owner" && !(role === "cs" && CS_ACTIONS.has(b.action))) return NextResponse.json({ error: "Not available for this login" }, { status: 403 })
  const by = role === "cs" ? "customer service" : "Keano"
  try {
    // To-do "Cancel refunded orders" (owner, 23 Dec 2026): posted right away, not on the next 15-minute run. sent = the
    // message really is in Slack
    if (b.action === "cancel_refunded") {
      const done = await cancelRefunded(b.orders || [], by)
      const ids = done.flatMap((d) => (d.case_id ? [d.case_id] : []))
      const slack = await pushAll({ ids, newPosts: true }).catch((e) => ({ errors: [e instanceof Error ? e.message : String(e)] }))
      const cancelled = await Promise.all(done.map(async (d) => ({ ...d, sent: !!d.case_id && !!(await getCaseById(d.case_id))?.ts })))
      return NextResponse.json({ ok: true, cancelled, slack, paused: await slackPaused() })
    }
    const out = await act(b, by)
    const slack = await pushAll().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
    return NextResponse.json({ ok: true, ...out, slack, paused: await slackPaused() })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 400 })
  }
}

async function one(id?: number): Promise<Case> {
  const c = id ? await getCaseById(Number(id)) : null
  if (!c) throw new Error("Case not found")
  return c
}
const money = (n: number) => `$${n.toFixed(2)}`

async function act(b: Body, by: string): Promise<Record<string, unknown>> {
  switch (b.action) {
    // ---- Claude's reading of a supplier answer (ai-read.ts): Right applies it, Wrong drops it ----
    case "ai_right":
    case "ai_wrong": {
      const c = await one(b.id)
      const ai = c.data.ai as AiRead | undefined
      if (!ai || ai.decided) throw new Error("No open suggestion on this case")
      const decided = { ...ai, decided: b.action === "ai_right" ? "right" as const : "wrong" as const, decided_at: new Date().toISOString() }
      if (b.action === "ai_wrong") return { case: await patchCase(c, { data: { ai: decided }, log: `Claude's reading marked wrong: ${ai.meaning}`, by }) }
      // The same change a normal answer makes; no change → just read (the meaning goes in the history)
      return { case: await patchCase(c, { ...(ai.patch || {}), data: { ...(ai.patch?.data || {}), ai: decided }, needs_look: false, log: `read by Claude, confirmed by ${by}: ${ai.meaning}`, by }) }
    }
    // ---- address errors (W3) ----
    case "emailed": {
      const c = await one(b.id)
      return { case: await patchCase(c, { ...addressEmailed(c), log: "customer emailed", by }) }
    }
    case "correct_address": {
      const c = await one(b.id)
      const a = String(b.address || "").trim()
      if (a.length < 8) throw new Error("Fill in the full address")
      const block = a.includes("\n") ? a : a.split(/\s*,\s*/).join("\n")
      if (c.kind === "stuck") return { case: await patchCase(c, { set: { "Correct address": block }, status: "waiting_supplier", note: null, line: `returned. New address:\n${block}\nWhat does the resend cost?`, by }) }
      const go = addressGo(c, block)
      return { case: await patchCase(c, { ...go, set: { ...go.set, "Customer contacted": "Yes" }, by }) }
    }
    case "address_ok": {
      const c = await one(b.id)
      if (c.kind !== "address") throw new Error("This isn't an address case")
      return { case: await patchCase(c, { ...addressGo(c, null), needs_look: false, by }) }
    }
    // ---- order problems: resend / refund (W1, W2, W6) ----
    case "resend": {
      const c = await one(b.id)
      const free = b.note === "free" || !c.data.fee
      return { case: await patchCase(c, { set: { Fix: "Resend" }, status: "waiting_supplier", note: null, line: c.data.fee ? (b.note === "free" ? "free resend, please resend" : "paid, please resend") : "please resend and send the tracking", data: { fee_paid: !free }, by }) }
    }
    case "refund": {
      const c = await one(b.id)
      const shipped = c.fields.some((f) => /tracking/i.test(f.k) && f.v && f.v !== "-")
      const r = await patchCase(c, { status: "refunded", note: "customer refunded", by })
      if (!shipped && isOrderKind(c.kind) && c.kind !== "change") await stopOrder(c, "refunded", by)
      return { case: r }
    }
    // ---- W4: change / cancel an order at the supplier ----
    case "change": {
      const store = String(b.store || ""), n = String(b.order_number || "").replace(/\D/g, "")
      if (!store || !n) throw new Error("Pick the store and fill in the order number")
      const req = b.request === "Change" ? "Change" : "Cancel"
      const s = await shopOrder(store, n)
      if (!s) throw new Error(`Order #${n} not found in ${store}`)
      const order = s.name.replace(/\D/g, "")
      const sw = await loadUsadropSwitch()
      const sup: Supplier = isUsadropOrderNo(sw, store, `#${order}`) ? "usadrop" : "shipgoods"
      const items = (s.line_items || []).filter((l) => !/insurance|protection|shipping|tip\b/i.test(l.title)).map((l) => `${l.title}${l.variant_title ? ` (${l.variant_title})` : ""} ×${l.quantity}`).join("; ")
      const details = String(b.details || "").trim()
      if (req === "Change" && !details) throw new Error("Say what changes (e.g. size M instead of L)")
      // Still open with the same request = that one, never a second message for the order (31 Dec 2026). A different change
      // is a real new request. Cases read from Slack are saved with a "#". Not readable = nothing is sent
      const { data: asked, error: notRead } = await getServiceClient().from("slack_cases").select("*").eq("kind", "change").eq("store", store).in("order_number", [order, `#${order}`]).is("closed_at", null)
      if (notRead) throw new Error(`Couldn't check if this was asked already: ${notRead.message}`)
      const same = ((asked || []) as Case[]).find((c) => (req === "Cancel" ? askedToCancel(c) : c.fields.some((f) => f.k === "New" && f.v.trim().toLowerCase() === details.toLowerCase())))
      if (same) return { case: same, existing: true }
      const r = await openCase({
        kind: "change", key: `${store}|${order}|${Date.now()}`, supplier: sup, store, order_number: order, title: `Order #${order} (${brand(store)}) — ${req}`,
        fields: [
          { k: "Request", v: req }, { k: "Current order", v: items || "-" }, ...(req === "Change" ? [{ k: "New", v: details }] : details ? [{ k: "Reason", v: details }] : []),
          { k: "Supplier confirmed", v: "-" }, { k: "Action required", v: `${SUPPLIER_NAME[sup]}, ${req === "Cancel" ? "don't ship this order" : "change it before you ship"} and confirm` },
        ],
        data: { links: { shopify: adminUrl(store, s.id) || "" } }, by,
      })
      return { case: r.case }
    }
    // ---- a free line from the dashboard into the thread ----
    case "reply": {
      const c = await one(b.id)
      const t = String(b.text || "").trim()
      if (!t) throw new Error("Type a message")
      // Out of stock keeps its own status (off until the day we ask again); a "yes" after this may answer this message
      if (c.kind === "stock") return { case: await patchCase(c, { line: `${by}: ${t.slice(0, 1500)}`, data: { team_at: now() }, by }) }
      return { case: await patchCase(c, { line: `${by}: ${t.slice(0, 1500)}`, ...(CLOSED.includes(c.status) ? {} : { status: "waiting_supplier", note: null }), by }) }
    }
    // ---- Out of stock: Keano says it himself (or read an answer the word list couldn't). stock-auto.ts does the rest ----
    case "stock_back":
    case "stock_out": {
      const c = await one(b.id)
      if (c.kind !== "stock") throw new Error("Not an out-of-stock message")
      const d = c.data as Partial<StockData>
      const p = b.action === "stock_back" ? backPatch(now(), by) : stillOutPatch(now(), !!d.back_at || (d.offs || []).some((o) => o.on_at))
      return { case: await patchCase(c, { ...p, needs_look: false, overdue: false, log: b.action === "stock_back" ? "back in stock, on sale again in the next run" : "still out of stock, asked again later", by }) }
    }
    case "resolve": {
      const c = await one(b.id)
      if (c.kind === "stock") {
        // A yes that wasn't done yet is dropped: closed = it stays as it is now
        const offs = (c.data as Partial<StockData>).offs || []
        return { case: await patchCase(c, { status: "resolved", note: b.note || (offs.length && offs.every((o) => o.on_at) && !c.data.off_again_at ? ON_NOTE : "closed, stays off in our store"), needs_look: false, data: { back_at: null, ask_at: null }, by }) }
      }
      return { case: await patchCase(c, { status: "resolved", note: b.note || "closed on the dashboard", by }) }
    }
    // ---- W8: price offer ----
    case "accept_price": {
      const c = await one(b.id)
      const offer = c.data.offer as { next?: string; valid_from?: string } | undefined
      const p = Number(b.price || offer?.next)
      if (!(p > 0)) throw new Error("No price to accept")
      const db = getServiceClient()
      const { data: f } = await db.from("cs_product_flags").select("data").eq("kind", "price").eq("store", c.store || "").eq("product_title", c.key.split("|").slice(1).join("|")).maybeSingle()
      const { error } = await db.from("cs_product_flags").update({ status: "agreed", data: { ...((f?.data as object) || {}), agreed_price: p, valid_from: offer?.valid_from || null, agreed_at: now(), done_by: "dashboard" }, updated_at: now() })
        .eq("kind", "price").eq("store", c.store || "").eq("product_title", c.key.split("|").slice(1).join("|"))
      if (error) throw new Error(error.message)
      // The agreed price isn't saved = the case is still open: say so on the click. Not when it's another product that
      // couldn't be saved: that error comes back on every click (audit, 22 Dec 2026)
      const price = await syncPriceSlack()
      if (price.error && !(await one(b.id)).closed_at) throw new Error(price.error)
      return { price }
    }
    case "counter_price": {
      const c = await one(b.id)
      const p = Number(b.price)
      if (!(p > 0)) throw new Error("Fill in your price")
      return { case: await patchCase(c, { status: "waiting_supplier", note: `asked ${money(p)}`, line: `Can you do ${money(p)}? Answer with Old price / New price / From if yes.`, by }) }
    }
    // ---- Daily PRICES list (case-costs.ts): Keano decides on a cost line ----
    case "cost_decision": {
      const c = await one(b.id)
      if (c.kind !== "cost") throw new Error("Not a price line")
      const offer = Number((c.data.offer as { next?: string } | undefined)?.next || b.price)
      const link = c.fields.find((f) => f.k === "Link")?.v || ""
      if (b.decision === "accept") {
        if (!(offer > 0)) throw new Error("No price to accept")
        // USAdrop: the agreed price list, so every invoice is checked against it (weekly credits)
        if (c.supplier === "usadrop" && link && c.store) {
          await saveAgreed([{ store: c.store, handle: handleFromLink(link), title: c.product || "", price_usd: offer }])
          // our COGS reads USAdrop's quotation sheet: the line stays until the sheet shows the agreed price (case-costs.ts)
          return { case: await patchCase(c, { status: "waiting_supplier", set: { Agreed: `$${offer.toFixed(2)}` }, note: `agreed $${offer.toFixed(2)}, waiting for the quotation sheet`, line: `agreed $${offer.toFixed(2)} from today. Please change it in your quotation sheet, and use it on every invoice.`, by }) }
        }
        return { case: await patchCase(c, { status: "resolved", note: `agreed $${offer.toFixed(2)}`, line: `agreed $${offer.toFixed(2)} from today. Use it on every invoice.`, by }) }
      }
      if (b.decision === "drop") return { case: await patchCase(c, { status: "resolved", note: "we stop selling it", line: "we stop selling this product. Nothing to do.", by }) }
      if (b.decision === "raise") return { case: await patchCase(c, { status: "resolved", note: "we raise our price", by }) }
      if (b.decision === "keep") return { case: await patchCase(c, { status: "resolved", note: "kept as it is", by }) }
      throw new Error("Pick accept, drop, raise or keep")
    }
    // ---- W10+W11: credits ----
    case "credited": {
      // Only when the invoices show it (owner, 17 Dec 2026, Slack findings 7: a credit counts when it's on the supplier's
      // bill, not when someone says so). The credits run compares every invoice uploaded after the message
      // (case-sources.ts checkCredits) and closes the case by itself once the money shows.
      const c = await one(b.id)
      const chk = c.data.credit_check as { owed?: number; seen?: number; files?: string[] } | undefined
      const owed = Number(chk?.owed || 0), seen = Number(chk?.seen || 0)
      const money = (n: number) => `$${n.toFixed(2)}`
      if (owed > 0 && seen < owed - 0.5) {
        throw new Error(`Not on the invoices yet: they show ${money(seen)} of the ${money(owed)} taken off. Upload the newest ${c.supplier === "usadrop" ? "USAdrop invoice" : "ShipGoods bill"} first; the case closes by itself once the credit shows.`)
      }
      const how = owed > 0 ? `seen on the invoice: ${money(seen)}${chk?.files?.length ? ` (${chk.files.join(", ")})` : ""}` : "credit marked by hand (no amount to check against the invoices)"
      return { case: await patchCase(c, { status: "resolved", note: how, line: owed > 0 ? `Seen on the invoice: ${money(seen)}.` : "Seen on the invoice.", by }) }
    }
    // ---- W5: quality check decision ----
    case "qc_decision": {
      const c = await one(b.id)
      const d = b.decision
      if (d === "scale") await patchCase(c, { status: "resolved", note: "checked: scale", line: "Checked, good to sell.", by })
      else if (d === "hold") await patchCase(c, { status: "waiting_supplier", note: "hold: fix the problem first", line: "On hold: fix the problem and send new photos.", by })
      else if (d === "drop") await patchCase(c, { status: "cancelled", note: "dropped", line: "We stop selling this product. Thanks for checking.", by })
      else throw new Error("Pick scale, hold or drop")
      return { qc: await syncQcSlack() }
    }
    // ---- W13 ----
    case "announcement": {
      if (!b.what?.trim()) throw new Error("Say what changes")
      return { cases: await announce({ supplier: b.supplier || "all", what: b.what.trim(), from: b.from, to: b.to, which: b.which, what_we_do: b.what_we_do, holiday: !!b.holiday, by }) }
    }
    case "holiday": {
      if (!b.from || !b.to) throw new Error("Fill in from and to")
      await addHoliday({ supplier: b.supplier || "all", from: b.from, to: b.to, note: b.note || "" })
      return { holidays: await loadHolidays() }
    }
    case "holiday_remove": {
      await saveHolidays((await loadHolidays()).filter((h) => !(h.supplier === b.supplier && h.from === b.from && h.to === b.to)))
      return { holidays: await loadHolidays() }
    }
    // ---- the pause switch (Slack posting on/off; the table keeps everything meanwhile) ----
    case "pause": {
      await setSlackPaused(!!b.on)
      return {}
    }
    // Buttons under order messages in Slack (slack-buttons.ts); needs Interactivity on in the Slack app first
    case "buttons": {
      const st = await loadButtons()
      await saveButtons({ ...st, on: !!b.on })
      return {}
    }
    default: throw new Error(`Unknown action: ${b.action}`)
  }
}
