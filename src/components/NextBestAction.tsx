"use client"
// Main Hub: the one must-do to do first (from the To-do list), with Fix → and Done.
// Ticking it here ticks it on the To-do list and updates the grey dots in the menu.
import { useEffect, useState } from "react"
import { calendarMustDos, groupMustDos, sortMustDos, type MustDo } from "@/lib/todo-group"
import { calendarAction } from "@/lib/todo-actions"
import { savedCalendarEvents } from "@/lib/use-calendar-events"
import { readCache, writeCache } from "@/lib/cached-state"
import { todoFixHref, todoPageCounts, TODO_PAGES_CACHE, TODO_PAGES_EVENT, type TodoPages } from "@/lib/todo-pages"
import { Button } from "@/components/ui"

type Snapshot = { today: string; auto: MustDo[]; doneKeys: string[]; issues: MustDo[] }
const amsterdamDay = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

export function NextBestAction() {
  const [today, setToday] = useState<string | null>(null)
  const [items, setItems] = useState<MustDo[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [why, setWhy] = useState(false)

  useEffect(() => {
    // The To-do list's last saved list first (instant), then today's fresh list
    const c = readCache<Snapshot>("cache:todos:v1")
    // The calendar's must-dos count here too: the same list and number as the To-do page
    const merge = (day: string, auto: MustDo[], issues: MustDo[], done: Set<string>) =>
      sortMustDos([...auto, ...issues, ...calendarMustDos(savedCalendarEvents(), day, done, calendarAction)].map((t) => ({ ...t, done: t.done || done.has(t.key) })))
    if (c && c.today === amsterdamDay()) {
      setToday(c.today)
      setItems(merge(c.today, c.auto, c.issues, new Set(c.doneKeys)))
    }
    let live = true
    fetch("/api/todos", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then(async (t) => {
        if (!t?.today || !live) return
        const done = new Set<string>(t.doneKeys || [])
        setToday(t.today)
        setItems((old) => merge(t.today, t.auto || [], (old || []).filter((x) => x.key.startsWith("issue:")), done))
        const i = await fetch("/api/todos/issues", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
        if (i && live) setItems(merge(t.today, t.auto || [], i.auto || [], done))
      })
      .catch(() => {})
    return () => { live = false }
  }, [])

  if (!items) return null
  // The same rows as on the To-do page, urgent first
  const open = groupMustDos(items).filter((g) => !g.done)
  const group = open[0]
  const next = group?.first
  if (!next) {
    return (
      <div className="attention-row">
        <span className="w-2 h-2 rounded-full shrink-0" style={{ background: "var(--green)" }} />
        <span className="text-[14px]" style={{ color: "var(--text-muted)" }}>Every must-do for today is done.</span>
      </div>
    )
  }

  async function markDone() {
    if (!next) return
    setBusy(true)
    // A row can hold the same problem in several stores: Done ticks them all, like on the To-do page
    const saved = await Promise.all(group.items.map((i) => fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_key: i.key, label: i.title, done: true }),
    }).then((r) => (r.ok ? i.key : null)).catch(() => null)))
    setBusy(false)
    const keys = new Set(saved.filter((k): k is string => !!k))
    if (!keys.size) return
    const updated = (items || []).map((t) => (keys.has(t.key) ? { ...t, done: true } : t))
    setItems(updated)
    // Keep the menu dots and the To-do list's saved list in step
    if (today) {
      const v: TodoPages = { today, counts: todoPageCounts(updated) }
      writeCache(TODO_PAGES_CACHE, v)
      window.dispatchEvent(new CustomEvent(TODO_PAGES_EVENT, { detail: v }))
      const c = readCache<Snapshot & Record<string, unknown>>("cache:todos:v1")
      if (c && c.today === today) writeCache("cache:todos:v1", { ...c, doneKeys: Array.from(new Set([...c.doneKeys, ...Array.from(keys)])) })
    }
  }

  const many = group.items.length > 1
  const href = many ? group.href : todoFixHref(next)
  const high = group.high
  const details = many ? group.items.map((i) => i.title).slice(0, 5).join(" · ") : [next.why, next.fix].filter(Boolean).join(" · ")
  return (
    <div>
      <div className="attention-row">
        <span className="w-2 h-2 rounded-full shrink-0" title={high ? "Urgent" : undefined} style={{ background: high ? "var(--red)" : "var(--accent)" }} />
        <span className="attention-label text-[12.5px] shrink-0" style={{ color: "var(--text-dim)" }}>Next best action</span>
        <span className="text-[14.5px] font-medium tracking-[-0.01em] min-w-0" style={{ color: "var(--text)" }}>{group.title}</span>
        {details && (
          <button type="button" onClick={() => setWhy((w) => !w)} aria-expanded={why} className="text-[12.5px] shrink-0 hover:underline" style={{ color: "#64b5ff" }}>
            {why ? "Hide" : "Why?"}
          </button>
        )}
        <div className="flex items-center gap-2 shrink-0 ml-auto">
          {/* one place: To-do is in the menu, so no "See all" link here (owner, 17 Dec 2026) */}
          <span className="text-[12.5px] px-2" style={{ color: "var(--text-dim)" }}>{open.length} open</span>
          <Button variant="secondary" onClick={markDone} disabled={busy}>{busy ? "Saving…" : "Done"}</Button>
          {href && <Button variant="primary" href={href}>Fix →</Button>}
        </div>
      </div>
      {why && (
        <div className="text-[13px] leading-relaxed max-w-4xl" style={{ color: "var(--text-muted)", padding: "0 var(--space-card) 14px calc(var(--space-card) + 22px)" }}>
          {details} <span style={{ color: "var(--text-dim)" }}>({next.source.split(/[:(]/)[0].trim()})</span>
        </div>
      )}
    </div>
  )
}
