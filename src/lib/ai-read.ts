// Claude reads the supplier answers the word list couldn't (server only). Owner, 20 Dec 2026 (Slack fixes, item 5a):
// a case with "Reply to read" whose last line is the supplier's message is read here. Owner, 24 Dec 2026: "make this read
// automatic": a clear answer changes the case by itself, "got it" or "in two days" just keeps it waiting for them. Only
// what isn't clear still asks Right / Wrong on Supplier chats (ai-read-rules.ts decide). Nothing here posts in Slack.
//
// Claude never decides a status itself: it only puts the supplier's words into the bot's own words (tracking, ship date,
// out of stock, new price, …), and the same rules as a normal answer (applyReplyTo) decide what that changes. The word
// list goes first (it may have grown since the message came in), so the usual answers need no Claude.
// At most 8 messages per run; each message once (data.ai.for_at). Uses ANTHROPIC_API_KEY (Vercel).
import Anthropic from "@anthropic-ai/sdk"
import { getServiceClient } from "./supabase"
import { applyReplyTo, getCaseById, openCases, parseReply, patchCase, setCaseData, statusText, SUPPLIER_NAME, KIND, WRONG_ADDRESS, type Case, type HistoryItem, type Patch } from "./slack-cases"
import { addressAnswer, parseWords } from "./slack-words"
import { decide, type Said } from "./ai-read-rules"
import { orderKey, ordersOnHold } from "./address-rules"

const MODEL = "claude-opus-5-5"
const PER_RUN = 8
const READ_V = 2 // 2: says what kind of message it is, so a clear answer is applied (24 Dec 2026). Older open readings are read once more
const db = () => getServiceClient()

// The words applyReplyTo understands (slack-cases.ts ALIASES + slack-words.ts parseWords)
const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["meaning", "said"],
  properties: {
    said: { type: "string", enum: ["answer", "promise", "thanks", "question", "unclear"], description: "answer: they plainly say what happened, what is so, or yes/no to our request. promise: they will do or check it later, nothing is done yet. thanks: only an acknowledgement (ok, got it, thank you). question: they ask us something, need something from us, or wait for our answer. unclear: anything else, or it may be about another order or subject." },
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
    address_wrong: { type: "boolean", description: "The supplier says the customer's address is wrong or incomplete." },
    not_ours: { type: "boolean", description: "The supplier says this order is not theirs (another supplier shipped it)." },
    need_photo: { type: "boolean", description: "The supplier asks us for a photo." },
    question: { type: "string", description: "A question the supplier asks us, if any." },
  },
} as const

export type AiRead = {
  for_at: string; msg: string; meaning: string; words: Record<string, string>
  preview: string | null; patch: Patch | null; decided?: "right" | "wrong" | "auto"; decided_at?: string; said?: Said; v?: number
}

const SYSTEM = `You read one Slack message from a clothing supplier (they ship our dropshipping orders) about one case.
Their English is often short or broken ("out of shock", "will ship tmr", "can do 15.9").
Fill only the fields the message really says; leave the rest out. Never guess a tracking number, date or price.
You get the messages before it only to understand it. Read only the last message.
"will refund", "will check", "in two days" are a promise, not an answer. When you doubt between answer and something else, choose something else.
"meaning" is always one short sentence in plain English.`

function wordsFrom(j: Record<string, unknown>): Record<string, string> {
  const r: Record<string, string> = {}
  const s = (k: string) => (typeof j[k] === "string" && String(j[k]).trim() ? String(j[k]).trim() : "")
  if (s("tracking")) r.tracking = s("tracking")
  if (s("ship_date")) r.ship_date = s("ship_date")
  if (j.out_of_stock === true) r.problem = "out of stock"
  if (s("parcel_status")) r.parcel_status = s("parcel_status")
  if (s("next_step")) r.next_step = s("next_step")
  if (s("supplier_confirmed")) r.supplier_confirmed = s("supplier_confirmed") === "No" && s("cant") ? `No, ${s("cant")}` : s("supplier_confirmed")
  if (j.resend === true) r.fix = "Resend"
  if (s("fee")) r.fee = s("fee")
  if (j.address_wrong === true) r.address_wrong = "1"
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

// The supplier's newest line in the case, in their own words ("USAdrop in Slack (not in the thread): sorry,it shipped")
const bySupplier = (c: Case) => { const S = SUPPLIER_NAME[c.supplier]; return (h: HistoryItem) => h.by === S || h.text.startsWith(`${S}:`) || h.text.startsWith(`${S} `) }
const lastOf = (c: Case) => [...(c.history || [])].reverse().find(bySupplier(c))
const wordsOf = (h: HistoryItem) => h.text.replace(/^[^:]{1,60}:\s*/, "").slice(0, 1500)

// What our team wrote before it, without the customer's address (Claude doesn't need it)
const noAddress = (t: string) => (addressAnswer(t)?.address || /\b(?:street|city|town|country|postal|post\s?code|zip)\b[^:\n]{0,15}:/i.test(t) ? "(gives the customer's address)" : t)

// What an answer changes. "Incorrect address" on an order whose address is already being checked changes nothing: that case
// is on Angel's list and holds this one. Without such a case, customer service gets it here.
function effect(c: Case, words: Record<string, string>, held: Set<string>): { patch: Patch | null; known: boolean } {
  if (words.address_wrong && !words.tracking && (c.kind === "address" || c.kind === "not_shipped" || c.kind === "order_quote")) {
    const known = c.kind === "address" || held.has(orderKey(c.store, c.order_number))
    return { known, patch: known ? null : { set: { Problem: WRONG_ADDRESS }, status: "waiting_cs", note: "the address is wrong: get the right one from the customer", by: SUPPLIER_NAME[c.supplier] } }
  }
  return { known: false, patch: Object.keys(words).length ? applyReplyTo(c, words, true, undefined) : null }
}

// Applies a clear answer, or takes "got it" off the list. On the case as it is now: Claude takes seconds, and a newer line or
// a closed case means this reading is no longer about the last word (then nothing happens, the next run reads again).
async function settle(id: number, at: string, words: Record<string, string>, ai: AiRead, held: Set<string>): Promise<"apply" | "read" | "ask" | "old"> {
  const c = await getCaseById(id)
  const last = c && lastOf(c)
  if (!c || !last || last.at !== at || c.closed_at) return "old"
  const { patch, known } = effect(c, words, held)
  const d = decide({ said: ai.said || "unclear", words, patch, msg: wordsOf(last), c, last, known })
  const reading: AiRead = { ...ai, words, patch, preview: previewOf(c, patch) }
  if (d === "ask") { await setCaseData(id, { ai: reading }); return d }
  const done: AiRead = { ...reading, decided: "auto", decided_at: new Date().toISOString() }
  // Also flagged for another reason (2 days with customer service, the customer answered): that flag stays
  const other = d === "read" && !!(c.data.customer_late || c.data.replied_at)
  await patchCase(c, { ...(d === "apply" ? patch! : {}), data: { ...(d === "apply" ? patch!.data || {} : {}), ai: done }, needs_look: other, ...(d === "apply" ? { overdue: false } : {}), by: "bot", log: `read by itself: ${ai.meaning}` })
  return d
}

export async function aiReadUnclear(until = Infinity): Promise<{ applied: number; read: number; asked: number; errors: string[] }> { // read = nothing to change
  const errors: string[] = []
  const n = { read: 0, applied: 0, asked: 0 }
  // Not the out-of-stock messages: those only need "Back in stock" or "Still out", which are buttons there already
  const { data, error } = await db().from("slack_cases").select("*").is("closed_at", null).eq("needs_look", true).neq("kind", "stock").order("updated_at", { ascending: false }).limit(100)
  if (error) return { ...n, errors: [error.message] }
  const todo = ((data || []) as Case[]).flatMap((c) => {
    const last = lastOf(c), ai = c.data.ai as AiRead | undefined
    return last && (ai?.for_at !== last.at || (!ai.decided && ai.v !== READ_V)) ? [{ c, last }] : []
  })
  if (!todo.length) return { ...n, errors }
  const held = ordersOnHold(await openCases(["address"]))
  const forClaude: typeof todo = []
  for (const x of todo) {
    // The word list first: it reads the usual answers without Claude, also when Claude can't be reached
    const msg = wordsOf(x.last), words = { ...parseWords(msg), ...parseReply(msg) }
    try {
      const { patch, known } = effect(x.c, words, held)
      const ai: AiRead = { for_at: x.last.at, msg: msg.slice(0, 500), meaning: msg.replace(/<@[^>]*>/g, "").trim().slice(0, 200), words, preview: null, patch, said: "answer", v: READ_V }
      // A question goes past the word list: "The COG is $52.90. Should we cancel the order?" needs an answer, not only a price
      if ((patch || known) && !/[?？]/.test(msg) && decide({ said: "answer", words, patch, msg, c: x.c, last: x.last, known }) !== "ask") {
        const d = await settle(x.c.id, x.last.at, words, ai, held)
        if (d === "apply") n.applied++
        else if (d === "read") n.read++
        if (d !== "ask") continue
      }
    } catch (e) { errors.push(`case ${x.c.id}: ${e instanceof Error ? e.message : String(e)}`); continue }
    forClaude.push(x)
  }
  if (!forClaude.length) return { ...n, errors }
  if (!process.env.ANTHROPIC_API_KEY) return { ...n, errors: [...errors, "ANTHROPIC_API_KEY is not set"] }
  const client = new Anthropic()
  for (const { c, last } of forClaude.slice(0, PER_RUN)) {
    if (Date.now() > until) break // the rest next run
    const msg = wordsOf(last)
    const before = (c.history || []).filter((h) => Date.parse(h.at) < Date.parse(last.at) && (bySupplier(c)(h) || /^(team|keano|angel|owner)\b/i.test(h.by))).slice(-4).map((h) => `${bySupplier(c)(h) ? "Supplier" : "Us"}: ${noAddress(wordsOf(h)).slice(0, 300)}`)
    try {
      const res = await client.beta.messages.create({
        model: MODEL,
        max_tokens: 2000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        output_config: { effort: "low", format: { type: "json_schema", schema: SCHEMA } },
        system: SYSTEM,
        messages: [{ role: "user", content: `Case: ${KIND[c.kind as keyof typeof KIND]?.label || c.kind} — ${c.title}\nWhat we asked: ${c.fields.map((f) => `${f.k}: ${f.v}`).join(" | ").slice(0, 800)}${before.length ? `\n\nMessages before it:\n${before.join("\n")}` : ""}\n\nThe supplier's last message:\n${msg}` }],
      } as unknown as Anthropic.Beta.MessageCreateParamsNonStreaming)
      if ((res.stop_reason as string) === "refusal") { errors.push(`case ${c.id}: Claude declined`); continue }
      const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text").map((b) => b.text).join("")
      const j = JSON.parse(text) as Record<string, unknown>
      // A cancel or change is judged on their own sentence too ("we did not charge for it")
      const words = { ...wordsFrom(j), ...(c.kind === "change" ? { raw: msg } : {}) }
      const ai: AiRead = { for_at: last.at, msg: msg.slice(0, 500), meaning: String(j.meaning || "").slice(0, 300), words, preview: null, patch: null, said: j.said as Said, v: READ_V }
      const d = await settle(c.id, last.at, words, ai, held)
      if (d === "apply") n.applied++
      else if (d === "read") n.read++
      else if (d === "ask") n.asked++
    } catch (e) { errors.push(`case ${c.id}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { ...n, errors }
}
