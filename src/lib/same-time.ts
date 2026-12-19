// "Today against the same time yesterday" (owner, 19 Dec 2026). A half-finished day next to a full one always looks bad,
// so yesterday is counted only up to the clock time it is now. Each store uses its own clock and its own day, like the
// rest of the dashboard, and the moment its orders were last read. Pure functions: tests/same-time.test.mjs.
export type StoreTimes = { tz: string; at: string; orders: [number, number][] }
export type Sum = { revenue: number; orders: number }
export type SameTime = { today: Sum; sameTime: Sum; yesterday: Sum; hours: { from: number; now: number; before: number }[]; asOf: number | null }

const HOUR = 60 // minutes
const DAY = 24 * HOUR

function clock(tz: string) {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
  return (minute: number) => {
    const p = Object.fromEntries(f.formatToParts(new Date(minute * 60000)).map((x) => [x.type, x.value]))
    return { day: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) }
  }
}
const dayBefore = (ymd: string) => new Date(Date.parse(`${ymd}T12:00:00Z`) - 86400000).toISOString().slice(0, 10)

// money(store, amount, day) turns the store's own currency into euros
export function sameTime(stores: Record<string, StoreTimes>, money: (store: string, amount: number, day: string) => number): SameTime {
  const sum = (): Sum => ({ revenue: 0, orders: 0 })
  const out: SameTime = { today: sum(), sameTime: sum(), yesterday: sum(), hours: [], asOf: null }
  const list = Object.entries(stores)
  if (!list.length) return out
  // The oldest read of the stores shown: up to here every store is complete
  const asOf = Math.min(...list.map(([, s]) => Math.floor(Date.parse(s.at) / 60000)))
  out.asOf = asOf
  const firstHour = Math.floor(asOf / HOUR) * HOUR - 23 * HOUR
  out.hours = Array.from({ length: 24 }, (_, i) => ({ from: firstHour + i * HOUR, now: 0, before: 0 }))
  for (const [store, s] of list) {
    const at = clock(s.tz)
    const read = at(Math.floor(Date.parse(s.at) / 60000))
    const prev = dayBefore(read.day)
    for (const [minute, amount] of s.orders) {
      const o = at(minute)
      const add = (x: Sum) => { x.orders++; x.revenue += money(store, amount, o.day) }
      if (o.day === read.day) add(out.today)
      if (o.day === prev) { add(out.yesterday); if (o.min <= read.min) add(out.sameTime) }
      // Last 24 hours and the 24 before, on the same hour; both stop at the minute the orders were read
      if (minute <= asOf && minute >= firstHour) out.hours[Math.floor((minute - firstHour) / HOUR)].now++
      else if (minute <= asOf - DAY && minute >= firstHour - DAY) out.hours[Math.floor((minute + DAY - firstHour) / HOUR)].before++
    }
  }
  return out
}

export const pctChange = (now: number, before: number): number | null => (before > 0 ? ((now - before) / before) * 100 : null)
