import { createHmac, timingSafeEqual } from "crypto"
import { NextResponse } from "next/server"
import { syncOneThread } from "@/lib/slack-sync"
import { onThreadEvent } from "@/lib/slack-cases"
import { syncPriceSlack } from "@/lib/price-slack"
import { syncQcSlack } from "@/lib/qc-trigger"

export const dynamic = "force-dynamic"
export const maxDuration = 30

// Slack → dashboard in real time (owner, 13 Dec 2026: "one full organic living thing"). Slack calls this URL the moment
// someone replies in a bot thread or puts / removes ✅ on a bot post (Event Subscriptions: message.groups, reaction_added,
// reaction_removed). The thread is read right away (src/lib/slack-sync.ts): the Slack threads panel, and for USAdrop
// Issues the issue's messages and "done", update instantly. The 7-a-day read stays as a safety net.
// Every request is checked with SLACK_SIGNING_SECRET (Slack app → Basic Information → Signing Secret, in Vercel).
function verified(raw: string, ts: string | null, sig: string | null): boolean {
  const secret = process.env.SLACK_SIGNING_SECRET
  if (!secret || !ts || !sig) return false
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false // replay guard
  const mine = "v0=" + createHmac("sha256", secret).update(`v0:${ts}:${raw}`).digest("hex")
  const a = Buffer.from(mine), b = Buffer.from(sig)
  return a.length === b.length && timingSafeEqual(a, b)
}

type Ev = { type?: string; subtype?: string; bot_id?: string; channel?: string; ts?: string; thread_ts?: string; reaction?: string; item?: { type?: string; channel?: string; ts?: string } }

export async function POST(req: Request) {
  const raw = await req.text()
  if (!verified(raw, req.headers.get("x-slack-request-timestamp"), req.headers.get("x-slack-signature"))) {
    return NextResponse.json({ error: process.env.SLACK_SIGNING_SECRET ? "Bad signature" : "SLACK_SIGNING_SECRET not set in Vercel" }, { status: 401 })
  }
  const body = JSON.parse(raw) as { type: string; challenge?: string; event?: Ev }
  if (body.type === "url_verification") return NextResponse.json({ challenge: body.challenge })
  // Slack retries when we were slow; the first delivery already did the work
  if (req.headers.get("x-slack-retry-num")) return NextResponse.json({ ok: true, retry: true })
  const e = body.event || {}
  let channel: string | undefined, threadTs: string | undefined
  if (e.type === "message" && !e.bot_id && !e.subtype && e.thread_ts && e.thread_ts !== e.ts) { channel = e.channel; threadTs = e.thread_ts }
  if ((e.type === "reaction_added" || e.type === "reaction_removed") && e.item?.type === "message") { channel = e.item.channel; threadTs = e.item.ts }
  if (!channel || !threadTs) return NextResponse.json({ ok: true, ignored: e.type || body.type })
  // A supplier case (slack_cases): read its thread now and mirror Price Deductions / Quality Checks; else the old threads
  const c = await onThreadEvent(channel, threadTs).catch((err) => ({ found: true, error: String(err) }))
  if (c && (c as { found?: boolean }).found) {
    await Promise.all([syncPriceSlack().catch(() => null), syncQcSlack().catch(() => null)])
    return NextResponse.json({ ok: true, case: c })
  }
  const r = await syncOneThread(channel, threadTs).catch((err) => ({ found: true, errors: [String(err)] }))
  return NextResponse.json({ ok: true, ...r })
}
