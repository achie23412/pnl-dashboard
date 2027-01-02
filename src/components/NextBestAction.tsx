"use client"
// Main Hub: the one must-do to do first (from the To-do list), with Fix → and Done.
// Ticking it here ticks it on the To-do list and updates the grey dots in the menu.
import { useCallback, useEffect, useRef, useState } from "react"
import { calendarMustDos, groupMustDos, sortMustDos, type MustDo } from "@/lib/todo-group"
import { calendarAction } from "@/lib/todo-actions"
import { refreshCalendarDaily, savedCalendarEvents } from "@/lib/use-calendar-events"
import { readCache, writeCache } from "@/lib/cached-state"
import { useLiveReload } from "@/lib/live"
import { issuesUrl, ownTodoList, savedIssues, sendTodoCounts, todoFixHref, todoPageCounts, TODO_PAGES_CACHE, TODO_PAGES_EVENT, TODO_RELOAD_MS, type TodoPages } from "@/lib/todo-pages"
import { Button } from "@/components/ui"

type Snapshot = { today: string; auto: MustDo[]; doneKeys: string[]; issues: MustDo[] }
const amsterdamDay = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
// The calendar's must-dos count here too: the same list and number as the To-do page
const merge = (day: string, auto: MustDo[], issues: MustDo[], done: Set<string>) =>
  sortMustDos([...auto, ...issues, ...calendarMustDos(savedCalendarEvents(), day, done, calendarAction)].map((t) => ({ ...t, done: t.done || done.has(t.key) })))

export function NextBestAction() {
  const [today, setToday] = useState<string | null>(null)
  const [items, setItems] = useState<MustDo[] | null>(null)
  const [busy, setBusy] = useState(false)
  const [why, setWhy] = useState(false)
  // Home stays in step with the menu badge (audit, 20 Dec 2026: it loaded once, so with Home left open its "N open" and
  // next action stayed as they were while the badge moved on). It reads the list again after a save or a tick, and
  // after a data sync at most every 10 minutes, and sends its counts to the menu, which then doesn't read it itself.
  const alive = useRef(true)
  const lastLoad = useRef(0)
  const lastTick = useRef(0) // a Done click here: a read that started before it is dropped
  const issuesRead = useRef<number | null>(null)
  const issuesNow = useRef<MustDo[]>([]) // the page issues in the list shown (kept when a read of them fails)
  const issuesKnown = useRef(false) // issuesNow came from a read or the saved list (else the menu isn't sent a count)

  const saved = useRef<Promise<void> | null>(null) // no list of today in this browser: the last finished one from the database
  const load = useCallback(async () => {
    const started = (lastLoad.current = Date.now())
    // The calendar's saved events are read again once a day (they were only refreshed by the To-do and Calendar pages)
    const [t] = await Promise.all([
      fetch("/api/todos", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null),
      refreshCalendarDaily(amsterdamDay()).catch(() => {}),
      saved.current,
    ])
    if (!t?.today || !alive.current || lastTick.current > started) return
    const done = new Set<string>(t.doneKeys || [])
    setToday(t.today)
    const first = merge(t.today, t.auto || [], issuesNow.current, done)
    setItems(first)
    if (issuesKnown.current) sendTodoCounts({ today: t.today, counts: todoPageCounts(first) }) // the menu says what Home shows
    const i = await fetch(issuesUrl(issuesRead.current), { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null)
    if (!alive.current || lastTick.current > started) return
    if (i) {
      issuesRead.current = started
      issuesNow.current = i.auto || []
      issuesKnown.current = true
    }
    const list = merge(t.today, t.auto || [], issuesNow.current, done)
    setItems(list)
    // Without the page issues the count would be too low: the menu keeps its own then
    if (issuesKnown.current) sendTodoCounts({ today: t.today, counts: todoPageCounts(list) })
  }, [])

  useEffect(() => {
    alive.current = true
    // The To-do list's last saved list first (instant), then today's fresh list
    const c = readCache<Snapshot>("cache:todos:v1")
    if (c && c.today === amsterdamDay()) {
      issuesNow.current = c.issues
      issuesKnown.current = true
      setToday(c.today)
      setItems(merge(c.today, c.auto, c.issues, new Set(c.doneKeys)))
    } else {
      saved.current = savedIssues().then((d) => {
        if (!d || issuesKnown.current) return
        issuesNow.current = d.auto
        issuesKnown.current = true
      })
    }
    load()
    const release = ownTodoList()
    return () => { alive.current = false; release() }
  }, [load])
  useLiveReload((reason) => (reason === "change" || Date.now() - lastLoad.current >= TODO_RELOAD_MS ? load() : undefined))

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
      body: JSON.stringify({ auto_key: i.key, label: i.title, done: true, ids: i.ids }), // ids: which items an issue tick covers
    }).then((r) => (r.ok ? i.key : null)).catch(() => null)))
    setBusy(false)
    const keys = new Set(saved.filter((k): k is string => !!k))
    if (!keys.size) return
    lastTick.current = Date.now()
    issuesNow.current = issuesNow.current.map((t) => (keys.has(t.key) ? { ...t, done: true } : t))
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
