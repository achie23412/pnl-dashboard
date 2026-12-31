// What Supplier Chats says after a message for the supplier was saved (31 Dec 2026: nothing on the page showed that it was
// sent, so a second click sent the same request again). "Sent" only when it really went out with the click: a new request
// is posted by the 15-minute case run, and nothing is posted while Slack is paused. No imports: the tests load it.
type SentCase = { title?: string; kind?: string; ts?: string | null; data?: { thread?: unknown; overflow_of?: unknown } | null }
export type SentAnswer = { paused?: boolean; existing?: boolean; case?: SentCase; slack?: { error?: string; errors?: string[] } }
export function sentText(what: string, supplier: string, a: SentAnswer): string {
  if (a.existing) return `Not sent again, already open at ${supplier}: ${what}`
  if (a.paused) return `Saved, goes to ${supplier} when Slack posting is on: ${what}`
  const c = a.case
  const inSlack = !!(c?.ts || c?.data?.thread || c?.data?.overflow_of)
  if (!inSlack && c?.kind === "cost") return `Saved, not in Slack yet: ${what}` // high costs go out in the weekly list
  const failed = !!a.slack?.error || (a.slack?.errors || []).some((e) => /ratelimited/.test(e) || (!!c?.title && e.startsWith(c.title)))
  return inSlack && !failed ? `Sent to ${supplier}: ${what}` : `Saved, goes to ${supplier} with the next Slack run: ${what}`
}
