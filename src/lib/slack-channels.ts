// Supplier Slack channels (server only). Owner, 11 Dec 2026: the ORDER NUMBER decides the chat. Orders before a
// store's USAdrop switch order (Store Settings) stay with ShipGoods (#address-errors, #open-orders, …); from the
// switch order on they go to USAdrop's twin channel (#usadrop-address-errors, …). Lumé always ships via ShipGoods.
// The bot (PnL Coach Report app) must be a member of every channel: they're private, so a person has to add it
// (channel → Integrations → Add apps). checkChannels() says which ones it's missing from.
import { slackApi } from "./coach-report"
import { isUsadropOrder, type UsadropSwitch } from "./usadrop-switch"

export const TOPICS = ["address-errors", "open-orders", "order-updates", "price-deductions", "quality-check", "sizing", "supplier-discussions", "supplier-payments"] as const
export type Topic = (typeof TOPICS)[number]
export type Supplier = "shipgoods" | "usadrop"
export const channelName = (topic: Topic, supplier: Supplier) => (supplier === "usadrop" ? `usadrop-${topic}` : topic)
export const TEAM_CHANNELS = ["cs-angel"]

// Every channel's id (read from Slack, 11 Dec 2026; the bot was added to all 17 that day). The app has no
// channels:read / groups:read scope, so it can't look channels up by name: these ids are the source.
const KNOWN: Record<string, string> = {
  "address-errors": "C0CRE8BBE5N",
  "open-orders": "C0CQ4G6GJ4X",
  "order-updates": "C0CQ4GFHWJK",
  "price-deductions": "C0CQDM4V7JP",
  "quality-check": "C0CQ4GXPDU7",
  "sizing": "C0CQPKQJESY",
  "supplier-discussions": "C0CQEJSLWER",
  "supplier-payments": "C0CRE96BAGY",
  "usadrop-address-errors": "C0CQF9P8JQ7",
  "usadrop-open-orders": "C0CQQFA6VFD",
  "usadrop-order-updates": "C0CQQFVKLHH",
  "usadrop-price-deductions": "C0CQQG3LPJ7",
  "usadrop-quality-check": "C0CQYKL8WE5",
  "usadrop-sizing": "C0CRR4NGYJU",
  "usadrop-supplier-discussions": "C0CQYL0G8DP",
  "usadrop-supplier-payments": "C0CQYL8BX17",
  "cs-angel": "C0CQ0QC5J9F",
  // Case chats (slack-cases.ts, 13 Dec 2026): #order-status = #open-orders renamed (same channel id), #order-updates is
  // retired. #announcements and #order-changes are new: set SLACK_CH_ANNOUNCEMENTS / SLACK_CH_ORDER_CHANGES (and the
  // USADROP_ twins) in Vercel once they exist, or add their ids here.
  "order-status": "C0CQ4G6GJ4X",
  "usadrop-order-status": "C0CQQFA6VFD",
}

// Channel name for a channel id (the ids above; env overrides are matched too)
export function channelNameOf(id: string): string | null {
  for (const [name, cid] of Object.entries(KNOWN)) if (process.env[`SLACK_CH_${name.toUpperCase().replace(/-/g, "_")}`] === id || cid === id) return name
  return null
}

// Whose chat it is, for the tags in every message (slack-tags.ts). null = no supplier's chat (#cs-angel, the coach)
export function supplierOfChannel(id: string): Supplier | null {
  const name = channelNameOf(id)
  if (!name || TEAM_CHANNELS.includes(name)) return null
  return name.startsWith("usadrop-") ? "usadrop" : "shipgoods"
}

// Who ships this order: USAdrop from the store's switch order number on, ShipGoods before it
export function supplierForOrder(sw: UsadropSwitch, store: string, orderDay: string, orderName: string | null | undefined): Supplier {
  return isUsadropOrder(sw, store, orderDay, orderName) ? "usadrop" : "shipgoods"
}

// Channels the bot is a member of, by name (private channels only show up when the bot is in them)
let listCache: { at: number; byName: Map<string, string> } | null = null
async function memberChannels(): Promise<Map<string, string>> {
  if (listCache && Date.now() - listCache.at < 10 * 60000) return listCache.byName
  const byName = new Map<string, string>()
  let cursor = ""
  for (let i = 0; i < 10; i++) {
    const j = await slackApi("users.conversations", { types: "public_channel,private_channel", exclude_archived: true, limit: 1000, ...(cursor ? { cursor } : {}) }, false)
    for (const c of (j.channels || []) as { id: string; name: string }[]) byName.set(c.name, c.id)
    cursor = j.response_metadata?.next_cursor || ""
    if (!cursor) break
  }
  listCache = { at: Date.now(), byName }
  return byName
}

// The channel id for a name. Throws a clear message when the bot isn't in it.
export async function channelId(name: string): Promise<string> {
  const env = process.env[`SLACK_CH_${name.toUpperCase().replace(/-/g, "_")}`]
  if (env) return env
  if (KNOWN[name]) return KNOWN[name]
  let lookupError = ""
  const found = await memberChannels().then((m) => m.get(name)).catch((e) => { lookupError = e instanceof Error ? e.message : String(e); return undefined })
  if (found) return found
  if (KNOWN[name]) return KNOWN[name]
  if (/missing_scope/.test(lookupError)) throw new Error(`Can't find #${name}: the Slack app needs the groups:read and channels:read scopes (or set SLACK_CH_${name.toUpperCase().replace(/-/g, "_")} in Vercel to the channel id)`)
  throw new Error(`The bot isn't in #${name}: add the PnL Coach Report app to #${name} (channel → Integrations → Add apps)`)
}

// Every supplier and team channel: is the bot in it? Reads Slack's list fresh, unless maxAgeMs allows the last
// answer: the To-do issues (every sidebar / To-do load) take one up to 10 minutes old (audit, 20 Dec 2026)
let checkCache: { at: number; ok: string[]; missing: string[] } | null = null
export async function checkChannels(opts: { maxAgeMs?: number } = {}): Promise<{ ok: string[]; missing: string[]; error?: string }> {
  if (!process.env.SLACK_BOT_TOKEN) return { ok: [], missing: [], error: "SLACK_BOT_TOKEN not set in Vercel" }
  if (opts.maxAgeMs && checkCache && Date.now() - checkCache.at < opts.maxAgeMs) return { ok: checkCache.ok, missing: checkCache.missing }
  const names = [...TOPICS.flatMap((t) => [channelName(t, "shipgoods"), channelName(t, "usadrop")]), ...TEAM_CHANNELS]
  let members: Map<string, string>
  try {
    listCache = null
    members = await memberChannels()
  } catch (e) {
    return { ok: [], missing: [], error: e instanceof Error ? e.message : String(e) }
  }
  const ok: string[] = [], missing: string[] = []
  for (const n of names) (members.has(n) ? ok : missing).push(n)
  checkCache = { at: Date.now(), ok, missing }
  return { ok, missing }
}
