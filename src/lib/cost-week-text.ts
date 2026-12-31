// The weekly list with lower prices: text and the supplier's numbered answers (pure; tested in tests/cost-week.test.mjs).
// Owner, 31 Dec 2026 ("Fewer price requests: 54 of 70 got no answer, one list a week may work better", "go fix also"):
// every request for a lower price is a line on one list a week, the products that sell the most first, 10 at most.
//   *LOWER PRICES* · week 1
//   We sell these 10 products the most and need a lower price for them.
//   Please answer in this thread per line, for example "1. 34.10", or "1. can't" and why.
//   1. Men's Quilted Gilet (Carter & Collins) · 23 sold in 30 days · you ask $38.00 · can you do $34.10?
// ShipGoods is never named to USAdrop: "our old supplier".

import { COUNTED } from "./slack-words"

export const WEEK_HEAD = "LOWER PRICES"
export const WEEK_MAX = 10 // the dashboard's own limit: a longer list isn't answered line by line
export type WeekLine = { product: string; store: string; sold: number; price: string; target?: string; old?: string; link?: string }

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

export function weekLine(l: WeekLine, n: number): string {
  const cny = l.link?.match(/¥\s?[\d.]+/)?.[0], url = l.link?.match(/https?:\/\/\S+/)?.[0]
  const want = l.old ? `our old supplier asked ${l.old}, can you match it?` : l.target ? `can you do ${l.target}?` : "what is your best price?"
  return [`${n}. ${l.product} (${l.store})`, `${l.sold} sold in 30 days`, ...(l.price ? [`you ask ${l.price}`] : []), ...(url ? [`<${url}|same product on 1688${cny ? ` for ${cny}` : ""}>`] : []), want].join(" · ")
}
export function weekText(week: number, lines: WeekLine[], usadrop: boolean): string {
  const one = lines.length === 1
  return [
    `*${WEEK_HEAD}* · week ${week}`,
    `We sell ${one ? "this product" : `these ${lines.length} products`} the most and need a lower price for ${one ? "it" : "them"}.`,
    `Please answer in this thread per line, for example "1. 34.10", or "1. can't" and why.${usadrop ? " Please put a new price in your dashboard (Ready for quotation) too." : ""}`,
    ...lines.map((l, i) => weekLine(l, i + 1)),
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
    // "8.90" is a price and "2 days more" an amount of days, no line 8 or 2; "1.34.10" is line 1
    const m = /^\d{1,3}[.,]\d{1,2}(?![\d.,]\d|\d)/.test(line) || COUNTED.test(line) ? null : line.match(/^(?:no\.?\s*|line\s*|#)?(\d{1,3})\s*(?:[.):\-–]\s*|\s+)(.+)$/i)
    const n = m ? Number(m[1]) : 0
    if (m && n >= 1 && n <= max) answers.push({ n, text: m[2].trim() })
    else if (answers.length) answers[answers.length - 1].text += ` ${line}`
    else loose += `${loose ? " " : ""}${line}`
  }
  // One product on the list: whatever they write is about that one
  return max === 1 && loose && !answers.length ? { answers: [{ n: 1, text: loose }], loose: "" } : { answers, loose }
}

export const WEEK_TODO_HOURS = 72 // no answer by then → one line on Keano's To-do. No reminder in Slack (owner, 24 Dec 2026)
