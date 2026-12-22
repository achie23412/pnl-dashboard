// The days Profit & Loss compares for its % changes (audit, 22 Dec 2026). A range that ends today compares its full days
// only, like Home: today is still running, so counting it against full days made every % look worse than it is.
// A month compares with the same dates of the month before (1–21 Dec with 1–21 Nov), every other range with the same
// number of days just before it. Dates are YYYY-MM-DD.
const addDays = (d: string, n: number) => new Date(Date.parse(d + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10)
const dayCount = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000) + 1

// running: today is in the range and left out of the comparison (then `to` is yesterday)
export type ComparePeriod = { running: boolean; to: string; prevFrom: string; prevTo: string }

export function comparePeriod(from: string, to: string, today: string, month: boolean): ComparePeriod {
  const running = to >= today && from < today
  const cmpTo = running ? addDays(today, -1) : to
  const n = dayCount(from, cmpTo)
  const before = addDays(from, -1) // the last day before the range
  if (!month) return { running, to: cmpTo, prevFrom: addDays(from, -n), prevTo: before }
  const prevFrom = `${before.slice(0, 7)}-01`
  const same = addDays(prevFrom, n - 1)
  return { running, to: cmpTo, prevFrom, prevTo: same < before ? same : before } // a shorter month before: up to its last day
}
