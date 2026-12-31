// ShipGoods check, the reading part (server only; the rules are in shipgoods-check-rules.ts). Every hour: their balance per day,
// the bills of the days that moved, the parcels, their price list and the payment messages in Slack. The result stands on COGS
// Invoices. It posts nothing and changes nothing in Slack, Shopify or ShipGoods. The only number it corrects is the cost of
// goods in Profit & Loss of a day older than the refresh looks at (30 days), when the bills of that day say something else.
import { getServiceClient } from "@/lib/supabase"
import { SHIPGOODS_SHOP_MAP } from "@/lib/constants"
import { fetchEurRates, rateUsed } from "@/lib/currency"
import { shopifyGql } from "@/lib/gmc-health"
import { selectAll } from "@/lib/opportunity-db"
import { fetchQuotedDailyCogs } from "@/lib/quoted-cogs"
import { fetchLedger, fetchOrders, fetchPriceList, fetchSummary, rereadBills } from "@/lib/shipgoods"
import { channelName } from "@/lib/slack-channels"
import { readSlackChats, type SavedThreads } from "@/lib/slack-history"
import { moneyLines, plain, slackUrl, type Bill as SlackBill, type CaseIn } from "@/lib/slack-overview-rules"
import { withTimeLimit } from "@/lib/time-limit"
import { loadUsadropSwitch } from "@/lib/usadrop-switch"
import { CHECKED_TO_ID } from "@/lib/shipgoods-checked"
import { addRows, backBy, billedOn, buildView, dropRight, emptyState, euroAsked, fullNumber, isOldShop, matchCredits, moneyIn, orderInfo, ordersAsked, priceCheck, shopName, type Bill, type ListPrice, type State, type View } from "@/lib/shipgoods-check-rules"

export const CHECK_KEY = "shipgoods-check"
const BILLS_KEY = "shipgoods-check-bills", THREADS_KEY = "shipgoods-check-threads"
const DAY = 86400_000, HOUR = 3600_000
const RETRY_WAIT_MS = 45_000 // ShipGoods' "too many requests" (429) needs a pause before the weeks that failed are read again
const iso = (t: number) => new Date(t).toISOString().slice(0, 10)
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const cents = (n: number) => Math.round(n * 100) / 100

async function load<T>(key: string): Promise<T | null> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", key).maybeSingle()
  if (error) throw new Error(`The saved ShipGoods check couldn't be read: ${error.message}`)
  return (data?.result as T | null) || null
}
// All in one write, so the check and its bills never get apart when a run is stopped in between
async function save(rows: Record<string, unknown>) {
  const ran_at = new Date().toISOString()
  const { error } = await getServiceClient().from("sync_status").upsert(Object.keys(rows).map((key) => ({ key, ran_at, ok: true, result: rows[key] })), { onConflict: "key" })
  if (error) throw new Error(`The ShipGoods check couldn't be saved: ${error.message}`)
}

export async function runShipgoodsCheck(opts: { budgetMs?: number; retryWaitMs?: number } = {}): Promise<{ at: string; read_days: number; todo: number; open: number; pl_fixed: string[]; errors: string[] }> {
  const t0 = Date.now(), budget = opts.budgetMs ?? 270_000, left = () => budget - (Date.now() - t0)
  const today = iso(t0)
  const [old, bills0] = await Promise.all([load<State>(CHECK_KEY), load<Record<string, Bill>>(BILLS_KEY)])
  const s: State = { ...emptyState(), ...(old && bills0 ? old : {}) }, bills = old && bills0 ? bills0 : {}
  s.errors = []
  const fail = (what: string) => (e: unknown) => { s.errors.push(`${what}: ${errText(e)}`); return null }

  // 1. The balance per day. Without it nothing is known about what changed: the run stops and the saved check stays
  const [ledger, summary] = await Promise.all([fetchLedger(), fetchSummary().catch(fail("ShipGoods' balance couldn't be read"))])
  s.balance = balanceOf(summary)
  // 2. The bills of the days that moved. A finished week is read whole, so its saved copy is right for every page again
  const changed = Object.keys(ledger).filter((d) => s.days[d]?.net !== ledger[d]).concat(Object.keys(s.days).filter((d) => !(d in ledger))).sort()
  const ranges = readRanges(changed, t0)
  let readDays = 0, billsMoved = false
  const add = ([a, b]: [string, string], rows: Awaited<ReturnType<typeof rereadBills>>) => {
    const days: string[] = []
    for (let d = Date.parse(a); d <= Date.parse(b); d += DAY) if (iso(d) in ledger || s.days[iso(d)]) days.push(iso(d))
    addRows(s, bills, rows, days, ledger)
    for (const d of days) if (!(d in ledger)) delete s.days[d]
    readDays += days.length
    billsMoved = true
  }
  const missed = new Map<[string, string], string>() // weeks that couldn't be read, with why
  // One week; it has to be in while `rest` ms are left for the steps after it
  const read = (r: [string, string], rest: number) => withTimeLimit(rereadBills(r[0], r[1]), left() - rest)
    .catch((e) => { missed.set(r, `The bills of ${r[0]} to ${r[1]} couldn't be read: ${errText(e)}`); return null })
  const keep = () => save(billsMoved ? { [BILLS_KEY]: bills, [CHECK_KEY]: s } : { [CHECK_KEY]: s })
  // What was read is saved right away, so a run that is stopped later doesn't lose it. Only the save at the end has to work
  const counted = async () => {
    s.todo = Object.keys(ledger).filter((d) => s.days[d]?.net !== ledger[d]).length
    if (billsMoved) await keep().catch(() => {})
  }
  // Two weeks at a time, oldest first; what doesn't fit goes on in the next run
  for (let i = 0; i < ranges.length && left() > 90_000; i += 2) {
    const part = ranges.slice(i, i + 2)
    const got = await Promise.all(part.map((r) => read(r, 60_000)))
    part.forEach((r, k) => { if (got[k]) add(r, got[k]!) })
  }
  await counted()
  // The weeks that failed once more, one at a time after one pause (31 Dec 2026: three weeks failed in one run on "too many
  // requests", and the run stayed red for an hour). Only when the pause and a week fit; the last 90 s are for the rest of the run
  const pause = opts.retryWaitMs ?? RETRY_WAIT_MS
  if (missed.size && left() - pause > 120_000) {
    await new Promise((r) => setTimeout(r, pause))
    for (const r of Array.from(missed.keys())) {
      if (left() <= 120_000) break
      const rows = await read(r, 90_000)
      if (rows) { add(r, rows); missed.delete(r) }
    }
    await counted()
  }
  s.errors.push(...Array.from(missed.values()))

  // 3. The orders with their parcels: changed since the last run (first time: since the check by hand of 29 Dec), and those of a
  // bill that is new here
  const fresh = Object.values(s.open).filter((b) => !b.info && !b.gone && b.id > CHECKED_TO_ID).map((b) => b.day).sort()[0]
  const since = [s.orders_at ? Date.parse(s.orders_at) - 2 * HOUR : Date.parse("2026-12-29"), fresh ? Date.parse(fresh) - DAY : Infinity].sort((a, b) => a - b)[0]
  {
    const at = new Date().toISOString(), orders = await fetchOrders(new Date(since).toISOString()).catch(fail("ShipGoods' orders couldn't be read"))
    if (orders) {
      const by = new Map(orders.map((o) => [String(o.order_id), o]))
      for (const b of Object.values(s.open)) { const o = by.get(b.order); if (o) { b.info = orderInfo(o); delete b.gone } else if (!b.info && Date.parse(b.day) > since) b.gone = true }
      s.orders_at = at
    }
  }
  // 4. New bills against their price list (25 pages, at most every 6 hours; a bill waits for it and says so)
  await checkPrices(s).catch(fail("The price list couldn't be checked"))
  // 5. What was asked in Slack and what they answered, and the euros they asked for
  await readSlack(s, bills, Math.min(60_000, left() - 40_000)).catch(fail("Slack couldn't be read"))
  dropRight(s, today)
  matchCredits(s, today)
  // 6. Profit & Loss of older days
  const fixed = s.todo ? [] : (await fixOldCogs(s, bills, today).catch(fail("Profit & Loss couldn't be compared"))) || []

  s.at = new Date().toISOString()
  await keep()
  return { at: s.at, read_days: readDays, todo: s.todo, open: Object.keys(s.open).length, pl_fixed: fixed, errors: s.errors }
}

export function balanceOf(summary: unknown): number | null {
  const b = (summary as { balance?: number | { amount?: number } } | null)?.balance
  const n = typeof b === "object" && b ? b.amount : b
  return typeof n === "number" && isFinite(n) ? cents(n) : null
}
// Days to read → whole weeks for finished weeks, else from the first to the last changed day of that week
export function readRanges(days: string[], now: number): [string, string][] {
  const weeks = new Map<number, string[]>()
  for (const d of days) { const t = Date.parse(d), monday = t - ((new Date(t).getUTCDay() + 6) % 7) * DAY; weeks.set(monday, [...(weeks.get(monday) || []), d]) }
  return Array.from(weeks).sort((a, b) => a[0] - b[0]).map(([m, l]) => { l.sort(); return now >= m + 9 * DAY ? [iso(m), iso(m + 6 * DAY)] : [l[0], l[l.length - 1]] })
}

// The customer's country (Shopify, orders of the last 60 days) decides the price. Only that country code is read, nothing else
const COUNTRY = "query($ids: [ID!]!) { nodes(ids: $ids) { ... on Order { legacyResourceId shippingAddress { countryCodeV2 } } } }"
// ShipGoods writes countries as names
const nameOfCountry = (code: string) => ({ CZ: "Czech Republic", TR: "Turkey", VN: "Vietnam", BA: "Bosnia And Herzegovina" }[code] || new Intl.DisplayNames(["en"], { type: "region" }).of(code) || code)
async function checkPrices(s: State) {
  const todo = Object.values(s.open).filter((b) => b.id > CHECKED_TO_ID && b.price === undefined && !isOldShop(b.shop))
  if (!todo.length || (s.quotes_at && Date.now() - Date.parse(s.quotes_at) < 6 * HOUR)) return
  const code = new Map<string, string>()
  const stores = Array.from(new Set(todo.map((b) => b.shop)))
  await Promise.all(stores.map(async (shop) => {
    const ids = todo.filter((b) => b.shop === shop && /^\d+$/.test(b.order)).map((b) => `gid://shopify/Order/${b.order}`)
    for (let i = 0; i < ids.length; i += 100) {
      const r = await shopifyGql<{ nodes: ({ legacyResourceId?: string; shippingAddress?: { countryCodeV2: string | null } | null } | null)[] }>(shopName(shop), COUNTRY, { ids: ids.slice(i, i + 100) })
      for (const n of r.nodes) if (n?.legacyResourceId && n.shippingAddress?.countryCodeV2) code.set(String(n.legacyResourceId), n.shippingAddress.countryCodeV2)
    }
  }))
  const list = new Map<string, ListPrice>()
  for (const q of await fetchPriceList()) list.set(`${q.shop_admin_id}|${q.product_id}|${q.variant_id}|${q.country}`, { usd: Number(q.price_usd), day: String(q.updated_at).slice(0, 10) })
  s.quotes_at = new Date().toISOString()
  for (const b of todo) {
    const c = code.get(b.order)
    b.price = c ? priceCheck(b, nameOfCountry(c), (i, country) => list.get(`${b.shop}|${i.p}|${i.v}|${country}`) || null) : null
  }
}

async function readSlack(s: State, bills: Record<string, Bill>, budgetMs: number) {
  if (budgetMs < 10_000) throw new Error("no time left in this run")
  const db = getServiceClient(), pay = channelName("supplier-payments", "shipgoods")
  const [saved, cases] = await Promise.all([
    load<{ threads?: SavedThreads }>(THREADS_KEY),
    selectAll<CaseIn>(db, "slack_cases", "id,kind,key,supplier,store,order_number,product,title,fields,status,channel,ts,opened_at,closed_at,supplier_replied_at,data", (q) => q.in("kind", ["credits", "change", "address"]).eq("supplier", "shipgoods"), "id"),
  ])
  const { channels, threads } = await readSlackChats({ names: [pay, channelName("order-updates", "shipgoods")], days: 35, saved: saved?.threads || {}, budgetMs })
  for (const c of channels) if (c.error) throw new Error(`#${c.name}: ${c.error}`)
  if (JSON.stringify(threads) !== JSON.stringify(saved?.threads || {})) await save({ [THREADS_KEY]: { threads } })

  // Orders that wait for the customer's address (open address cases): no parcel is no mistake there
  s.holds = cases.filter((c) => c.kind === "address" && !c.closed_at && c.store && c.order_number).map((c) => `${c.store}|${String(c.order_number).replace(/\D/g, "")}`)
  const back = backBy(s), byId = new Map<string, SlackBill>(), byNumber = new Map<string, { id: string; usd: number }>()
  for (const [order, shop, no, , billed] of Object.values(bills)) {
    const store = SHIPGOODS_SHOP_MAP[shop], number = fullNumber(shop, no)
    if (!store) continue
    byNumber.set(`${store}|${number}`, { id: order, usd: billed })
    byId.set(order, { store, number, billed, back: back.get(order) || 0 })
  }
  s.slack = moneyLines(cases.filter((c) => c.kind !== "address"), channels, byId, (_c, store, number) => byNumber.get(`${store}|${number}`) || { id: null, usd: null })
    .filter((l) => l.state !== "back").map((l) => ({ store: l.store, order: l.order, asked: l.asked, back: l.back, state: l.state, label: l.label, said: l.said.slice(0, 240), url: l.url, askedAt: l.askedAt, what: l.what.slice(0, 240) }))

  const ch = channels.find((c) => c.name === pay)
  for (const m of ch?.messages || []) {
    const day = m.at.slice(0, 10), eur = m.side === "supplier" ? euroAsked(m.text) : null
    if (eur && !s.euro.some((e) => e.day === day && e.eur === eur)) s.euro.push({ day, eur })
    if (m.side !== "team") continue
    // An unread thread keeps what we knew: "not read" is never "no answer"
    const answers = (m.replies || []).filter((r) => r.side === "supplier" && r.text.trim())
    for (const o of ordersAsked(m.text)) {
      const number = o.split("|")[1], named = (t: string) => t.includes(number) || (number.length === 6 && t.includes(number.slice(1)))
      const mine = answers.filter((r) => named(r.text)).pop() || answers.filter((r) => !/#\s?\d{4,6}/.test(r.text)).pop()
      const said = mine ? plain(mine.text).slice(0, 240) : m.unread ? s.asked[o]?.said ?? null : null
      if (!s.asked[o] || s.asked[o].day <= day) s.asked[o] = { day, url: slackUrl(ch!.id, m.ts), said }
    }
  }
  // The official rate (ECB) of the day they counted the money. No rate read = not known, never a guess
  const days = moneyIn(s).map((x) => x.day).filter((d) => d > "2026-12-29" && (!s.rates[d] || d >= iso(Date.now() - 5 * DAY)))
  if (s.euro.length && days.length) {
    const r = await fetchEurRates(days[0], days[days.length - 1])
    for (const d of days) { const x = rateUsed("USD", d, r); if (x.day) s.rates[d] = x.rate }
  }
  s.slack_at = new Date().toISOString()
}

// Profit & Loss: the hourly refresh writes the last 30 days. An older day whose bills say something else (a bill that came in
// late, or the three days in autumn that counted money back as a cost) is written again here, with the same calculation
async function fixOldCogs(s: State, bills: Record<string, Bill>, today: string): Promise<string[]> {
  const db = getServiceClient(), stores = Object.values(SHIPGOODS_SHOP_MAP), window = iso(Date.parse(today) - 30 * DAY)
  const [saved, sw] = await Promise.all([loadCogs(), loadUsadropSwitch()])
  const off: { store: string; day: string; now: number | null }[] = []
  for (const store of stores) {
    const mine = new Map(saved.filter((r) => r.store === store).map((r) => [r.date.slice(0, 10), Number(r.cogs)]))
    const from = Array.from(mine.keys()).sort()[0]
    if (!from) continue
    for (const day of Array.from(new Set([...Array.from(mine.keys()), ...Object.keys(s.days)]))) {
      if (day < from || day >= today || (sw[store] && day >= sw[store].date)) continue
      const now = mine.get(day) ?? null
      if (Math.abs((now ?? 0) - billedOn(s, store, day)) > 0.01 && s.plOk[`${day}|${store}`] !== now) off.push({ store, day, now })
    }
  }
  if (!off.length) return []
  const days = off.map((x) => x.day).sort(), rows = await fetchQuotedDailyCogs(days[0], days[days.length - 1]), done: string[] = []
  for (const x of off) {
    const want = rows.find((r) => r.store === x.store && r.date === x.day)?.cogs ?? 0
    const same = Math.abs(want - (x.now ?? 0)) <= 0.01
    if (!same && x.day >= window) continue // the refresh writes it
    // A Google store counts the quote price. A quote that changed later must not change an old day, so only a bill that is
    // missing there is added
    const missing = !sw[x.store] || Object.values(bills).some((b) => b[3] === x.day && shopName(b[1]) === x.store && Math.abs(b[4] - (want - (x.now ?? 0))) <= 0.02)
    if (same || !missing) { if (x.now != null) s.plOk[`${x.day}|${x.store}`] = x.now; continue }
    const { error } = await db.from("daily_cogs").upsert({ date: x.day, store: x.store, cogs: want }, { onConflict: "date,store" })
    if (error) throw new Error(error.message)
    done.push(`${x.store} ${x.day}: ${(x.now ?? 0).toFixed(2)} to ${want.toFixed(2)}`)
  }
  if (done.length) await db.from("sync_status").upsert({ key: "live-cogs", ran_at: new Date().toISOString(), ok: true }, { onConflict: "key" })
  return done
}

const loadCogs = () => selectAll<{ date: string; store: string; cogs: number }>(getServiceClient(), "daily_cogs", "date,store,cogs", (q) => q.in("store", Object.values(SHIPGOODS_SHOP_MAP)), "id")

export async function shipgoodsView(): Promise<View | null> {
  const [s, cogs, sw] = await Promise.all([load<State>(CHECK_KEY), loadCogs(), loadUsadropSwitch()])
  return s ? buildView({ ...emptyState(), ...s }, cogs, sw, iso(Date.now())) : null
}
// Every order billed in a month, newest first
export async function shipgoodsMonth(month: string): Promise<{ store: string; order: string; day: string; usd: number }[]> {
  const bills = (await load<Record<string, Bill>>(BILLS_KEY)) || {}
  return Object.values(bills).filter((b) => b[3].startsWith(month)).map((b) => ({ store: shopName(b[1]), order: fullNumber(b[1], b[2]), day: b[3], usd: b[4] })).sort((a, b) => b.day.localeCompare(a.day) || b.order.localeCompare(a.order))
}
