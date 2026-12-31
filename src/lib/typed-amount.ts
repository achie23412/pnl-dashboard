// An amount typed by hand (Cashflow), the Dutch or the English way: "12.345,67", "12,345.67", "12345,67" and "12.345" are all
// about twelve thousand. A separator with 1 or 2 digits behind it is the decimal, one with 3 is for thousands. Anything else
// can't be read (null), never a guess. (31 Dec 2026: "12.345,67" was dropped without a word and "12.345" was saved as 12 euro)
export function typedAmount(text: string): number | null {
  const m = text.replace(/[€\s]/g, "").match(/^(-?)([1-9]\d{0,2}([.,])\d{3}(?:\3\d{3})*|\d+)(?:([.,])(\d{1,2}))?$/)
  if (!m || (m[3] && m[3] === m[4])) return null
  return Number(`${m[1]}${m[2].replace(/[.,]/g, "")}.${m[5] || "0"}`)
}

// A saved amount in the box to change it: at most 2 decimals, so leaving the box as it is always reads back the same amount
export const amountText = (n: number) => String(Math.round(n * 100) / 100)
