// Buttons under the bot's order messages: "Shipped", "Out of stock", "Need info" (owner, 20 Dec 2026, Slack fixes item
// 5b). OFF until Keano switches them on (Supplier chats); before that, Slack's "Interactivity" must be on in the Slack app
// settings with Request URL https://<dashboard>/api/slack/interact. Every click is logged (sync_status "slack-buttons"),
// so the first test shows whether USAdrop's people (Slack Connect, another workspace) can press them at all.
// A click does what the same answer in words does (applyReplyTo); the message is then edited as usual.
import { getServiceClient } from "./supabase"
import { isOrderKind, type Case } from "./slack-cases"

const KEY = "slack-buttons"
export type ButtonState = { on: boolean; clicks?: { at: string; user: string; side: string; action: string; case_id: number; result: string }[] }
let cache: { at: number; on: boolean } | null = null

export async function loadButtons(): Promise<ButtonState> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", KEY).maybeSingle()
  return (data?.result as ButtonState | null) || { on: false }
}
export async function saveButtons(st: ButtonState) {
  cache = null
  await getServiceClient().from("sync_status").upsert({ key: KEY, ran_at: new Date().toISOString(), ok: true, result: st }, { onConflict: "key" })
}
async function buttonsOn(): Promise<boolean> {
  if (cache && Date.now() - cache.at < 60_000) return cache.on
  const on = !!(await loadButtons().catch(() => ({ on: false }))).on
  cache = { at: Date.now(), on }
  return on
}

export const BUTTONS = [
  { id: "case_shipped", label: "Shipped" },
  { id: "case_oos", label: "Out of stock" },
  { id: "case_info", label: "Need info" },
] as const

// Slack blocks for a case message: the same text, plus the buttons while the case waits for the supplier.
// Returns {} (text only, as today) when the switch is off or the case isn't an open order case.
export async function caseBlocks(c: Pick<Case, "id" | "kind" | "status" | "closed_at">, text: string): Promise<{ blocks?: unknown[] }> {
  if (!isOrderKind(c.kind) || c.closed_at || c.status !== "waiting_supplier" || text.length > 2900) return {}
  if (!(await buttonsOn())) return {}
  return {
    blocks: [
      { type: "section", text: { type: "mrkdwn", text } },
      { type: "actions", block_id: `case_${c.id}`, elements: BUTTONS.map((b) => ({ type: "button", action_id: b.id, value: String(c.id), text: { type: "plain_text", text: b.label } })) },
    ],
  }
}
