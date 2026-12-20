// Unusual yesterday (owner, 20 Dec 2026: "Build all of them", the "Unusual today" idea from the GitHub dashboards).
// Once each morning every store's full day yesterday is compared with the same weekday of the 4 weeks before it:
// visitors (human sessions), orders, conversion (orders ÷ human sessions) and ad spend per channel (EUR). A number that
// is clearly off becomes one To-do line per store per number, with a link to the Daily Report for that day.
// Real data only: when yesterday or any of the 4 days before is missing for a store, that number is skipped (never
// filled in or estimated). Pure functions: tests/unusual.test.mjs. The morning run is lib/unusual-check.ts (with the
// coach report cron); the To-do shows the saved lines through app/api/todos.
import type { AutoTodo } from "@/lib/todo-rules"

// ---- Thresholds (change these to make the check stricter or looser) ----
export const WEEKS = 4 // compare with the same weekday of this many weeks before
export const MIN_AVG_SESSIONS = 100 // visitors a day on average over those days, else the store is too small to judge
export const MIN_AVG_ORDERS = 5 // orders a day on average (conversion needs both this and the visitors minimum)
export const MIN_AVG_SPEND_EUR = 20 // ad spend a day per channel on average, in EUR
export const DROP_PCT = 40 // this much lower than the average = a To-do line
export const JUMP_PCT = 40 // this much higher than the average = a To-do line
export const SHOW_DAYS = 2 // a line stays on the To-do for this many days (or until ticked)

export const UNUSUAL_SOURCE = `Unusual yesterday: each number against the same weekday of the last ${WEEKS} weeks (${DROP_PCT}% lower or ${JUMP_PCT}% higher)`

// date (YYYY-MM-DD) → value; a date that isn't there = no data for that day
export type Days = Record<string, number>
export type StoreData = {
  store: string
  name: string // as shown ("Lumé")
  sessions: Days // human sessions
  orders: Days
  spend: Record<string, Days> // channel ("Google", "Meta", "TikTok") → EUR a day
}
export type Finding = { key: string; store: string; metric: string; title: string; why: string; fix: string; high: boolean }

const FIX = {
  visitorsDown: "Check that day's ad spend and clicks first; if they held up, check that the store was online and its products weren't disapproved.",
  ordersDown: "Check that day's visitors and ad spend first; if they held up, place a test order to check checkout and payments.",
  conversionDown: "Visitors came but fewer bought: place a test order (checkout, payments) and check prices and sold-out sizes on the best sellers.",
  up: "A good day: see on the Daily Report which products and ads brought it.",
  spendUp: "Check the ad account: was this budget change planned, and did the orders come with it?",
  spendDown: "Check the ad account: paused campaigns, a budget limit, a payment problem or disapproved products.",
}

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`)
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}
const weekday = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" })
const short = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
const whole = (x: number) => Math.round(x).toLocaleString("en-GB")
const oneDec = (x: number) => x.toLocaleString("en-GB", { maximumFractionDigits: 1 })
const eur = (x: number) => `€${whole(x)}`
const rate = (x: number) => `${(x * 100).toFixed(2)}%`
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0)

// The same weekday of the WEEKS weeks before a day, newest first
export function sameWeekdays(day: string): string[] {
  return Array.from({ length: WEEKS }, (_, i) => addDays(day, -7 * (i + 1)))
}

// Every day's value, or null when one of them is missing
function all(days: Days | undefined, list: string[]): number[] | null {
  const v = list.map((d) => days?.[d])
  return v.every((x) => typeof x === "number" && Number.isFinite(x)) ? (v as number[]) : null
}

// % change against the average when it's big enough and the average is worth judging, else null
function off(y: number, avg: number, min: number): number | null {
  if (!(avg > 0) || avg < min) return null
  const pct = ((y - avg) * 100) / avg
  return pct <= -DROP_PCT || pct >= JUMP_PCT ? pct : null
}

export function findUnusual(day: string, stores: StoreData[]): Finding[] {
  const before = sameWeekdays(day)
  const days = [day, ...before]
  const wd = weekday(day)
  const out: Finding[] = []
  for (const s of stores) {
    const add = (metric: string, pct: number, what: string, y: string, avg: string, why: string, fix: string, high: boolean) =>
      out.push({
        key: `unusual:${day}:${s.store}:${metric}`,
        store: s.store,
        metric,
        title: `${s.name}: ${Math.round(Math.abs(pct))}% ${what} on ${wd} (${y}, usually ${avg})`,
        why,
        fix,
        high,
      })
    // "12 Dec 340, 5 Dec 372, …" for the days before
    const list = (v: (number | string)[]) => before.map((d, i) => `${short(d)} ${v[i]}`).join(", ")
    const intro = (what: string, y: string) => `${what} on ${wd} ${short(day)}: ${y}. The ${WEEKS} ${wd}s before:`

    const ses = all(s.sessions, days)
    const ord = all(s.orders, days)

    if (ses) {
      const avg = sum(ses.slice(1)) / WEEKS
      const pct = off(ses[0], avg, MIN_AVG_SESSIONS)
      if (pct !== null) {
        add("visitors", pct, pct < 0 ? "fewer visitors" : "more visitors", whole(ses[0]), whole(avg),
          `${intro("Visitors (human sessions)", whole(ses[0]))} ${list(ses.slice(1).map(whole))}.`,
          pct < 0 ? FIX.visitorsDown : FIX.up, pct < 0)
      }
    }

    if (ord) {
      const avg = sum(ord.slice(1)) / WEEKS
      const pct = off(ord[0], avg, MIN_AVG_ORDERS)
      if (pct !== null) {
        add("orders", pct, pct < 0 ? "fewer orders" : "more orders", whole(ord[0]), oneDec(avg),
          `${intro("Orders", whole(ord[0]))} ${list(ord.slice(1).map(whole))}.`,
          pct < 0 ? FIX.ordersDown : FIX.up, pct < 0)
      }
    }

    // Conversion only when both visitors and orders are big enough to judge
    if (ses && ord && ses[0] > 0) {
      const sesBefore = sum(ses.slice(1))
      const ordBefore = sum(ord.slice(1))
      if (sesBefore / WEEKS >= MIN_AVG_SESSIONS && ordBefore / WEEKS >= MIN_AVG_ORDERS) {
        const cvr = ord[0] / ses[0]
        const base = ordBefore / sesBefore
        const pct = off(cvr, base, 0)
        if (pct !== null) {
          const each = before.map((_, i) => (ses[i + 1] > 0 ? rate(ord[i + 1] / ses[i + 1]) : "no visitors"))
          add("conversion", pct, pct < 0 ? "lower conversion" : "higher conversion", rate(cvr), rate(base),
            `${intro("Conversion (orders ÷ human sessions)", `${rate(cvr)} (${whole(ord[0])} orders, ${whole(ses[0])} visitors)`)} ${list(each)}; together ${rate(base)} (${whole(ordBefore)} orders, ${whole(sesBefore)} visitors).`,
            pct < 0 ? FIX.conversionDown : FIX.up, pct < 0)
        }
      }
    }

    for (const ch of Object.keys(s.spend).sort()) {
      const v = all(s.spend[ch], days)
      if (!v) continue
      const avg = sum(v.slice(1)) / WEEKS
      const pct = off(v[0], avg, MIN_AVG_SPEND_EUR)
      if (pct !== null) {
        add(`spend-${ch.toLowerCase()}`, pct, `${pct < 0 ? "less" : "more"} ${ch} ad spend`, eur(v[0]), eur(avg),
          `${intro(`${ch} ad spend`, eur(v[0]))} ${list(v.slice(1).map(eur))}.`,
          pct < 0 ? FIX.spendDown : FIX.spendUp, false)
      }
    }
  }
  return out
}

// The todos row for a finding: saved once (the unique auto_key keeps a second run from adding it again).
// note = why, fix and priority on three lines; unusualTodos reads them back.
export function todoRow(f: Finding, today: string) {
  return {
    auto_key: f.key.slice(0, 200),
    label: f.title.slice(0, 300),
    source: "auto",
    date: today,
    store: f.store,
    note: [f.why, f.fix, f.high ? "high" : "normal"].map((x) => x.replace(/\n/g, " ")).join("\n"),
    done: false,
    done_at: null,
  }
}

// The saved lines as To-do items: the last SHOW_DAYS days, each with a link to the Daily Report for its day
export function unusualTodos(rows: { auto_key?: string | null; label?: string | null; store?: string | null; note?: string | null }[], today: string): AutoTodo[] {
  const from = addDays(today, -SHOW_DAYS)
  const out: AutoTodo[] = []
  for (const r of rows) {
    const key = String(r.auto_key || "")
    if (!key.startsWith("unusual:")) continue
    const day = key.split(":")[1] || ""
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < from || day >= today) continue
    const [why = "", fix = "", prio = ""] = String(r.note || "").split("\n")
    out.push({
      key,
      title: String(r.label || key),
      why,
      fix,
      source: UNUSUAL_SOURCE,
      priority: prio === "high" ? "high" : "normal",
      store: r.store || undefined,
      href: `/daily-report?date=${day}`,
      hrefLabel: "Daily Report",
    })
  }
  return out
}
