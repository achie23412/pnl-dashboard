// Which pages have open to-dos, so the menu can put a grey dot next to them.
// The To-do list sends the full list whenever it changes; the menu also loads it once by itself.
import { calendarMustDos, todoPageCounts, type MustDo } from "@/lib/todo-group"
import { calendarAction } from "@/lib/todo-actions"
import { refreshCalendarDaily, savedCalendarEvents } from "@/lib/use-calendar-events"
import { readCache, writeCache } from "@/lib/cached-state"

export const TODO_PAGES_EVENT = "todo-pages"
export const TODO_PAGES_CACHE = "cache:todo-pages:v1"
export type TodoPages = { today: string; counts: Record<string, number> }

export { todoPageCounts, todoFixHref } from "@/lib/todo-group"

// The menu and Home read the list again after a data sync at most this often; after a save or a tick, soon
// (audit, 20 Dec 2026: every sync, ~3 minutes, made the menu read it again with Slack, Shopify and supplier checks)
export const TODO_RELOAD_MS = 10 * 60_000

// /api/todos/issues keeps each page's data 10 minutes per server. After a save that changes what the pages flag (a
// dispute answered, a ladder step applied; not a to-do tick), each reader's next read asks for fresh page data, so the
// item and its menu dot go at once instead of up to 10 minutes later (audit, 20 Dec 2026).
let dataChangedAt = 0
let issuesReadAt = 0
const CHANGED_CACHE = "cache:todos-changed:v1" // the same moment for this browser's other tabs and after a reload
export const noteDataChange = () => { dataChangedAt = Date.now(); writeCache(CHANGED_CACHE, dataChangedAt) }
// The last finished page check from the database, with the time it was read: for a first open without a list in this browser
// (owner, 2 Jan 2027: "go fix all", it took 11 seconds). null = none, or something was saved here after it
export async function savedIssues(): Promise<{ auto: MustDo[]; missing: string[]; saved_at: string } | null> {
  const d = await fetch("/api/todos/issues?saved=1", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
  return d?.auto && Date.parse(d.saved_at) > (readCache<number>(CHANGED_CACHE) || 0) ? d : null
}
// lastRead: when this reader last read it; null = never (then the last read by anyone in this tab counts)
export function issuesUrl(lastRead: number | null): string {
  const fresh = dataChangedAt > (lastRead ?? issuesReadAt)
  issuesReadAt = Date.now()
  return fresh ? "/api/todos/issues?fresh=1" : "/api/todos/issues"
}

// Components that show the list (the To-do panel, Home's next best action) send its counts to the menu themselves.
// While one is on screen the menu doesn't read the list a second time: two reads a moment apart could say different
// numbers (the panel count must equal the sidebar badge).
let owners = 0
export const ownTodoList = () => { owners++; return () => { owners-- } }
export const todoListShown = () => owners > 0

// The To-do list's rows from its three sources: must-dos from the data (/api/todos), what the pages flag
// (/api/todos/issues) and the calendar. The menu, Home, Workflows and the To-do page count this same list.
export function mergeMustDos(today: string, auto: MustDo[], issues: MustDo[], done: Set<string>): MustDo[] {
  return [
    ...auto,
    ...issues.map((x) => ({ ...x, done: x.done || done.has(x.key) })),
    ...calendarMustDos(savedCalendarEvents(), today, done, calendarAction),
  ]
}

// Reads the whole list and works out the counts per page. null when /api/todos or the page check didn't answer: half a
// list gave a lower number in the menu, as if the work was done, so the menu keeps its last one (audit, 22 Dec 2026).
// The calendar's saved events are read again once a day first.
export async function loadTodoCounts(lastRead: number | null): Promise<TodoPages | null> {
  const before = issuesReadAt
  const [t, i] = await Promise.all([
    fetch("/api/todos", { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null),
    fetch(issuesUrl(lastRead), { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null),
  ])
  if (!i) issuesReadAt = before // not read, so the next read still asks for fresh page data after a save
  if (!t?.today || !i) return null
  await refreshCalendarDaily(t.today).catch(() => {})
  return { today: t.today, counts: todoPageCounts(mergeMustDos(t.today, t.auto || [], i.auto || [], new Set<string>(t.doneKeys || []))) }
}

// Saves the counts and tells the menu
export function sendTodoCounts(v: TodoPages) {
  writeCache(TODO_PAGES_CACHE, v)
  window.dispatchEvent(new CustomEvent(TODO_PAGES_EVENT, { detail: v }))
}
