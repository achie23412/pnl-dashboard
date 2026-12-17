// Slack → dashboard for messages that are NOT in a case's thread (server only). Owner, 17 Dec 2026: "read slack back
// also … then we shouldn't keep sending reminders etc". Celine-USAdrop wrote "#1169 This order wasn't quoted because we
// cancelled it as requested" as a new message in #usadrop-open-orders; Angel had asked for the cancel the same way on
// 14 and 15 Dec. The #1169 case only read its own thread, so it kept asking USAdrop to ship.
//
// Every 15 minutes (case quick run) and the moment Slack sends the message (/api/slack/events), the supplier order chats
// are read: every new message (and every reply in a thread that isn't a case) that names an order number goes to that
// order's open case, exactly like a reply in its thread:
//   - the supplier says it cancelled the order → the case closes as cancelled (no more reminders), the order is marked
//     cancelled at the supplier (supplier-cancels.ts: no COGS, a to-do while Shopify still shows it paid)
//   - the supplier's other words (tracking, ship date, out of stock, lost, …) → the same handling as a thread reply
//   - our team asks the supplier to cancel the whole order → the case stops chasing the supplier (status checking)
//     until the supplier confirms; a cancel of part of an order is only noted on the case
// Nothing is posted in Slack from here; the case messages update through the normal case run.
import { getServiceClient } from "./supabase"
import { slackApi } from "./coach-report"
import { channelId } from "./slack-channels"
import { patchCase, applyReplyTo, parseWords, parseReply, isInternal, knowPeople, SUPPLIER_NAME, channelNameFor, type Case, type Topic } from "./slack-cases"
import { markSupplierCancelled } from "./supplier-cancels"

type Supplier = "usadrop" | "shipgoods"
type Msg = {
  ts: string; user?: string; bot_id?: string; subtype?: string; text?: string; thread_ts?: string; reply_count?: number; latest_reply?: string
  team?: string; user_team?: string; user_profile?: { display_name?: string; real_name?: string; name?: string; team?: string; is_restricted?: boolean; is_ultra_restricted?: boolean }
  files?: { mimetype?: string; filetype?: string; url_private?: string; permalink?: string }[]
}
type State = { since: string; done: Record<string, string[]> }

const KV = "slack-channel-read"
const TOPICS: Topic[] = ["order-status", "order-updates", "address-errors"] // order changes share #open-orders
const WINDOW_DAYS = 4
const ORDER_KINDS = ["not_shipped", "order_quote", "stuck", "address", "change"]
const db = () => getServiceClient()
const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
const low = (s: string) => s.replace(/[’‘`]/g, "'").toLowerCase()
// A person's message: a photo or file with text comes as subtype file_share, "also send to channel" as thread_broadcast
export const isPersonMsg = (m: { bot_id?: string; subtype?: string; user?: string }) =>
  !m.bot_id && !!m.user && (!m.subtype || m.subtype === "file_share" || m.subtype === "thread_broadcast")
const dayOf = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })

// "#1169", "order 1169", or a message that starts with the number ("@Celine 1169 - cancel order")
export function orderNumbersIn(text: string): string[] {
  const t = text.replace(/<[@!#][^>]*>/g, " ")
  const out = new Set<string>()
  for (const m of Array.from(t.matchAll(/#\s?(\d{3,6})\b/g))) out.add(m[1])
  for (const m of Array.from(t.matchAll(/\border\s*(?:no\.?|number)?\s*#?\s?(\d{3,6})\b/gi))) out.add(m[1])
  const lead = t.match(/^[\s,:-]*(?:(?:hi|hello|dear)\b[\s,]*)?(?:team\b[\s,:-]*)?(\d{3,6})\b/i)
  if (lead) out.add(lead[1])
  return Array.from(out)
}

// The supplier says the order IS cancelled (not "can't cancel", "not cancelled yet", "already shipped")
export function saysCancelled(text: string): boolean {
  const t = low(text)
  if (!/\bcancel+ed\b|\bcancel+ation (is |was )?(done|completed)\b/.test(t)) return false
  return !/(can't|cannot|can not|unable to|not able to|couldn't|could not|won't|will not)\s+(be\s+)?cancel|\bnot\s+(been\s+|yet\s+)?cancel+ed|\b(isn't|wasn't|hasn't been|has not been|haven't)\s+(been\s+)?cancel|already\s+(been\s+)?(shipped|sent)|too late/.test(t)
}
// Our team asks the supplier to cancel ("cancel order", "please cancel"); "only one item" = part of the order
const asksCancel = (text: string) => /\bcancel\b/.test(low(text)) && !/\bcancel+ed\b/.test(low(text))
const partOnly = (text: string) => /\bonly\b|\bone item\b|\b1 item\b|\bpart of\b/.test(low(text))

const STORE_WORDS: Record<string, RegExp> = {
  "Walsh & Farley": /walsh|farley|\bw&f\b|\bw&amp;f\b/, "Carter & Collins": /carter|collins|\bc&c\b|\bc&amp;c\b/,
  "Susan & Allen": /susan|allen|\bs&a\b|\bs&amp;a\b/, "Helen Downey": /helen|downey/, LUMEGLASSES: /lum[eé]/,
}
// Two stores can have the same order number: the message must name the store then, else nothing is changed
function pickStore(cs: Case[], text: string): Case[] {
  if (new Set(cs.map((c) => c.store)).size <= 1) return cs
  const named = cs.filter((c) => c.store && STORE_WORDS[c.store]?.test(low(text)))
  return named.length && new Set(named.map((c) => c.store)).size === 1 ? named : []
}

async function loadState(): Promise<State | null> {
  const { data } = await db().from("sync_status").select("result").eq("key", KV).maybeSingle()
  return (data?.result as State | null) || null
}

async function applyMessage(m: Msg, supplier: Supplier, rootText: string | null, link: string, errors: string[]): Promise<number> {
  const text = m.text || ""
  const nums = orderNumbersIn(text).length ? orderNumbersIn(text) : rootText ? orderNumbersIn(rootText) : []
  if (!nums.length) return 0
  // Cases save the Shopify order name ("#1169"); older ones may have the bare number
  const { data } = await db().from("slack_cases").select("*").eq("supplier", supplier).in("order_number", [...nums, ...nums.map((n) => `#${n}`)]).limit(50)
  const all = ((data || []) as Case[]).filter((c) => ORDER_KINDS.includes(c.kind))
  const fromSupplier = !isInternal(m.user)
  const S = SUPPLIER_NAME[supplier]
  const at = new Date(Number(m.ts) * 1000).toISOString()
  const day = dayOf(at)
  const both = `${text} ${rootText || ""}`
  const log = `${fromSupplier ? S : "team"} in Slack (not in the thread): ${text.replace(/\s+/g, " ").slice(0, 300)}`
  let n = 0
  for (const num of nums) {
    const mine = pickStore(all.filter((c) => digits(c.order_number) === num), both)
    if (!mine.length) {
      if (all.some((c) => digits(c.order_number) === num)) errors.push(`#${num}: a Slack message names it, but more than one store has that order number and the message doesn't say which`)
      continue
    }
    if (fromSupplier && saysCancelled(text)) {
      // The order is cancelled at the supplier: every open case on it stops, and the order is marked (COGS, to-do)
      const store = mine[0].store
      if (store) {
        try { await markSupplierCancelled({ store, order: num, supplier: S, by: S, at, text: text.replace(/\s+/g, " "), link }) }
        catch (e) { errors.push(`#${num}: ${e instanceof Error ? e.message : String(e)}`) }
      }
      for (const c of mine.filter((x) => !x.closed_at)) {
        if (c.kind === "change") {
          const p = applyReplyTo(c, { raw: text, supplier_confirmed: "Yes" }, true, m.files)
          await patchCase(c, { ...(p || {}), by: S, log, supplier_replied_at: at, overdue: false, needs_look: !p })
        } else if (c.kind === "stuck") {
          await patchCase(c, { log, needs_look: true }) // already shipped: a person looks
        } else {
          await patchCase(c, { status: "cancelled", note: `${S} cancelled this order (Slack, ${day})`, by: S, log, supplier_replied_at: at, overdue: false, needs_look: false })
        }
        n++
      }
      continue
    }
    for (const c of mine.filter((x) => !x.closed_at)) {
      if (fromSupplier) {
        const p = applyReplyTo(c, { ...parseWords(text), ...parseReply(text) }, true, m.files)
        await patchCase(c, { ...(p || {}), by: S, log: `${log}${p?.status && p.status !== c.status ? ` (status → ${p.status}${p.note ? `: ${p.note}` : ""})` : ""}`, needs_look: !p, supplier_replied_at: at, overdue: false })
        n++
      } else if (asksCancel(text) && (c.kind === "not_shipped" || c.kind === "order_quote")) {
        if (partOnly(text)) await patchCase(c, { set: { "Cancel asked": `${day}, part of the order` }, log, by: "team" })
        else if (c.status === "waiting_supplier") await patchCase(c, { set: { "Cancel asked": day }, status: "checking", note: `cancel asked in Slack (${day}): waiting for ${S} to confirm`, log, by: "team" })
        else await patchCase(c, { set: { "Cancel asked": day }, log, by: "team" })
        n++
      }
    }
  }
  return n
}

// Read the supplier order chats (or one chat). Each message is handled once.
export async function readSupplierChannels(only?: string): Promise<{ read: number; applied: number; errors: string[] }> {
  const errors: string[] = []
  const prev = await loadState()
  // First run: only the last 24 hours (older messages were handled by hand before this existed)
  const state: State = prev || { since: String(Math.floor(Date.now() / 1000 - 86400)), done: {} }
  const oldest = String(Math.max(Number(state.since), Math.floor(Date.now() / 1000 - WINDOW_DAYS * 86400)))
  const chans: { id: string; supplier: Supplier }[] = []
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) {
    for (const t of TOPICS) {
      try { const id = await channelId(channelNameFor(t, s)); if (!chans.some((c) => c.id === id)) chans.push({ id, supplier: s }) } catch { /* not a channel the bot is in */ }
    }
  }
  let read = 0, applied = 0
  for (const ch of chans.filter((c) => !only || c.id === only)) {
    try {
      const hist: Msg[] = []
      let cursor: string | undefined
      for (let page = 0; page < 5; page++) {
        const r = await slackApi("conversations.history", { channel: ch.id, oldest, limit: 200, ...(cursor ? { cursor } : {}) }, false)
        hist.push(...((r.messages || []) as Msg[]))
        cursor = (r.response_metadata as { next_cursor?: string } | undefined)?.next_cursor || undefined
        if (!cursor) break
      }
      const items: { m: Msg; root: string | null }[] = []
      for (const m of hist) {
        const human = isPersonMsg(m)
        if (human) items.push({ m, root: null })
        // Replies in a person's thread (a case's thread is a bot message: readThread reads those)
        if (human && (m.reply_count || 0) > 0 && Number(m.latest_reply || 0) > Number(oldest)) {
          const rep = ((await slackApi("conversations.replies", { channel: ch.id, ts: m.ts, oldest, limit: 200 }, false)).messages || []) as Msg[]
          for (const r of rep) if (r.ts !== m.ts && isPersonMsg(r)) items.push({ m: r, root: m.text || "" })
        }
      }
      // Our team or the supplier: every writer is looked up first (the owner's messages are not the supplier's answers)
      const who = await knowPeople(items.map((x) => x.m)).catch((e) => ({ learned: 0, error: String(e) }))
      if (who.error) errors.push(`who wrote it: ${who.error}`)
      const done = new Set(state.done[ch.id] || [])
      for (const { m, root } of items.sort((a, b) => Number(a.m.ts) - Number(b.m.ts))) {
        if (done.has(m.ts) || Number(m.ts) < Number(state.since)) continue
        read++
        const link = `https://slack.com/archives/${ch.id}/p${m.ts.replace(".", "")}`
        try { applied += await applyMessage(m, ch.supplier, root, link, errors) } catch (e) { errors.push(`${link}: ${e instanceof Error ? e.message : String(e)}`) }
        done.add(m.ts)
      }
      state.done[ch.id] = Array.from(done).filter((ts) => Number(ts) > Date.now() / 1000 - (WINDOW_DAYS + 1) * 86400)
    } catch (e) { errors.push(`${ch.supplier} ${ch.id}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  await db().from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: !errors.length, result: state }, { onConflict: "key" })
  return { read, applied, errors: errors.slice(0, 20) }
}

// Slack event: is this one of the supplier order chats?
export async function isSupplierOrderChannel(channel: string): Promise<boolean> {
  for (const s of ["usadrop", "shipgoods"] as Supplier[]) for (const t of TOPICS) {
    try { if ((await channelId(channelNameFor(t, s))) === channel) return true } catch { /* not in it */ }
  }
  return false
}
