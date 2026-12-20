import { createHmac, timingSafeEqual } from "crypto"
import { NextResponse } from "next/server"
import { getCaseById, patchCase, applyReplyTo, knowPeople, sideOf, SUPPLIER_NAME, CLOSED } from "@/lib/slack-cases"
import { loadButtons, saveButtons, BUTTONS } from "@/lib/slack-buttons"
import { pushAll } from "@/lib/case-run"

export const dynamic = "force-dynamic"
export const maxDuration = 30

// Slack → dashboard when someone presses a button under an order message (src/lib/slack-buttons.ts). Slack app setting:
// Interactivity & Shortcuts → Request URL = this route. Checked with SLACK_SIGNING_SECRET like /api/slack/events.
function verified(raw: string, ts: string | null, sig: string | null): boolean {
  const secret = process.env.SLACK_SIGNING_SECRET
  if (!secret || !ts || !sig) return false
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false
  const mine = "v0=" + createHmac("sha256", secret).update(`v0:${ts}:${raw}`).digest("hex")
  const a = Buffer.from(mine), b = Buffer.from(sig)
  return a.length === b.length && timingSafeEqual(a, b)
}

type Payload = { type?: string; user?: { id?: string; team_id?: string; name?: string }; actions?: { action_id?: string; value?: string }[] }

export async function POST(req: Request) {
  const raw = await req.text()
  if (!verified(raw, req.headers.get("x-slack-request-timestamp"), req.headers.get("x-slack-signature"))) {
    return NextResponse.json({ error: process.env.SLACK_SIGNING_SECRET ? "Bad signature" : "SLACK_SIGNING_SECRET not set in Vercel" }, { status: 401 })
  }
  const p = JSON.parse(new URLSearchParams(raw).get("payload") || "{}") as Payload
  const a = (p.actions || [])[0]
  if (p.type !== "block_actions" || !a?.action_id || !BUTTONS.some((b) => b.id === a.action_id)) return new NextResponse(null, { status: 200 })
  const user = p.user?.id || ""
  let result = "ignored"
  try {
    const c = await getCaseById(Number(a.value))
    if (c && !c.closed_at && !CLOSED.includes(c.status)) {
      await knowPeople([{ ts: "0", user, user_team: p.user?.team_id }] as unknown as Parameters<typeof knowPeople>[0]).catch(() => null)
      const side = sideOf(user)
      const S = SUPPLIER_NAME[c.supplier]
      const by = side === "team" ? "team" : S
      const at = new Date().toISOString()
      if (a.action_id === "case_oos") {
        const patch = applyReplyTo(c, { problem: "out of stock", raw: "out of stock (button)" }, side !== "team", undefined)
        await patchCase(c, { ...(patch || { needs_look: true }), by, log: `${by}: pressed "Out of stock"`, ...(side !== "team" ? { supplier_replied_at: at, overdue: false } : {}) })
      } else if (a.action_id === "case_shipped") {
        await patchCase(c, { status: "checking", note: "shipped says the supplier: checking Shopify for the tracking", by, log: `${by}: pressed "Shipped"`, ...(side !== "team" ? { supplier_replied_at: at, overdue: false } : {}) })
      } else {
        await patchCase(c, { status: "waiting_keano", note: "the supplier needs more info: answer in the thread", by, log: `${by}: pressed "Need info"`, ...(side !== "team" ? { supplier_replied_at: at, overdue: false } : {}) })
      }
      result = `${a.action_id} by ${side}`
      // Edits this case's message only (the buttons go once it no longer waits for the supplier). Audit, 20 Dec 2026:
      // pushAll over every case took longer than Slack's 3 seconds, so the button showed an error although it had worked
      await pushAll({ ids: [c.id] }).catch(() => null)
    }
    // Log every click: the first test shows whether people from the supplier's own workspace can press at all
    const st = await loadButtons()
    await saveButtons({ ...st, clicks: [...(st.clicks || []), { at: new Date().toISOString(), user, side: sideOf(user), action: a.action_id, case_id: Number(a.value), result }].slice(-50) })
  } catch (e) { result = e instanceof Error ? e.message : String(e) }
  return new NextResponse(null, { status: 200 })
}
