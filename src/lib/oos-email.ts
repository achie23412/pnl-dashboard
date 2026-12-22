// Out of stock on an order: the customer email sent from the dashboard (owner, 18 Dec 2026: "can we automate the sent
// email to customer and put a note for angel that we emailed customer and she should let us know what customer wants
// in slack", then "in slack channels with usadrop"). Server only.
//   1. The email (lib/supplier-issues.ts oosEmailFor) is filled from the Shopify order: first name, what the customer
//      paid for the item, other items. Missing data = not sent.
//   2. Sent from the store's own CommsLayer email inbox as a new conversation, assigned to Angel (CommsLayer agent
//      "Customer Support Team"), Pending until the customer replies. Conversations with a teammate assigned don't get
//      CommsLayer's AI agent. USAdrop's similar-item photos go along as attachments.
//   3. A private note for Angel in that conversation, then the sent message is read back (status not "failed").
//   4. Angel's note goes in the order's thread in the USAdrop chat (#usadrop-open-orders): the order's open case if it
//      has one, else a new "Hold: out of stock" case. Angel answers there; the thread is read back like every case.
// Sent once per issue: claimed in todos (auto_key "oos-email:<issue id>") before sending, removed again only when
// nothing went out. What was sent is kept in sync_status "oos-email:<issue id>".
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"
import { cl, clSend, commslayerTokens, conversationUrl, inboxNames, storeFromName, type ClMessage } from "@/lib/commslayer"
import { type SupplierIssue, type OosOrderFacts, oosEmailFor, oosAskText, OOS_SLACK_NOTE } from "@/lib/supplier-issues"
import { getCase, openCase, patchCase, syncToSlack, type Case } from "@/lib/slack-cases"
import { slackPaused } from "@/lib/coach-report"
import { brand } from "@/lib/case-sources"

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "")
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
const orderOf = (it: Pick<SupplierIssue, "order_number">) => digits((it.order_number || "").split(/[,\s]+/).find((x) => /\d/.test(x)))
// Angel in CommsLayer (agent "Customer Support Team", read 18 Dec 2026) and in Slack
const ANGEL_AGENT = Number(process.env.COMMSLAYER_ANGEL_AGENT_ID) || 20644
const ANGEL_SLACK = process.env.SLACK_ANGEL_MENTION || "<@U0CQCVDPWTW>"
export const OOS_NEEDS = ["conversations:write", "messages:write"]
const KV = (id: number) => `oos-email:${id}`
const KA = (id: number) => `oos-slack:${id}` // "Ask Angel in Slack" (she emails the customer herself)

export type OosSent = { at: string; conversation_id: number; display_id: number; url: string; inbox: string; case_id: number | null; slack_error?: string | null }

// ---- The Shopify order ----
type Money = { amount: string }
type Line = { title: string; variant_title: string | null; quantity: number; price: string; price_set?: { presentment_money?: Money }; discount_allocations?: { amount: string; amount_set?: { presentment_money?: Money } }[]; product_id: number | null }
type Person = { first_name?: string | null; last_name?: string | null; name?: string | null } | null
type ShopOrder = { id: number; name: string; email: string | null; currency: string; presentment_currency?: string; customer?: Person & { email?: string | null }; shipping_address?: Person; billing_address?: Person; line_items: Line[]; fulfillment_status: string | null; cancelled_at: string | null }

export async function orderFacts(it: SupplierIssue): Promise<{ facts: OosOrderFacts; contactName: string | null; orderId: string } | { error: string }> {
  const cfg = SHOPIFY_STORES[it.store]
  const n = orderOf(it)
  if (!cfg || !n) return { error: "No store or order number on this issue" }
  const token = await getShopifyToken(cfg.domain, cfg.envKey).catch(() => null)
  if (!token) return { error: `No Shopify token for ${it.store}` }
  const res = await fetch(`https://${cfg.domain}/admin/api/2024-10/orders.json?status=any&name=${encodeURIComponent(`#${n}`)}&fields=id,name,email,currency,presentment_currency,customer,shipping_address,billing_address,line_items,fulfillment_status,cancelled_at`, {
    headers: { "X-Shopify-Access-Token": token }, cache: "no-store", signal: AbortSignal.timeout(10000),
  }).catch(() => null)
  if (!res?.ok) return { error: `Shopify order #${n}: HTTP ${res?.status ?? "no answer"}` }
  const o = (((await res.json()).orders || []) as ShopOrder[]).find((x) => digits(x.name) === n)
  if (!o) return { error: `Order #${n} not found in ${it.store}` }
  const pres = !!o.presentment_currency && o.presentment_currency !== o.currency
  const lines = (o.line_items || []).filter((l) => !/insurance|protection|shipping|\btip\b/i.test(l.title))
  // The out-of-stock line: by product id, else by title; the variant decides between lines of the same product
  const pid = digits(String(it.product_id || "").split("/").pop())
  const short = norm(it.product_name.split(/\s+[–—-]\s+/)[0])
  let cands = pid ? lines.filter((l) => String(l.product_id || "") === pid) : []
  if (!cands.length) cands = lines.filter((l) => { const t = norm(l.title); return t === norm(it.product_name) || t === short || norm(it.product_name).startsWith(t) || t.startsWith(short) })
  if (cands.length > 1 && it.variant) { const v = norm(it.variant); const byV = cands.filter((l) => norm(l.variant_title || "") === v); if (byV.length) cands = byV }
  const line = cands.length === 1 ? cands[0] : null // two lines left = we can't tell which: missing, never a guess
  const num = (m: Money | undefined, fallback: string) => parseFloat(pres && m ? m.amount : fallback) || 0
  const paid = line ? Math.round((num(line.price_set?.presentment_money, line.price) * line.quantity - (line.discount_allocations || []).reduce((s, d) => s + num(d.amount_set?.presentment_money, d.amount), 0)) * 100) / 100 : 0
  const first = [o.customer?.first_name, o.shipping_address?.first_name, o.billing_address?.first_name].map((x) => String(x || "").trim()).find((x) => x && !x.includes("@")) || null
  const full = [o.customer, o.shipping_address].map((p) => (p ? (p.name || [p.first_name, p.last_name].filter(Boolean).join(" ")).trim() : "")).find(Boolean) || null
  return {
    orderId: String(o.id),
    contactName: full,
    facts: {
      firstName: first, email: o.email || o.customer?.email || null, currency: (pres ? o.presentment_currency : o.currency) || o.currency,
      item: line ? { title: line.title, variant: line.variant_title, qty: line.quantity, paid } : null,
      otherItems: line ? lines.filter((l) => l !== line).length : 0,
      cancelled: !!o.cancelled_at, fulfilled: o.fulfillment_status === "fulfilled",
    },
  }
}

// ---- The store's CommsLayer email inbox ----
type Target = { token: string; accountId: number; inboxId: number; inbox: string; scopes: string[] | null }
const inboxCache = new Map<string, { at: number; r: { target?: Target; error?: string } }>()
export async function inboxFor(store: string): Promise<{ target?: Target; error?: string }> {
  const hit = inboxCache.get(store)
  if (hit && Date.now() - hit.at < 600_000) return hit.r
  const r = await findInbox(store)
  if (r.target) inboxCache.set(store, { at: Date.now(), r })
  return r
}
async function findInbox(store: string): Promise<{ target?: Target; error?: string }> {
  const tokens = commslayerTokens()
  if (!tokens.length) return { error: "COMMSLAYER_TOKEN isn't set in Vercel" }
  const errors: string[] = []
  for (const { name, token } of tokens) {
    try {
      const acc = (await cl<{ data: { id: number; name: string; token?: { scopes?: string[] } } }>(token, "/account")).data
      const scopes = Array.isArray(acc.token?.scopes) ? acc.token!.scopes! : null
      let inboxes: { id: number; name: string; channel_type?: string }[]
      if (!scopes || scopes.includes("inboxes:read")) inboxes = (await cl<{ data: { id: number; name: string; channel_type?: string }[] }>(token, "/inboxes", { "page[limit]": 100 })).data || []
      else {
        const to = new Date().toISOString().slice(0, 10), from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
        inboxes = Array.from(inboxNames(await cl<unknown>(token, "/reports/inboxes", { from_date: from, to_date: to }))).map(([id, n]) => ({ id, name: n }))
      }
      const inbox = inboxes.find((i) => storeFromName(i.name) === store && !/old|import/i.test(i.name) && (!i.channel_type || /email/i.test(i.channel_type)))
      if (inbox) return { target: { token, accountId: acc.id, inboxId: inbox.id, inbox: inbox.name, scopes } }
    } catch (e) { errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  return { error: `No CommsLayer email inbox for ${store}${errors.length ? ` (${errors.join("; ").slice(0, 300)})` : ""}` }
}
export const missingScopes = (t: Target) => (t.scopes ? OOS_NEEDS.filter((s) => !t.scopes!.includes(s)) : [])

// ---- Angel's note in the order's USAdrop thread ----
async function angelNote(it: SupplierIssue, line = `${ANGEL_SLACK} ${OOS_SLACK_NOTE}`, log = "out-of-stock email sent from the dashboard: Angel tells us the customer's answer here"): Promise<{ case: Case | null; error: string | null }> {
  const order = orderOf(it)
  const key = `${it.store}|${order}`
  try {
    let c: Case | null = null
    for (const kind of ["not_shipped", "order_quote", "change"] as const) {
      const x = await getCase(kind, key)
      if (x && !x.closed_at && (!c || (!c.ts && x.ts))) c = x
    }
    if (c) {
      const stock = (c.kind === "not_shipped" || c.kind === "order_quote") && !c.fields.some((f) => f.k === "Problem")
      c = await patchCase(c, { line, status: "waiting_customer", note: "out of stock: customer is choosing", ...(stock ? { set: { Problem: "out of stock" } } : {}), log })
    } else {
      const item = `${it.product_name}${it.variant ? ` (${it.variant})` : ""}`.slice(0, 200)
      const title = `Order #${order} (${brand(it.store)}) — Hold: out of stock`
      const fields = [{ k: "Request", v: "Hold" }, { k: "Current order", v: item }, { k: "Reason", v: "out of stock: we're asking the customer" }, { k: "Supplier confirmed", v: "-" }, { k: "Action required", v: "USAdrop, hold this order. Don't ship anything until we reply in this thread" }]
      // This order had a change case before that is closed (e.g. another item logged as out of stock): open it again. A
      // closed case is never posted, so Angel was "asked" while nothing went out (audit, 22 Dec 2026)
      const old = await getCase("change", key)
      if (old?.closed_at) {
        c = await patchCase(old, { title, fields, status: "waiting_customer", note: "out of stock: customer is choosing", line, log,
          data: { dashboard_only: undefined, issue_id: it.id, base_at: new Date().toISOString(), ...(old.ts ? {} : { outbox: [] }) } }) // never posted: no old lines along with it
      } else {
        const r = await openCase({
          kind: "change", key, supplier: "usadrop", store: it.store, order_number: order, product: it.product_name, title, fields,
          status: "waiting_customer", firstLines: [line], data: { issue_id: it.id },
        })
        if (!r.created && r.case.closed_at) throw new Error("this order's older Slack case is closed, please try again")
        c = r.case
      }
    }
    // Post now (this one case only; the Slack pause still holds it back)
    if (await slackPaused()) return { case: c, error: "Slack posting is paused: it goes out when the pause is off" }
    const r = await syncToSlack(c)
    return { case: c, error: r.error || null }
  } catch (e) { return { case: null, error: e instanceof Error ? e.message : String(e) } }
}

// ---- What was sent (for the page) ----
type SlackState = { posted: boolean; replies: { at: string; text: string }[] }
// The case's Slack post and the team's replies in its thread after `since` (Angel's answers)
async function caseState(caseId: number | null, since: string): Promise<SlackState> {
  if (!caseId) return { posted: false, replies: [] }
  const { data: c } = await getServiceClient().from("slack_cases").select("ts,history").eq("id", caseId).maybeSingle()
  return {
    posted: !!c?.ts,
    replies: ((c?.history || []) as { at: string; by: string; text: string }[]).filter((h) => h.by !== "bot" && h.at > since && /^team: /.test(h.text)).map((h) => ({ at: h.at, text: h.text.replace(/^team: /, "").slice(0, 500) })),
  }
}
export async function oosSent(id: number): Promise<(OosSent & { slack: SlackState }) | null> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", KV(id)).maybeSingle()
  const s = data?.result as OosSent | null
  if (!s?.conversation_id) return null
  return { ...s, slack: await caseState(s.case_id, s.at) }
}

// ---- Ask Angel in Slack (she emails the customer herself; the CommsLayer send isn't needed) ----
export type OosAsked = { at: string; case_id: number | null; slack_error: string | null }
export async function oosAsked(id: number): Promise<(OosAsked & { slack: SlackState }) | null> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", KA(id)).maybeSingle()
  const s = data?.result as OosAsked | null
  if (!s?.at) return null
  return { ...s, slack: await caseState(s.case_id, s.at) }
}
export const askAngelText = (it: SupplierIssue) => oosAskText(it, orderOf(it), brand(it.store))
export async function askAngel(it: SupplierIssue): Promise<{ ok: true; asked: OosAsked } | { ok: false; error: string }> {
  if (await oosSent(it.id)) return { ok: false, error: "The customer was already emailed from the dashboard for this issue" }
  const db = getServiceClient()
  const now = new Date().toISOString()
  // Once per issue: claimed before posting, freed again only when no case was made
  const claim = await db.from("todos").insert({ auto_key: KA(it.id), label: `Asked Angel in Slack: out of stock on ${it.store} #${orderOf(it)} (USAdrop issue #${it.id})`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
  if (claim.error) return { ok: false, error: "Angel was already asked in Slack for this issue" }
  const note = await angelNote(it, `${ANGEL_SLACK} ${askAngelText(it)}`, "asked Angel from the dashboard to email the customer: different item or refund")
  if (!note.case) {
    await db.from("todos").delete().eq("auto_key", KA(it.id))
    return { ok: false, error: `Not posted: ${note.error || "no Slack case"}` }
  }
  const asked: OosAsked = { at: now, case_id: note.case.id, slack_error: note.error }
  await db.from("sync_status").upsert({ key: KA(it.id), ran_at: now, ok: !note.error, result: asked }, { onConflict: "key" })
  return { ok: true, asked }
}

// ---- Send ----
export async function sendOosEmail(it: SupplierIssue, subject: string, body: string): Promise<{ ok: true; sent: OosSent } | { ok: false; error: string }> {
  if (await oosAsked(it.id)) return { ok: false, error: "Angel was asked in Slack to email this customer already: no second email" }
  if (/\[[A-Z][A-Z +]*\]/.test(`${subject}\n${body}`)) return { ok: false, error: "The email still has a [PLACEHOLDER]: fill it in first" }
  const of = await orderFacts(it)
  if ("error" in of) return { ok: false, error: of.error }
  const { missing } = oosEmailFor(it, of.facts)
  if (missing.length) return { ok: false, error: `Not sent: ${missing.join("; ")}` }
  const t = await inboxFor(it.store)
  if (!t.target) return { ok: false, error: t.error || "No CommsLayer inbox" }
  const need = missingScopes(t.target)
  if (need.length) return { ok: false, error: `The CommsLayer key in Vercel can't send yet: it needs ${need.join(" and ")}` }
  const db = getServiceClient()
  const now = new Date().toISOString()
  const claim = await db.from("todos").insert({ auto_key: KV(it.id), label: `Out-of-stock email for ${it.store} #${orderOf(it)} (USAdrop issue #${it.id})`.slice(0, 300), source: "auto", date: now.slice(0, 10), done: true, done_at: now })
  if (claim.error) return { ok: false, error: "This email was already sent (or is being sent) for this issue" }
  const { token, accountId, inboxId, inbox } = t.target
  type Conv = { data: { id: number; display_id: number } }
  let conv: Conv["data"] | null = null
  let emailed = false
  try {
    // USAdrop's similar-item photos (max 3) go along as attachments
    const photos = (it.photos || []).filter((p) => p.kind === "alternative").slice(0, 3)
    const files: { blob: Blob; name: string }[] = []
    for (const p of photos) {
      const { data: f } = await db.storage.from("supplier-issues").download(p.path)
      if (f) files.push({ blob: f, name: p.name || p.path.split("/").pop() || "similar-item.jpg" })
    }
    if (photos.length && files.length !== photos.length) throw new Error("Couldn't load USAdrop's similar-item photo, so nothing was sent")
    const base = { inbox_id: inboxId, contact_email: of.facts.email, ...(of.contactName ? { contact_name: of.contactName } : {}), subject, status: "pending" }
    const create = (assign: boolean) => clSend<Conv>(token, "/conversations", {
      conversation: { ...base, ...(assign ? { assignee_id: ANGEL_AGENT } : {}) },
      ...(files.length ? {} : { message: { content: body, message_type: "outgoing" } }),
    })
    // An unknown agent id is a validation error before anything is sent: then once more without assigning
    conv = (await create(true).catch((e) => (/assignee/i.test(String(e)) ? create(false) : Promise.reject(e)))).data
    emailed = !files.length
    if (files.length) {
      const fd = new FormData()
      fd.append("message[content]", body)
      fd.append("message[message_type]", "outgoing")
      for (const f of files) fd.append("message[attachments][]", f.blob, f.name)
      await clSend(token, `/conversations/${conv.id}/messages`, fd)
      emailed = true
    }
  } catch (e) {
    // Nothing went out: free the claim so it can be tried again (an empty conversation may stay in CommsLayer)
    if (!emailed) await db.from("todos").delete().eq("auto_key", KV(it.id))
    const msg = e instanceof Error ? e.message : String(e)
    return { ok: false, error: /usage_billing_required|usage_budget_exhausted/.test(msg) ? `CommsLayer refused to send: ${msg.match(/usage_\w+/)?.[0]} (the CommsLayer plan's sending budget)` : msg.slice(0, 300) }
  }
  if (!conv) return { ok: false, error: "CommsLayer returned no conversation" }
  const url = conversationUrl(accountId, conv.display_id)
  // Angel's private note in the conversation; then read the email back
  const errors: string[] = []
  await clSend(token, `/conversations/${conv.id}/messages`, { message: { content: `Out of stock on order #${orderOf(it)} (USAdrop issue on the dashboard). When the customer answers, tell us in Slack in the order's thread in #usadrop-open-orders what they want: the similar item, another product (with its link) or a refund. Don't refund or change the order yourself.`, private: true } })
    .catch((e) => errors.push(`note for Angel: ${e instanceof Error ? e.message : String(e)}`))
  const msgs = (await cl<{ data: (ClMessage & { status?: string })[] }>(token, `/conversations/${conv.id}/messages`, { "page[limit]": 20 }).catch(() => ({ data: [] }))).data || []
  const sentMsg = msgs.find((m) => m.message_type === "outgoing" && !m.private)
  if (!sentMsg) errors.push("read-back: the email isn't in the conversation")
  else if (sentMsg.status === "failed") errors.push("read-back: CommsLayer marked the email as failed")
  const note = await angelNote(it)
  const sent: OosSent = { at: now, conversation_id: conv.id, display_id: conv.display_id, url, inbox, case_id: note.case?.id ?? null, slack_error: [note.error, ...errors].filter(Boolean).join("; ") || null }
  await db.from("sync_status").upsert({ key: KV(it.id), ran_at: now, ok: !sent.slack_error, result: sent }, { onConflict: "key" })
  if (sentMsg?.status === "failed") return { ok: false, error: `CommsLayer marked the email as failed: open it in CommsLayer (${url})` }
  return { ok: true, sent }
}
