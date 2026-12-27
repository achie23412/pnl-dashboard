// One row per problem on the To-do list. Home ("N open"), the menu and the To-do page all count with this, so they
// always say the same number (Home said 50 and To-do 23 for the same list, 19 Dec 2026).
import type { AutoTodo } from "@/lib/todo-rules"

export type MustDo = AutoTodo & { done: boolean; due?: string }
export type TodoArea = "ads" | "products" | "orders" | "customers" | "money" | "season" | "system"
export type TodoGroup = { id: string; title: string; items: MustDo[]; done: boolean; high: boolean; first: MustDo; area: TodoArea; where: string; href: string | null }
type CalEvent = { date: string; label: string; type: string; note?: string; store?: string }
type Action = (e: CalEvent) => { fix: string; href: string | null; hrefLabel?: string }

const STORE_SHORT: Record<string, string> = {
  LUMEGLASSES: "Lumé",
  Blinky: "Blinky",
  "Walsh & Farley": "W&F",
  "Carter & Collins": "C&C",
  "Susan & Allen": "S&A",
  "Helen Downey": "M&S AU",
}

// The first number in a title, and the title with that number taken out ("Fix the address on # orders")
const WORDS = "order|invoice|product|customer|refund|dispute|ticket|change"
const numIn = (t: string) => {
  const m = t.match(/\d+/)
  return m ? { n: Number(m[0]), tpl: t.replace(/\d+/, "#").replace(new RegExp(`\\b(${WORDS})s?\\b`), "$1s") } : null
}
const plural = (t: string, n: number) => (n === 1 ? t.replace(new RegExp(`\\b(${WORDS})s\\b`), "$1") : t)

// "List 113 season keywords (US)" + UK + IE + AU = one row
const SEASON = /^(list|push budget on) \d+ season keywords/i
const seasonId = (m: MustDo) => (m.key.startsWith("cal:") ? m.title.match(SEASON)?.[1].toLowerCase().replace(/\s+/g, "-") : undefined)

const AREA: [RegExp, TodoArea][] = [
  [/^\/(inbox-queue|disputes|supplier-chats)/, "customers"],
  [/^\/(refunds|refund-report|cogs-invoices|price-deductions|supplier-costs|store-credit)/, "money"],
  [/^\/(order-issues|fulfillment-risks|shipments|supplier-issues|supplier-cases|quality-checks|workflows)/, "orders"],
  [/^\/(season-board|keyword-maker|calendar)/, "season"],
  [/^\/(product-actions|price-ladder|product-launch|gmc-health|risky-products|opportunities|product-importer|quotations)/, "products"],
]
export function todoArea(m: MustDo): TodoArea {
  if (/^(below-be|roas-drop|winners|exclusions|simo-midnight|unusual):/.test(m.key)) return "ads"
  if (/^(automation|refresh-errors|refresh-stale|cvr-tokens|coach-report)/.test(m.key)) return "system"
  if (m.key.startsWith("cal:")) return "season"
  if (/^issue:(slack-ask|cost-week-loose)/.test(m.key)) return "customers" // Slack questions: with Supplier chats
  if (m.key.startsWith("issue:refund-cancel")) return "orders"
  return AREA.find(([re]) => m.href && re.test(m.href))?.[1] || "system"
}

// Small grey text behind a title: the stores, each once ("W&F · C&C"), else the page it belongs to
function whereOf(items: MustDo[]): string {
  // "Walsh & Farley: run exclusions" already names its store
  const own = items.length === 1 && items[0].store
  if (own && items[0].title.startsWith(own === "LUMEGLASSES" ? "Lumé" : own)) return ""
  const stores = Array.from(new Set(items.flatMap((i) => (i.store ? i.store.split(", ").map((s) => STORE_SHORT[s] || s) : []))))
  if (stores.length) return stores.join(" · ")
  const f = items[0]
  // Slack lines: the chat names, not "Open in Slack" (that's already the button)
  if (/^https?:/.test(f.href || "")) return Array.from(new Set(items.map((i) => (i.source.match(/#[\w-]+/) || [""])[0]).filter(Boolean))).reduce((t, c, i, all) => (i ? t : all.length > 1 ? `${c} +${all.length - 1}` : c), "")
  return (f.hrefLabel?.split("→")[0] || f.source.split(/[:(,]/)[0]).trim()
}

export function groupMustDos(list: MustDo[]): TodoGroup[] {
  const map = new Map<string, MustDo[]>()
  for (const m of list) {
    const type = m.key.startsWith("issue:") ? m.key.split(":")[1] : seasonId(m)
    const id = type ? `issue:${type}:${m.done ? "done" : "open"}` : m.key
    map.set(id, [...(map.get(id) || []), m])
  }
  return Array.from(map.entries()).map(([id, items]) => {
    const first = items[0]
    const season = seasonId(first)
    let title = first.title
    if (items.length > 1 && first.group && items.every((i) => i.group === first.group)) {
      title = plural(first.group.replace("#", String(items.length)), items.length)
    } else if (items.length > 1) {
      const parts = items.map((i) => numIn(season ? i.title.replace(/\s*\([A-Z]{2}\).*$/, "") : i.title))
      if (parts.every((x) => x && x.tpl === parts[0]!.tpl)) {
        const n = parts.reduce((a, x) => a + x!.n, 0)
        title = plural(parts[0]!.tpl.replace("#", String(n)), n)
      } else title = `${first.title} (+${items.length - 1} more)`
    }
    return { id, title, items, done: items.every((i) => i.done), high: items.some((i) => i.priority === "high"), first, area: todoArea(first), where: whereOf(items), href: first.href }
  })
}

// Open first, urgent first; the rest keeps its order
export const sortMustDos = (list: MustDo[]): MustDo[] =>
  [...list].sort((a, b) => Number(a.done) - Number(b.done) || (a.priority === "high" ? 0 : 1) - (b.priority === "high" ? 0 : 1))

const addDays = (d: string, n: number) => {
  const x = new Date(d + "T00:00:00Z")
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}

// Calendar must-dos: today's events (not plain season markers), must-do deadlines in the next 2 days, and season
// keyword tasks, which stay open for their whole month
export function calendarMustDos(events: CalEvent[], today: string, doneKeys: Set<string>, action: Action): MustDo[] {
  return events
    .filter((e) =>
      (e.date === today && e.type !== "season") ||
      (e.type === "deadline" && e.date > today && e.date <= addDays(today, 2)) ||
      (/season keywords/i.test(e.label) && e.date < today && e.date.slice(0, 7) === today.slice(0, 7)))
    .map((e) => {
      const key = `cal:${e.date}:${e.label}`
      const days = Math.round((Date.parse(e.date) - Date.parse(today)) / 86400000)
      return {
        key,
        title: days > 0 ? `${e.label} (in ${days} ${days === 1 ? "day" : "days"})` : e.label,
        why: e.note || "",
        source: "Calendar",
        ...action(e),
        priority: e.type === "deadline" || e.type === "shipping" ? ("high" as const) : ("normal" as const),
        store: e.store,
        done: doneKeys.has(key),
        due: e.date,
      }
    })
}

// Open to-dos per page, for the grey dots in the menu
export function todoPageCounts(items: MustDo[]): Record<string, number> {
  const counts: Record<string, number> = {}
  // Counted in rows, like the To-do page shows them (the same problem in 4 stores = 1)
  const open = groupMustDos(items).filter((g) => !g.done)
  for (const g of open) {
    if (!g.href || !g.href.startsWith("/")) continue
    const path = g.href.split(/[?#]/)[0]
    counts[path] = (counts[path] || 0) + 1
  }
  if (open.length) counts["/todos"] = open.length
  return counts
}

// The "Fix →" link of a must-do: its page, with the problem passed along so the page can show it. Pages filter on
// fix_store, so a to-do for several stores sends none.
export function todoFixHref(m: { href: string | null; title: string; why: string; fix: string; source: string; store?: string }): string | null {
  if (m.href && /^https?:/.test(m.href)) return m.href // a Slack thread: opened as it is
  return m.href
    ? `${m.href}${m.href.includes("?") ? "&" : "?"}fix_title=${encodeURIComponent(m.title)}&fix_why=${encodeURIComponent(m.why)}&fix_action=${encodeURIComponent(m.fix)}&fix_source=${encodeURIComponent(m.source)}${m.store && !m.store.includes(", ") ? `&fix_store=${encodeURIComponent(m.store)}` : ""}`
    : null
}
