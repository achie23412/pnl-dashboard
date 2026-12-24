// Claude reads the supplier answers the word list couldn't (server only). Owner, 20 Dec 2026 (Slack fixes, item 5a):
// a case with "Reply to read" whose last line is the supplier's message gets a suggestion on Supplier chats with
// Right / Wrong. Nothing changes until Keano clicks: Right applies it, Wrong drops it (the case stays "Reply to read").
//
// Claude never decides a status itself: it only puts the supplier's words into the bot's own words (tracking, ship date,
// out of stock, new price, …), and the same rules as a normal answer (applyReplyTo) decide what that would change. The
// preview of that change is saved with the suggestion, so Keano sees exactly what Right does.
// At most 5 messages per run; each message once (data.ai.for_at). Uses ANTHROPIC_API_KEY (Vercel).
import Anthropic from "@anthropic-ai/sdk"
import { getServiceClient } from "./supabase"
import { applyReplyTo, setCaseData, statusText, SUPPLIER_NAME, KIND, type Case, type Patch } from "./slack-cases"

const MODEL = "claude-opus-5-5"
const PER_RUN = 5
const db = () => getServiceClient()

// The words applyReplyTo understands (slack-cases.ts ALIASES + slack-words.ts parseWords)
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["meaning"],
  properties: {
    meaning: { type: "string", description: "One short plain-English sentence: what the supplier says, for the shop owner." },
    tracking: { type: "string", description: "Tracking number the supplier gives, exactly as written." },
    ship_date: { type: "string", description: "When the supplier says it ships, as they wrote it." },
    out_of_stock: { type: "boolean", description: "The item or the ordered size/colour is not available." },
    parcel_status: { type: "string", enum: ["On the way", "Delivered", "Lost", "Returned"] },
    next_step: { type: "string", description: "What the supplier will do next, short." },
    supplier_confirmed: { type: "string", enum: ["Yes", "No", "intercept"], description: "Answer to our change/cancel request." },
    resend: { type: "boolean", description: "The supplier offers or agrees to resend." },
    fee: { type: "string", description: "A cost the supplier asks for (resend fee), with currency." },
    new_price: { type: "string", description: "A new price per item the supplier offers, number only." },
    cant: { type: "string", description: "The supplier says they can't (lower the price / do it), with their reason." },
    not_ours: { type: "boolean", description: "The supplier says this order is not theirs (another supplier shipped it)." },
    need_photo: { type: "boolean", description: "The supplier asks us for a photo." },
    question: { type: "string", description: "A question the supplier asks us, if any." },
  },
} as const

export type AiRead = {
  for_at: string; msg: string; meaning: string; words: Record<string, string>
  preview: string | null; patch: Patch | null; decided?: "right" | "wrong"; decided_at?: string
}

const SYSTEM = `You read one Slack message from a clothing supplier (they ship our dropshipping orders) about one case.
Their English is often short or broken ("out of shock", "will ship tmr", "can do 15.9").
Fill only the fields the message really says; leave the rest out. Never guess a tracking number, date or price.
"meaning" is always one short sentence in plain English.`

function wordsFrom(j: Record<string, unknown>): Record<string, string> {
  const r: Record<string, string> = {}
  const s = (k: string) => (typeof j[k] === "string" && String(j[k]).trim() ? String(j[k]).trim() : "")
  if (s("tracking")) r.tracking = s("tracking")
  if (s("ship_date")) r.ship_date = s("ship_date")
  if (j.out_of_stock === true) r.problem = "out of stock"
  if (s("parcel_status")) r.parcel_status = s("parcel_status")
  if (s("next_step")) r.next_step = s("next_step")
  if (s("supplier_confirmed")) r.supplier_confirmed = s("supplier_confirmed")
  if (j.resend === true) r.fix = "Resend"
  if (s("fee")) r.fee = s("fee")
  if (j.not_ours === true) r.not_ours = "1"
  if (j.need_photo === true) r.need_photo = "1"
  // Prices (cost / price cases read "raw"): a number, or "can't …"
  if (s("new_price")) r.raw = s("new_price")
  else if (s("cant")) r.raw = `can't: ${s("cant")}`
  return r
}

// What Right would change, in words ("status → waiting for Keano (offers $15.90…)", "Tracking: YT…")
function previewOf(c: Case, p: Patch | null): string | null {
  if (!p) return null
  const parts: string[] = []
  for (const [k, v] of Object.entries(p.set || {})) parts.push(`${k}: ${v}`)
  if (p.status && p.status !== c.status) parts.push(`status → ${statusText({ status: p.status, supplier: c.supplier, data: { note: p.note || undefined } })}`)
  if (p.line) parts.push(`the bot replies in Slack: "${p.line.slice(0, 120)}"`)
  return parts.length ? parts.join(" · ").slice(0, 300) : null
}

export async function aiReadUnclear(): Promise<{ read: number; errors: string[] }> {
  const errors: string[] = []
  if (!process.env.ANTHROPIC_API_KEY) return { read: 0, errors: ["ANTHROPIC_API_KEY is not set"] }
  // Not the out-of-stock messages: those only need "Back in stock" or "Still out", which are buttons there already
  const { data, error } = await db().from("slack_cases").select("*").is("closed_at", null).eq("needs_look", true).neq("kind", "stock").order("updated_at", { ascending: false }).limit(100)
  if (error) return { read: 0, errors: [error.message] }
  const todo = ((data || []) as Case[]).map((c) => {
    const S = SUPPLIER_NAME[c.supplier]
    const last = [...(c.history || [])].reverse().find((h) => h.by === S || h.text.startsWith(`${S}:`) || h.text.startsWith(`${S} `))
    return { c, last }
  }).filter(({ c, last }) => last && (c.data.ai as AiRead | undefined)?.for_at !== last.at).slice(0, PER_RUN)
  if (!todo.length) return { read: 0, errors }
  const client = new Anthropic()
  let read = 0
  for (const { c, last } of todo) {
    const msg = last!.text.replace(/^[^:]{1,60}:\s*/, "").slice(0, 1500)
    try {
      const res = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 2000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: "user", content: `Case: ${KIND[c.kind as keyof typeof KIND]?.label || c.kind} — ${c.title}\nWhat we asked: ${c.fields.map((f) => `${f.k}: ${f.v}`).join(" | ").slice(0, 800)}\n\nThe supplier's message:\n${msg}` }],
      } as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming)
      if ((res.stop_reason as string) === "refusal") { errors.push(`case ${c.id}: Claude declined`); continue }
      const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("")
      const j = JSON.parse(text) as Record<string, unknown>
      const words = wordsFrom(j)
      const patch = Object.keys(words).length ? applyReplyTo(c, words, true, undefined) : null
      const ai: AiRead = { for_at: last!.at, msg: msg.slice(0, 500), meaning: String(j.meaning || "").slice(0, 300), words, preview: previewOf(c, patch), patch }
      await setCaseData(c.id, { ai }) // on the row as it is now: Claude takes seconds and the case may have changed (audit, 20 Dec 2026)
      read++
    } catch (e) { errors.push(`case ${c.id}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { read, errors }
}
