// One silent reload of a page part at a time (lib/live.ts). A save, sync or newer answer that comes in while a reload is
// still busy runs one more reload right after it: before, it was dropped, and what you just saved stayed invisible
// until the next tick (audit, 22 Dec 2026). A plain tick or coming back to the tab is not repeated.
import type { LiveReason } from "@/lib/live"

const REPEAT: LiveReason[] = ["change", "sync", "fresh"] // most important first: several missed ones become one reload

export function reloadQueue(reload: (reason: LiveReason) => unknown) {
  let running = false
  let stopped = false
  let again: LiveReason | null = null
  const run = (reason: LiveReason) => {
    if (stopped) return
    if (running) {
      const p = REPEAT.indexOf(reason)
      if (p >= 0 && (again === null || p < REPEAT.indexOf(again))) again = reason
      return
    }
    running = true
    Promise.resolve()
      .then(() => reload(reason))
      .catch(() => {})
      .finally(() => {
        running = false
        const next = again
        again = null
        if (next) run(next)
      })
  }
  return { run, stop: () => { stopped = true } } // stop: the page part is gone, nothing waits anymore
}
