// The weekly HIGH COST message: text and the supplier's numbered answers (pure; tested in tests/cost-week.test.mjs).
// Owner, 20 Dec 2026, exactly as shown:
//   HIGH COST · USAdrop · week 52
//   These products cost more than 32% of our price. Can you do better?
//   Reply in this thread with the new price per line, or "can't" and why.
//   1. Men's Quilted Gilet (Carter & Collins) · Quotation: $38.00 · Can you do: $34.10 or less
// The old supplier's chat gets the same message without a supplier name (never name it in Slack).

export type WeekLine = { product: string; store: string; quotation: string; canDo: string }

// ISO week (Monday first) in Amsterdam: { year, week } and a key like "2026-W52"
export function isoWeek(d: Date): { year: number; week: number; key: string } {
  const ams = new Date(d.toLocaleString("en-US", { timeZone: "Europe/Amsterdam" }))
  const t = new Date(Date.UTC(ams.getFullYear(), ams.getMonth(), ams.getDate()))
  const day = t.getUTCDay() || 7
  t.setUTCDate(t.getUTCDate() + 4 - day)
  const year = t.getUTCFullYear()
  const week = Math.ceil(((t.getTime() - Date.UTC(year, 0, 1)) / 86400000 + 1) / 7)
  return { year, week, key: `${year}-W${String(week).padStart(2, "0")}` }
}

export function weekText(supplierName: string | null, week: number, lines: WeekLine[], limitPct = 32): string {
  return [
    `HIGH COST${supplierName ? ` · ${supplierName}` : ""} · week ${week}`,
    `These products cost more than ${limitPct}% of our price. Can you do better?`,
    `Reply in this thread with the new price per line, or "can't" and why.`,
    ...lines.map((l, i) => `${i + 1}. ${l.product} (${l.store}) · Quotation: ${l.quotation} · Can you do: ${l.canDo}`),
  ].join("\n")
}

// "1. 34.10" / "#2 can't, fabric price" / "3) 29" / "4 - 31.5" → [{ n: 1, text: "34.10" }, …]. A line without a number
// at the start belongs to the line above it; text before the first number is returned as loose.
export function numberedAnswers(text: string, max: number): { answers: { n: number; text: string }[]; loose: string } {
  const answers: { n: number; text: string }[] = []
  let loose = ""
  const clean = String(text || "").replace(/<[^>|]+(?:\|([^>]*))?>/g, (_, l) => l || "").replace(/[*_`]/g, "")
  for (const raw of clean.split(/\n+/)) {
    const line = raw.trim()
    if (!line) continue
    const m = line.match(/^(?:no\.?\s*|line\s*|#)?(\d{1,3})\s*(?:[.):\-–]\s*|\s+)(.+)$/i)
    const n = m ? Number(m[1]) : 0
    if (m && n >= 1 && n <= max) answers.push({ n, text: m[2].trim() })
    else if (answers.length) answers[answers.length - 1].text += ` ${line}`
    else loose += `${loose ? " " : ""}${line}`
  }
  return { answers, loose }
}

// The one reminder under the weekly list (owner, 20 Dec 2026: at most 1 "Still waiting", then Keano's To-do)
export const WEEK_REMIND_HOURS = 72 // Monday 09:00 → Thursday 09:00
export const WEEK_TODO_HOURS = 24 // after the reminder, still nothing → To-do
export const weekReminder = (lines: number) => `Still waiting for your prices on ${lines === 1 ? "this line" : `these ${lines} lines`}. One line number and a price (or "can't") per line.`
