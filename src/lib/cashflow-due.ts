// The ShipGoods line under "Open invoices" on Cashflow & Balance (owner, 2 Jan 2027: "go fix all"). The hourly ShipGoods check
// already saves their own balance: below zero = what we owe them, above zero = money of ours that is there, so nothing to pay.
// Not read or too old = no amount and named as missing, never €0.
import type { BalRow } from "@/components/cashflow/SimpleBalance"

// at = when the check ran. usd = their balance then, null = that run couldn't read it. error = the saved check itself couldn't be read
export type ShipgoodsBalance = { at: string | null; usd: number | null; error: string | null }

const LIVE_MS = 2.5 * 3600_000 // the check runs every hour; the same limit as on Automations
const OLD_MS = 24 * 3600_000 // after a day it is no longer shown as what we owe now
const when = (at: string) => new Date(at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" }).replace(",", "")
const dollars = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

export function shipgoodsDue(b: ShipgoodsBalance, toEur: (usd: number) => number, now = Date.now()): BalRow {
  const label = "ShipGoods: balance we owe"
  const unknown = (sub: string, why: string): BalRow => ({ label, eur: null, sub, missing: `ShipGoods balance (${why})` })
  const age = b.at ? now - Date.parse(b.at) : NaN
  if (b.error || !b.at || !isFinite(age)) return unknown(`could not read: ${(b.error || "no check saved yet").slice(0, 80)}`, "not read")
  if (b.usd == null) return unknown(`could not read it at ${when(b.at)}, the next check tries again`, `not read at ${when(b.at)}`)
  if (age > OLD_MS) return unknown(`too old: last read ${when(b.at)}`, `last read ${when(b.at)}`)
  const owed = Math.max(0, -b.usd)
  return {
    label, eur: owed ? toEur(owed) : 0, live: age <= LIVE_MS,
    sub: `${owed ? dollars(owed) : b.usd > 0 ? `nothing to pay, ${dollars(b.usd)} of ours is still there` : "nothing to pay"} · read ${when(b.at)}`,
  }
}

// A ShipGoods bill typed in by hand is the same debt. Their own balance counts, the typed line stays and says it isn't counted.
// Without a known balance the typed line counts, as before.
export function typedNotCounted(typed: string[], row: BalRow | undefined): Record<string, string> {
  if (!row || row.eur == null) return {}
  const same = typed.filter((k) => /^(Delayed invoice|Invoice): /.test(k) && k.toLowerCase().replace(/[^a-z]/g, "").includes("shipgood"))
  return Object.fromEntries(same.map((k) => [k, "not counted: ShipGoods' own balance is used"]))
}
