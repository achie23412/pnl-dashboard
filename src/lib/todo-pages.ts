// Which pages have open to-dos, so the menu can put a grey dot next to them.
// The To-do list sends the full list whenever it changes; the menu also loads it once by itself.
export const TODO_PAGES_EVENT = "todo-pages"
export const TODO_PAGES_CACHE = "cache:todo-pages:v1"
export type TodoPages = { today: string; counts: Record<string, number> }

export function todoPageCounts(items: { href: string | null; done: boolean }[]): Record<string, number> {
  const counts: Record<string, number> = {}
  let open = 0
  for (const i of items) {
    if (i.done) continue
    open++
    if (!i.href || !i.href.startsWith("/")) continue
    const path = i.href.split(/[?#]/)[0]
    counts[path] = (counts[path] || 0) + 1
  }
  if (open) counts["/todos"] = open
  return counts
}

// The "Fix →" link of a must-do: its page, with the problem passed along so the page can show it
export function todoFixHref(m: { href: string | null; title: string; why: string; fix: string; source: string; store?: string }): string | null {
  return m.href
    ? `${m.href}${m.href.includes("?") ? "&" : "?"}fix_title=${encodeURIComponent(m.title)}&fix_why=${encodeURIComponent(m.why)}&fix_action=${encodeURIComponent(m.fix)}&fix_source=${encodeURIComponent(m.source)}${m.store ? `&fix_store=${encodeURIComponent(m.store)}` : ""}`
    : null
}
