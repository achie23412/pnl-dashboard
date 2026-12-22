// Server only. When each Google store moves from ShipGoods to USAdrop: the first USAdrop order number,
// set by the Owner on Store Settings (store_settings.usadrop_from_order / usadrop_from_date).
// An order is USAdrop when its number is that number or higher; everything before stays ShipGoods.
// Without a row nothing switches (every order is ShipGoods).
import { getServiceClient } from "@/lib/supabase"
import { isMissingColumn } from "@/lib/supplier-guards"

export type UsadropSwitch = Record<string, { order: number; name: string; date: string }>

const digits = (s: string | null | undefined) => Number(String(s || "").replace(/\D/g, "")) || 0

let cache: { at: number; data: UsadropSwitch } | null = null
export async function loadUsadropSwitch(fresh = false): Promise<UsadropSwitch> {
  if (!fresh && cache && Date.now() - cache.at < 5 * 60 * 1000) return cache.data
  const { data, error } = await getServiceClient().from("store_settings").select("store,usadrop_from_order,usadrop_from_date")
  // supabase-js returns an error, it doesn't throw. A failed read is never "no store switched": that deleted 30 days of
  // Google store costs from the P&L (audit, 22 Dec 2026). The last good answer, else an error; never cached.
  // Only a missing column (supabase/usadrop-switch.sql not run) means nothing switched.
  if (error && !isMissingColumn(error)) {
    if (cache) return cache.data
    throw new Error(`Store Settings (USAdrop start orders) couldn't be read: ${error.message}`)
  }
  const out: UsadropSwitch = {}
  for (const r of (data || []) as { store: string; usadrop_from_order: string | null; usadrop_from_date: string | null }[]) {
    const n = digits(r.usadrop_from_order)
    if (n > 0 && r.usadrop_from_date) out[r.store] = { order: n, name: `#${n}`, date: String(r.usadrop_from_date).slice(0, 10) }
  }
  cache = { at: Date.now(), data: out }
  return out
}
export const clearUsadropSwitchCache = () => { cache = null }

// Is this order fulfilled by USAdrop? (store's local order day + Shopify order number)
// By order number only (owner, 12 Dec 2026: ShipGoods fulfils up to W&F #1132, C&C #1063, S&A #1036; USAdrop from the
// next number). A ShipGoods bill counts for an order below the switch order whatever day ShipGoods bills it, and never
// for an order from the switch order on. No number: not a USAdrop order.
export function isUsadropOrderNo(sw: UsadropSwitch, store: string, orderName: string | null | undefined): boolean {
  const s = sw[store]
  if (!s) return false
  const n = digits(orderName)
  if (!(n > 0)) return false
  const len = String(n).length
  const from = String(s.order).length > len ? s.order % 10 ** len : s.order
  return n >= from
}

export function isUsadropOrder(sw: UsadropSwitch, store: string, day: string, orderName: string | null | undefined): boolean {
  const s = sw[store]
  if (!s || day < s.date) return false
  const n = digits(orderName)
  if (!(n > 0)) return day > s.date // no number known: only days after the switch day count
  // Susan & Allen's Shopify numbers have an extra leading "5" (#51037) that ShipGoods leaves off (1037):
  // compare a shorter number with the same number of last digits of the switch order.
  const len = String(n).length
  const from = String(s.order).length > len ? s.order % 10 ** len : s.order
  return n >= from
}

// Same order in Shopify and ShipGoods, whatever prefix one of them adds (last 4 digits)
export const orderKey = (name: string | null | undefined) => String(digits(name) % 10000)

// Has this store switched (from today on)?
export const hasSwitched = (sw: UsadropSwitch, store: string, today = new Date().toISOString().slice(0, 10)) => !!sw[store] && sw[store].date <= today
