// The To-do page opens at once (owner, 2 Jan 2027: "go fix all"): the page check reads eight other pages (10.8 s), so its
// last finished list is kept in sync_status, per login, and shown with its time until the new one is in. The ticks are never
// in it: they are read at that moment. Pure, except that it only makes sense on the server (api/todos/issues).
import type { AutoTodo } from "@/lib/todo-rules"

export const savedKey = (role: string) => `todos-issues:${role}`
// When somebody last saved something that changes what the pages flag (?fresh=1): a list read before that could show an
// item that is handled already
export const CHANGED_KEY = "todos-issues-changed"
const MAX_AGE = 6 * 3600_000 // the warm job makes a new one every hour

// Finished = every page and every small read answered. Tickets CommsLayer hasn't given yet are the one exception (there
// are some almost every time): the list is kept with that note, and the page shows the note with it
export const isFinished = (missing: string[], reads: unknown[]) =>
  missing.every((m) => /^Inbox Queue \(\d+ tickets? not read yet\)$/.test(m)) && reads.every((r) => r !== null && r !== undefined && r !== false)

export type SavedTodos = { auto: AutoTodo[]; missing: string[] }
type Row = { key: string; ran_at: string | null; result: unknown }
// null = nothing to show: never saved, too old, or something changed since it was read. ran_at = when its oldest part was read
export function usableList(rows: Row[] | null, role: string | null, now: number): (SavedTodos & { saved_at: string }) | null {
  const row = role ? rows?.find((r) => r.key === savedKey(role)) : undefined
  const at = Date.parse(row?.ran_at || ""), list = row?.result as SavedTodos | null | undefined
  const changed = Date.parse(rows?.find((r) => r.key === CHANGED_KEY)?.ran_at || "") || 0
  if (!list?.auto || !(now - at < MAX_AGE) || at < changed) return null
  return { auto: list.auto, missing: list.missing || [], saved_at: row!.ran_at! }
}
