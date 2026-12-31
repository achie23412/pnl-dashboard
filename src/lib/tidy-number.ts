// One way of writing numbers on every page (owner, 19 Dec 2026: "fix full dashboard"): "5861" becomes "5,861",
// "$-770.04" becomes "−$770.04". Only touches text that is a number or a money amount; dates, order numbers and
// words stay as they are.
const group = (digits: string) => digits.replace(/\B(?=(\d{3})+(?!\d))/g, ",")

/** A number card's value: the whole text is a number or amount (also "27 / 26" and "67/226"). */
export function tidyNumber(input: string | number): string {
  const value = String(input ?? "")
  const one = (s: string) => {
    const m = s.match(/^([−-]?)([$€£]?)([−-]?)(\d+)(\.\d+)?([%x]|[KM])?$/)
    if (!m) return s
    return `${m[1] || m[3] ? "−" : ""}${m[2]}${group(m[4])}${m[5] || ""}${m[6] || ""}`
  }
  const parts = value.split(/(\s*\/\s*)/)
  return parts.length === 3 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[2]) ? `${one(parts[0])}${parts[1]}${one(parts[2])}` : one(value)
}

/** Money amounts inside a sentence: "USAdrop $7368.82 · ShipGoods $17384.83". Bare numbers stay (they can be order numbers). */
export function tidyMoney(text: string): string {
  return text.replace(/([$€£])([−-]?)(\d+)/g, (_, cur, min, d) => `${min ? "−" : ""}${cur}${group(d)}`)
}

/** A price while it is typed: "9,95" is 9.95. The comma used to be dropped, so it was saved as 995 (31 Dec 2026). */
export const typedPrice = (text: string): string => text.replace(",", ".").replace(/[^0-9.]/g, "")

/** "2026-12-07" (or a full timestamp) as "7 Dec"; another year than this one shows too. Anything else stays. */
export function tidyDay(iso: string | null | undefined, thisYear = new Date().getFullYear()): string {
  const m = (iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/)
  if (!m) return iso || ""
  const month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1]
  return month ? `${Number(m[3])} ${month}${Number(m[1]) === thisYear ? "" : ` ${m[1]}`}` : iso || ""
}
