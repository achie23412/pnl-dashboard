// Which pages have open to-dos, so the menu can put a grey dot next to them.
// The To-do list sends the full list whenever it changes; the menu also loads it once by itself.
export const TODO_PAGES_EVENT = "todo-pages"
export const TODO_PAGES_CACHE = "cache:todo-pages:v1"
export type TodoPages = { today: string; counts: Record<string, number> }

export { todoPageCounts, todoFixHref } from "@/lib/todo-group"
