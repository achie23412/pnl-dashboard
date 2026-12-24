// The customer's emails with us (CommsLayer) for a chargeback: finds the contact by email in every
// CommsLayer account, then the conversations of that contact and their public messages.
// CommsLayer can't list conversations per contact, so recent conversations are scanned (capped,
// to stay inside its 60 calls/minute). Read-only.
import { cl, clAll, commslayerTokens, conversationUrl, type ClContact, type ClConversation, type ClMessage } from "@/lib/commslayer"

export type CommsMessage = { at: string; from: "customer" | "us"; text: string }
export type CommsThread = { subject: string | null; createdAt: string; url: string; messages: CommsMessage[] }
export type CustomerComms = { found: boolean; threads: CommsThread[]; note: string | null }

const clean = (html: string) =>
  String(html || "")
    .replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .split("\n").filter((l) => !/^\s*(on .+ wrote:|>)/i.test(l)).join(" ")
    .replace(/\s+/g, " ").trim()

// Address errors (owner, 18 Dec 2026: "for this you can also automatic check in commslayer"): did customer service
// email the customer about the address, and did the customer answer? One pass for all open address cases: the recent
// conversations once per CommsLayer token, then per case the contact by email and the messages of that contact's
// conversations (about 40 calls for 10 cases, inside CommsLayer's 60 a minute). An email "about the address" = one of
// ours, after the case opened (a day of slack), that is about the address. Only the order number isn't enough (24 Dec
// 2026): the AI agent's answer to "where is my order" would count as "the customer is asked", and nobody asks. Read-only.
const ABOUT_ADDRESS = /add?res|street|house\s*number|post\s*code|\bzip\b/i
export type AddressComms = { emailed_at: string | null; replied_at: string | null; url: string | null }
export async function addressCaseComms(cases: { id: number; email: string; order: string; since: string }[]): Promise<{ found: Map<number, AddressComms>; error: string | null }> {
  const found = new Map<number, AddressComms>()
  const tokens = commslayerTokens()
  if (!cases.length || !tokens.length) return { found, error: tokens.length ? null : "COMMSLAYER_TOKEN isn't set" }
  try {
    for (const { token } of tokens) {
      const convs = [
        ...(await clAll<ClConversation>(token, "/conversations", { "filter[status]": "open" }, 3)),
        ...(await clAll<ClConversation>(token, "/conversations", { "filter[status]": "pending" }, 2)),
        ...(await clAll<ClConversation>(token, "/conversations", { "filter[status]": "resolved" }, 6)),
      ]
      for (const c of cases) {
        if (found.get(c.id)?.emailed_at || !c.email) continue
        const from = Date.parse(c.since) - 86400000
        const ids = new Set(((await cl<{ data: ClContact[] }>(token, "/contacts/search", { email: c.email })).data || []).map((x) => x.id))
        const mine = convs.filter((v) => ids.has(v.contact_id) && Date.parse(v.last_activity_at) >= from).slice(0, 3)
        let emailed: string | null = null, replied: string | null = null, url: string | null = null
        for (const v of mine) {
          const msgs = ((await cl<{ data: ClMessage[] }>(token, `/conversations/${v.id}/messages`, { "page[limit]": 100 })).data || [])
            .filter((m) => !m.private && Date.parse(m.created_at) >= from).sort((a, b) => a.created_at.localeCompare(b.created_at))
          const ours = msgs.find((m) => m.message_type === "outgoing" && ABOUT_ADDRESS.test(clean(m.content)))
          if (!ours || (emailed && emailed <= ours.created_at)) continue
          emailed = ours.created_at
          replied = msgs.find((m) => m.message_type === "incoming" && m.created_at > ours.created_at)?.created_at || null
          url = conversationUrl(v.account_id, v.display_id)
        }
        if (emailed) found.set(c.id, { emailed_at: emailed, replied_at: replied, url })
      }
    }
    return { found, error: null }
  } catch (e) {
    // Rate limit or an error: what was found so far counts, the rest is checked at the next run
    return { found, error: e instanceof Error ? e.message : String(e) }
  }
}

export async function customerComms(email: string): Promise<CustomerComms> {
  const tokens = commslayerTokens()
  if (!email) return { found: false, threads: [], note: "The order has no customer email." }
  if (!tokens.length) return { found: false, threads: [], note: "COMMSLAYER_TOKEN isn't set, so customer emails couldn't be read." }
  const threads: CommsThread[] = []
  const errors: string[] = []
  for (const { token } of tokens) {
    try {
      const contacts = (await cl<{ data: ClContact[] }>(token, "/contacts/search", { email })).data || []
      if (!contacts.length) continue
      const ids = new Set(contacts.map((c) => c.id))
      // Open/pending first (small), then the most recent resolved ones
      const convs = [
        ...(await clAll<ClConversation>(token, "/conversations", { "filter[status]": "open" }, 3)),
        ...(await clAll<ClConversation>(token, "/conversations", { "filter[status]": "pending" }, 2)),
        ...(await clAll<ClConversation>(token, "/conversations", { "filter[status]": "resolved" }, 6)),
      ].filter((c) => ids.has(c.contact_id))
      for (const c of convs.slice(0, 6)) {
        const msgs = (await cl<{ data: ClMessage[] }>(token, `/conversations/${c.id}/messages`, { "page[limit]": 100 })).data || []
        const messages = msgs
          .filter((m) => !m.private && (m.message_type === "incoming" || m.message_type === "outgoing"))
          .map((m) => ({ at: m.created_at, from: (m.message_type === "incoming" ? "customer" : "us") as CommsMessage["from"], text: clean(m.content).slice(0, 600) }))
          .filter((m) => m.text)
          .sort((a, b) => a.at.localeCompare(b.at))
        if (messages.length) threads.push({ subject: c.subject, createdAt: c.created_at, url: conversationUrl(c.account_id, c.display_id), messages })
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }
  threads.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  return {
    found: threads.length > 0,
    threads,
    note: errors.length ? `CommsLayer: ${errors.join("; ")}` : threads.length ? null : "No conversations with this customer found in CommsLayer (recent conversations checked).",
  }
}
