// Small rules about bank disputes that several places share (audit, 22 Dec 2026). No imports, so
// tests/dispute-rules.test.mjs can load it.

// One id per dispute. The order lists it as ".../OrderDisputeSummary/1", Shopify Payments as ".../ShopifyPaymentsDispute/1".
// Saved decisions, notes and "Evidence sent" are stored under the id, so both ways of reading must give the same one.
export const disputeId = (id: string): string => id.replace("/OrderDisputeSummary/", "/ShopifyPaymentsDispute/")
// The other way round: a Slack thread and its "posted" marks from before 22 Dec 2026 can be under the order's id
export const orderDisputeId = (id: string): string => id.replace("/ShopifyPaymentsDispute/", "/OrderDisputeSummary/")

// The disputes that are still to be decided, for the "never refund during a dispute" check
type Node = { status?: string | null; type?: string | null; initiatedAs?: string | null; order?: { name?: string | null } | null }
const isOpen = (d: Node) => ["NEEDS_RESPONSE", "UNDER_REVIEW", "OPEN"].includes(String(d.status).toUpperCase())
export const openOnes = (list: Node[]): { status: string; type: string }[] => list.filter(isOpen).map((d) => ({ status: String(d.status), type: String(d.type || d.initiatedAs || "") }))

// Open disputes on one order number, from the store's whole dispute list. null = can't say: an open dispute whose order
// Shopify doesn't show could be this one.
export function openOnesFor(list: Node[], orderDigits: string): { status: string; type: string }[] | null {
  const digits = (s: string | null | undefined) => String(s || "").replace(/\D/g, "")
  const mine = openOnes(list.filter((d) => digits(d.order?.name) === orderDigits))
  if (mine.length) return mine
  return list.some((d) => isOpen(d) && !digits(d.order?.name)) ? null : []
}

// Is the evidence really at the bank? Shopify is the proof: it gives a sent date, or says "under review". Our own
// "Evidence sent" click only counts for 2 hours, the time Shopify gets to show it, and not at all when the evidence is
// due within 24 hours: a click by mistake, or after "Save to Shopify" (which doesn't submit), stopped every warning
// until the deadline (31 Dec 2026). Decision "accept" = no evidence follows, so there the click keeps counting.
export function evidenceSent(d: { status?: string | null; submitted_at?: string | null; evidence_sent_on?: string | null; evidence_due_by?: string | null; decision?: string | null }, now = Date.now()): boolean {
  if (d.evidence_sent_on || /under_review/i.test(d.status || "")) return true
  if (!d.submitted_at) return false
  if (d.decision === "accept") return true
  if (Date.parse(d.evidence_due_by || "") - now < 24 * 3600000) return false
  return now - Date.parse(d.submitted_at) < 2 * 3600000
}

// Whop: only these wait for an answer from us (under_review = Whop / the bank is deciding)
const WHOP_ANSWER = ["needs_response", "warning_needs_response"]
const WHOP_OPEN = [...WHOP_ANSWER, "under_review", "warning_under_review"]
export function whopOpenOf(list: { id?: unknown; status?: unknown }[]): { needs_answer: string[]; open: number } {
  return {
    needs_answer: list.filter((d) => WHOP_ANSWER.includes(String(d.status))).map((d) => String(d.id)),
    open: list.filter((d) => WHOP_OPEN.includes(String(d.status))).length,
  }
}

// Stores whose disputes could not be (fully) read now, for the "Could not check" line of the to-do list. Not the stores
// that never have any (no Shopify Payments), and not the ones whose app lacks the permission for the details: their
// disputes ARE in the list, and that note would stay there for good. The same for a stopped store whose app is gone.
export const NOT_ACTIVE = "Shopify Payments not active (other payment provider)"
export function unreadDisputeStores(stores: { store: string; error: string | null }[] | null | undefined, stopped: string[] = []): string[] {
  return (stores || [])
    .filter((s) => !(stopped.includes(s.store) && /^no Shopify token|^HTTP 40[1-4]/.test(s.error || "")))
    .filter((s) => s.error && !/not active/i.test(s.error) && !(/^dispute details unavailable/i.test(s.error) && /access|scope|permission|denied/i.test(s.error)))
    .map((s) => s.store)
}

// The real result with a reason (owner, 2 Jan 2027: "go fix all"): of the closed chargebacks with this reason where Shopify
// says evidence was sent, how many were won. It replaces the "Win chance: High", which was a guess. `group` = the stores
// counted together. Inquiries, accepted and prevented ones don't count: nobody judged our evidence there.
// null = say nothing: under 5 results (5 is our own number, not a rule from Shopify or a course: 1 of 2 tells nothing), no
// reason, or the whole list of one of the stores wasn't read (also when only the orders of the last 90 days were).
const MIN_RESULTS = 5
export function reasonRecord(reason: string | null, group: string[], disputes: { store: string; type: string; status: string; reason: string | null; evidence_sent_on: string | null }[], stores: { store: string; source: string | null; error: string | null }[]): { won: number; of: number } | null {
  const whole = (store: string) => stores.some((s) => s.store === store && (s.error === NOT_ACTIVE || (s.source === "payments" && !s.error)))
  if (!reason || !group.every(whole)) return null
  const judged = disputes.filter((d) => group.includes(d.store) && d.reason === reason && /^chargeback$/i.test(d.type) && !!d.evidence_sent_on && /^(won|lost)$/i.test(d.status))
  return judged.length < MIN_RESULTS ? null : { won: judged.filter((d) => /^won$/i.test(d.status)).length, of: judged.length }
}

// Shopify was busy or silent (it answers again later), not a permission the app doesn't have
export const isBusyError = (e: string | null | undefined): boolean => /^HTTP (429|5\d\d)|didn't answer|throttled/i.test(e || "")

// What the to-do list could not (fully) check, by name, for its "Could not check" line (audit, 22 Dec 2026: only a page
// that failed as a whole was named, so a half answer or a failed database read looked like a complete list)
type Err = { error: unknown }
export function notChecked(x: {
  disputes?: { stores?: { store: string; error: string | null }[]; whop?: { account: string; error: string | null }[] } | null
  inbox?: { rows?: unknown[]; pending?: number; errors?: string[] } | null
  reads: { name: string; result: Err }[]
  stopped?: string[]
}): string[] {
  const out = x.reads.filter((r) => r.result.error).map((r) => r.name)
  for (const s of unreadDisputeStores(x.disputes?.stores, x.stopped)) out.push(`Disputes (${s})`)
  for (const w of x.disputes?.whop || []) if (w.error) out.push(`Whop disputes (${w.account})`)
  const n = x.inbox?.rows ? x.inbox.pending || 0 : 0
  if (n) out.push(`Inbox Queue (${n} ticket${n === 1 ? "" : "s"} not read yet)`)
  if (x.inbox?.rows && x.inbox.errors?.length) out.push("Inbox Queue (a part could not be read)")
  return Array.from(new Set(out))
}

// That line's text. failed = the check of the other pages didn't answer at all; null = everything was read
export function couldNotCheck(failed: boolean, missing: string[]): string | null {
  const parts = [failed && "Could not check the other pages right now. Try again later.", missing.length > 0 && `Could not check (did not load): ${missing.join(", ")}.`]
  return parts.filter(Boolean).join(" ") || null
}
