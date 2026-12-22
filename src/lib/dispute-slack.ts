// Disputes → #cs-angel (server only). Owner, 13 Dec 2026: chargebacks and inquiries get an alert in #cs-angel (not the
// archived #keano-backend). Data: the Disputes page's own route (/api/disputes: Shopify Payments disputes, real data).
// Per dispute ONE thread:
//   new       an open dispute (Needs response / Under review) is posted once: store, order, type, amount, reason,
//             evidence deadline, links
//   due_3d    reply when the evidence is due within 3 days and nothing is sent yet
//   due_1d    reply when it's due within 24 hours and nothing is sent yet
//   final     reply once with the outcome (Won, Lost, Accepted, Refunded)
// Each step is CLAIMED in todos (auto_key "slack:dispute:<store>:<id>:<step>", unique) BEFORE posting and removed
// again if the post fails, so nothing is posted twice. Threads are kept in sync_status "dispute-threads".
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { channelId } from "./slack-channels"
import { orderDisputeId } from "./dispute-rules"
import type { Dispute } from "@/app/api/disputes/route"
import { slackPost, reminder, solved, orderRef, storeName, EMOJI } from "./slack-format"

const KV = "dispute-threads"
const CHANNEL = "cs-angel"
const OPEN = new Set(["NEEDS_RESPONSE", "UNDER_REVIEW"])
const H = 3600000
type Step = "new" | "due_3d" | "due_1d" | "final"
type Thread = { ts: string; channel: string; opened_at: string }

const key = (d: Dispute, step: Step) => `slack:dispute:${d.store}:${d.id}:${step}`.slice(0, 300)
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })
const SIGN: Record<string, string> = { EUR: "€", USD: "$", GBP: "£" }
const money = (d: Dispute) => (d.amount != null ? (SIGN[d.currency || ""] ? `${SIGN[d.currency || ""]}${d.amount.toFixed(2)}` : `${d.currency || ""} ${d.amount.toFixed(2)}`.trim()) : "an unknown amount")
const evidenceSent = (d: Dispute) => !!(d.evidence_sent_on || d.submitted_at)
const hoursLeft = (d: Dispute) => (d.evidence_due_by ? (Date.parse(d.evidence_due_by) - Date.now()) / H : null)

function rootPost(d: Dispute, origin: string): string {
  const kind = /INQUIRY/i.test(d.type) ? "an inquiry" : "a bank dispute"
  const who = d.order_name ? orderRef(d.order_name, d.store, d.admin_url) : `A customer (${storeName(d.store)})`
  const left = hoursLeft(d)
  const due = d.evidence_due_by ? ` Deadline ${day(d.evidence_due_by)}${left != null && left > 0 ? ` (${left < 48 ? `${Math.max(1, Math.round(left))} h` : `${Math.floor(left / 24)} days`} left)` : ""}.` : ""
  const angel = process.env.SLACK_ANGEL_MENTION ? `${process.env.SLACK_ANGEL_MENTION} ` : ""
  return slackPost({
    emoji: EMOJI.dispute, what: `${who}: customer opened ${kind} for ${money(d)}.${due}`,
    todo: `${angel}Customer service: don't refund. Tell Keano and send proof on the <${origin}/disputes|Disputes page>.`, done: "proof is sent",
  })
}

export async function runDisputeSlack(origin: string, headers: Record<string, string>): Promise<{ posted: number; replies: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, replies: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const res = await fetch(`${origin}/api/disputes`, { headers, cache: "no-store" })
  const j = (await res.json().catch(() => null)) as { disputes?: Dispute[]; stores?: { store: string; error: string | null }[]; error?: string } | null
  if (!res.ok || !j?.disputes) throw new Error(j?.error || `disputes HTTP ${res.status}`)
  const errors: string[] = (j.stores || []).filter((s) => s.error && !/not active/i.test(s.error)).map((s) => `${s.store}: ${s.error}`)
  const db = getServiceClient()
  const kv = await db.from("sync_status").select("result").eq("key", KV).maybeSingle()
  if (kv.error) throw new Error(`dispute threads couldn't be read: ${kv.error.message}`) // never "no threads": the save below would wipe them
  const threads: Record<string, Thread> = ((kv.data?.result as { threads?: Record<string, Thread> } | null)?.threads || {})
  let channel: string
  try { channel = await channelId(CHANNEL) } catch (e) { return { posted: 0, replies: 0, errors: [...errors, e instanceof Error ? e.message : String(e)] } }

  // Done under the dispute's old id (the order's, before 22 Dec 2026) = done: never posted again because the id changed.
  // Not readable = not posted now, the next run looks again.
  const claim = async (d: Dispute, step: Step) => {
    const old = key({ ...d, id: orderDisputeId(d.id) }, step)
    if (old !== key(d, step)) {
      const { data, error } = await db.from("todos").select("auto_key").eq("auto_key", old).limit(1)
      if (error) { errors.push(`${d.store} ${d.order_name || d.id}: ${error.message}`); return false }
      if (data?.length) return false
    }
    const now = new Date().toISOString()
    const { error } = await db.from("todos").insert({ auto_key: key(d, step), label: `Dispute ${step} in #${CHANNEL}: ${d.store} ${d.order_name || d.id}`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
    return !error
  }
  const unclaim = (d: Dispute, step: Step) => db.from("todos").delete().eq("auto_key", key(d, step))
  const fail = (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e)
    errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #${CHANNEL}` : `#${CHANNEL}: ${msg}`)
  }
  let posted = 0, replies = 0, changed = false

  for (const d of j.disputes) {
    const t = threads[d.key] || threads[orderDisputeId(d.key)]
    if (!t) {
      // Only open disputes get a thread; one that was already closed before we saw it is not news
      if (!OPEN.has(d.status)) continue
      if (!(await claim(d, "new"))) continue
      try {
        const ts = await postText(channel, rootPost(d, origin))
        if (!ts) throw new Error("Slack returned no message id")
        threads[d.key] = { ts, channel, opened_at: new Date().toISOString() }
        changed = true
        posted++
        // Deadline steps already passed when the thread opens are in the first post (it shows the time left)
        const left = hoursLeft(d)
        if (left != null && left <= 72) await claim(d, "due_3d")
        if (left != null && left <= 24) await claim(d, "due_1d")
      } catch (e) { fail(e); await unclaim(d, "new") }
      continue
    }
    const due: { step: Step; text: string }[] = []
    const left = hoursLeft(d)
    if (OPEN.has(d.status) && !evidenceSent(d) && left != null && left > 0) {
      if (left <= 72) due.push({ step: "due_3d", text: reminder(`${Math.floor(left / 24) >= 1 ? `${Math.floor(left / 24)} days` : `${Math.round(left)} h`} left. Proof not sent yet.`) })
      if (left <= 24) due.push({ step: "due_1d", text: reminder(`Last day! Send the proof today or we lose ${money(d)}.`) })
    }
    if (!OPEN.has(d.status)) {
      const outcome = d.status.replace(/_/g, " ").toLowerCase()
      const when = d.finalized_on ? ` (${day(d.finalized_on)})` : ""
      due.push({ step: "final", text: d.status === "WON" ? solved(`Won${when}. We keep the money.`) : d.status === "LOST" ? `:x: Lost${when}. ${money(d)} is gone.` : `:arrows_counterclockwise: Closed: ${outcome}${when}.` })
    }
    for (const r of due) {
      if (!(await claim(d, r.step))) continue
      try { await postText(t.channel, r.text, false, undefined, t.ts); replies++ } catch (e) { fail(e); await unclaim(d, r.step) }
    }
  }
  if (changed) {
    const { error } = await db.from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: true, result: { threads } }, { onConflict: "key" })
    if (error) errors.push(error.message)
  }
  return { posted, replies, errors }
}
