// The team's pay week (owner, 19 Dec 2026: "count hours saterday till saterday and i will pay her on saturday"):
// Saturday up to and including Friday, paid the Saturday after. That Saturday's own hours start the next week, so no day
// is ever paid twice. Dates are YYYY-MM-DD. Pure, so npm test can run it.
export type PayWeek = { start: string; end: string; payDay: string }

export const addDays = (date: string, n: number) => {
  const d = new Date(`${date}T12:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

// The pay week a day belongs to
export function payWeekOf(date: string): PayWeek {
  const sinceSaturday = (new Date(`${date}T12:00:00Z`).getUTCDay() + 1) % 7 // Saturday = 0 … Friday = 6
  const start = addDays(date, -sinceSaturday)
  return { start, end: addDays(start, 6), payDay: addDays(start, 7) }
}

// current = still running; last = finished, paid on the latest Saturday (today when today is a Saturday)
export const payWeeks = (today: string) => {
  const current = payWeekOf(today)
  return { current, last: payWeekOf(addDays(current.start, -1)) }
}

const part = (date: string, o: Intl.DateTimeFormatOptions) => new Date(`${date}T12:00:00Z`).toLocaleDateString("en-GB", { ...o, timeZone: "UTC" })
// "Sat 12 Dec"
export const dayName = (date: string) => `${part(date, { weekday: "short" })} ${part(date, { day: "numeric" })} ${part(date, { month: "short" })}`
export const weekName = (w: PayWeek) => `${dayName(w.start)} to ${dayName(w.end)}`
