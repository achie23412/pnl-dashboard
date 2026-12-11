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

// Ids we already know (faster, and works even without the channels:read scope)
const KNOWN: Record<string, string> = {
  "price-deductions": "C0CQDM4V7JP",
  "usadrop-price-deductions": "C0CQQG3LPJ7",
  "quality-check": "C0CQ4GXPDU7",
  "usadrop-quality-check": "C0CQYKL8WE5",
  "supplier-payments": "C0CRE96BAGY",
  "usadrop-supplier-payments": "C0CQYL8BX17",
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
  const found = await memberChannels().then((m) => m.get(name)).catch(() => undefined)
  if (found) return found
  if (KNOWN[name]) return KNOWN[name]
  throw new Error(`The bot isn't in #${name}: add the PnL Coach Report app to #${name} (channel → Integrations → Add apps)`)
}

// Every supplier and team channel: is the bot in it?
export async function checkChannels(): Promise<{ ok: string[]; missing: string[]; error?: string }> {
  if (!process.env.SLACK_BOT_TOKEN) return { ok: [], missing: [], error: "SLACK_BOT_TOKEN not set in Vercel" }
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
  return { ok, missing }
}
