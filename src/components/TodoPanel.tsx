"use client"
// The To-do list: must-dos from the data and our own tasks. Calm version (owner, 19 Dec 2026): tabs instead of red rows,
// the first one open, ticks that draw themselves, and Undo after a tick or a delete.
import { storeLabel } from "@/lib/constants"
import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useLiveReload } from "@/lib/live"
import { calendarMustDos, groupMustDos, sortMustDos, type MustDo, type TodoArea, type TodoGroup } from "@/lib/todo-group"
import { CheckCircle, Fold, ProgressRing, SlidingTabs, UndoToast, spotlight, type Toast } from "@/components/motion"
import { LineIcon } from "@/components/icons"
import { Button } from "@/components/ui"
import { issuesUrl, savedIssues, ownTodoList, todoFixHref, todoPageCounts, TODO_PAGES_CACHE, TODO_PAGES_EVENT, type TodoPages } from "@/lib/todo-pages"
import { calendarAction } from "@/lib/todo-actions"
import { couldNotCheck } from "@/lib/dispute-rules"
import { SingleDatePicker } from "@/components/SingleDatePicker"
import { PillSelect } from "@/components/PillSelect"
import { readCache, writeCache } from "@/lib/cached-state"
import { useCalendarEvents } from "@/lib/use-calendar-events"

export type CustomTodo = {
  id: number
  label: string
  date: string | null
  store: string | null
  note: string | null
  done: boolean
  done_at: string | null
}

type CalEvent = { date: string; label: string; type: string; note?: string; store?: string }

type Props = {
  events?: CalEvent[] // Calendar page passes its events; elsewhere the panel loads them itself
  onCustomChange?: (todos: CustomTodo[]) => void
  progress?: boolean // the blue "left today" card on top (To-do page only)
}

const STORES = ["LUMEGLASSES", "Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const shortDate = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })
const AREAS: Record<TodoArea, { label: string; icon: string }> = {
  ads: { label: "Ads", icon: "trend" },
  products: { label: "Products", icon: "tag" },
  customers: { label: "Customers", icon: "users" },
  orders: { label: "Orders", icon: "truck" },
  money: { label: "Money", icon: "receipt" },
  season: { label: "Planning", icon: "calendar" },
  system: { label: "Dashboard", icon: "clock" },
}

// Last full list, so the panel shows everything at once and then refreshes quietly
type MustTab = "urgent" | "rest" | "done"
const CACHE_KEY = "cache:todos:v1"
type Snapshot = { today: string; auto: MustDo[]; custom: CustomTodo[]; doneKeys: string[]; issues: MustDo[]; issuesMissing: string[] }
const amsterdamDay = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

export function TodoPanel({ events: eventsProp, onCustomChange, progress = false }: Props) {
  const ownEvents = useCalendarEvents()
  const events = eventsProp ?? ownEvents
  const [today, setToday] = useState<string | null>(null)
  const [auto, setAuto] = useState<MustDo[]>([])
  const [custom, setCustom] = useState<CustomTodo[]>([])
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  // undefined = nothing clicked yet: the first must-do is open by itself
  const [openWhy, setOpenWhy] = useState<string | null | undefined>(undefined)
  const [form, setForm] = useState({ label: "", date: "", store: "" })
  const [adding, setAdding] = useState(false) // date, store and Add show once you start typing
  const [saving, setSaving] = useState(false)
  const [mustTab, setMustTab] = useState<MustTab | null>(null) // null = not picked: urgent while there are any
  const [area, setArea] = useState<TodoArea | null>(null) // picked in the blue card: only that kind of must-do
  const [taskTab, setTaskTab] = useState<"open" | "done">("open")
  // Rows just ticked stay in place for a second (the tick draws, the row folds away)
  const [leaving, setLeaving] = useState<{ id: string; at: number; tab: string; group?: TodoGroup; task?: CustomTodo }[]>([])
  const [toast, setToast] = useState<Toast | null>(null)
  // A deleted task is only really deleted when its Undo is gone
  const pendingDelete = useRef<CustomTodo | null>(null)
  const [hidden, setHidden] = useState<Set<number>>(new Set())
  // Issues flagged on the other pages (refunds, disputes, supplier, orders, stock, inbox) — loaded separately (slower)
  const [issues, setIssues] = useState<MustDo[]>([])
  const [issuesState, setIssuesState] = useState<"loading" | "done" | "error">("loading")
  const [issuesMissing, setIssuesMissing] = useState<string[]>([])
  const [savedAt, setSavedAt] = useState<string | null>(null) // the issues shown are the saved list of this time (lib/saved-todos.ts)
  const [listMissing, setListMissing] = useState<string[]>([]) // the same for this page's own list (/api/todos)
  // The page check failed and there is no saved list: not saved, and not counted in the menu, as an empty one (audit, 22 Dec 2026)
  const halfList = issuesState !== "done" && issues.length === 0

  // Show the last known list straight away; the fresh one replaces it when it arrives
  const [refreshing, setRefreshing] = useState(true)
  useEffect(() => {
    const c = readCache<Snapshot>(CACHE_KEY)
    // A list from an earlier day has yesterday's must-dos and ticks: wait for today's list instead
    if (!c || c.today !== amsterdamDay()) {
      // Meanwhile the last finished page check from the database, with its time
      const started = Date.now()
      savedIssues().then((d) => {
        if (!d || issuesRead.current) return // the new one was faster
        setIssues(keepTicks(d.auto, started))
        setIssuesMissing(d.missing)
        setSavedAt(d.saved_at)
      })
      return
    }
    setToday(c.today)
    setAuto(c.auto)
    setCustom(c.custom)
    setDoneKeys(new Set(c.doneKeys))
    setIssues(c.issues)
    setIssuesMissing(c.issuesMissing)
    setIssuesState("done")
    setLoading(false)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Ticks/removals still being saved: a live reload then would show the old state for a moment, so it waits.
  const writing = useRef(0)
  // When the last tick/removal started, and each must-do ticked here (key -> done, when). A list that was
  // requested before a tick (the issues request can take 45 s) must not undo that tick when it arrives.
  const lastWrite = useRef(0)
  const ticked = useRef(new Map<string, { done: boolean; at: number }>())
  const keepTicks = <T extends { key: string; done: boolean }>(xs: T[], started: number): T[] =>
    xs.map((x) => {
      const t = ticked.current.get(x.key)
      return t && t.at >= started ? { ...x, done: t.done } : x
    })
  const load = useCallback(async (silent = false) => {
    const started = Date.now()
    try {
      const res = await fetch("/api/todos", { cache: "no-store" })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      if (silent && (writing.current > 0 || lastWrite.current >= started)) return
      const keys = new Set<string>(data.doneKeys)
      ticked.current.forEach((t, k) => {
        if (t.at < started) return
        if (t.done) keys.add(k)
        else keys.delete(k)
      })
      setToday(data.today)
      setAuto(keepTicks(data.auto as MustDo[], started))
      setCustom(data.custom)
      setDoneKeys(keys)
      setListMissing(data.missing || [])
      setError(null)
      onCustomChange?.((data.custom as CustomTodo[]).filter((c) => c.id !== pendingDelete.current?.id))
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    }
    if (!silent) setLoading(false)
  }, [onCustomChange])

  // First load: both requests together, then one update of the screen

  // Fresh page data after a save elsewhere (a dispute answered, a ladder step applied): lib/todo-pages.ts issuesUrl
  const issuesRead = useRef<number | null>(null)
  const loadIssues = useCallback(
    (silent = false) => {
      const started = Date.now()
      return fetch(issuesUrl(issuesRead.current), { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((d) => {
          issuesRead.current = started
          if (silent && writing.current > 0) return
          setIssues(keepTicks((d.auto || []) as MustDo[], started))
          setIssuesMissing(d.missing || [])
          setIssuesState("done")
          setSavedAt(null)
        })
        .catch(() => { if (!silent) setIssuesState("error") })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )
  useEffect(() => {
    Promise.allSettled([load(), loadIssues()]).finally(() => setRefreshing(false))
  }, [load, loadIssues])
  // This list sends its counts to the menu (below), so the menu doesn't read it a second time meanwhile
  useEffect(() => ownTodoList(), [])
  // Save the latest full list for next time
  useEffect(() => {
    if (!today || refreshing || halfList || savedAt) return
    writeCache(CACHE_KEY, { today, auto, custom: custom.filter((c) => !hidden.has(c.id)), doneKeys: Array.from(doneKeys), issues, issuesMissing } satisfies Snapshot)
  }, [today, auto, custom, hidden, doneKeys, issues, issuesMissing, refreshing, halfList, savedAt])
  useLiveReload(() => Promise.all([load(true), loadIssues(true)]))
  const trackWrite = async <T,>(p: Promise<T>): Promise<T> => {
    writing.current++
    lastWrite.current = Date.now()
    try { return await p } finally { writing.current-- }
  }

  const calendarTodos = today ? calendarMustDos(events, today, doneKeys, calendarAction) : []
  const mustDos = sortMustDos([...auto, ...issues.map((t) => ({ ...t, done: t.done || doneKeys.has(t.key) })), ...calendarTodos])

  // Tell the menu which pages still have open to-dos (grey dots)
  const pageCounts = JSON.stringify(todoPageCounts(mustDos))
  useEffect(() => {
    if (!today || (refreshing && !savedAt) || halfList) return // the saved list counts too: the menu says what the page shows
    const v: TodoPages = { today, counts: JSON.parse(pageCounts) }
    writeCache(TODO_PAGES_CACHE, v)
    window.dispatchEvent(new CustomEvent(TODO_PAGES_EVENT, { detail: v }))
  }, [today, refreshing, halfList, savedAt, pageCounts])

  const setTick = (key: string, done: boolean) => {
    ticked.current.set(key, { done, at: Date.now() })
    setAuto((xs) => xs.map((x) => (x.key === key ? { ...x, done } : x)))
    setIssues((xs) => xs.map((x) => (x.key === key ? { ...x, done } : x)))
    setDoneKeys((s) => {
      const n = new Set(s)
      if (done) n.add(key)
      else n.delete(key)
      return n
    })
  }
  // `after`: an Undo waits for the tick it undoes, so the two saves can't swap
  const toggleAuto = async (t: MustDo, after?: Promise<unknown>): Promise<boolean> => {
    const next = !t.done
    setTick(t.key, next)
    await after
    // Not saved (e.g. the coach login can only view, or the database failed): show the real state again
    const ok = await trackWrite(fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_key: t.key, label: t.title, done: next, ids: t.ids }), // ids: which items an issue tick covers
    }).then((r) => r.ok).catch(() => false))
    if (!ok) setTick(t.key, !next)
    return ok
  }

  // One message at a time; a waiting delete goes through before the next one shows
  const say = (text: string, undo?: () => void, bad?: boolean) => {
    commitDelete()
    setToast({ id: Date.now(), text, undo, bad })
  }
  const leave = (row: { id: string; at: number; tab: string; group?: TodoGroup; task?: CustomTodo }) => {
    setLeaving((xs) => [...xs.filter((x) => x.id !== row.id), row])
    setTimeout(() => setLeaving((xs) => xs.filter((x) => x !== row)), 1060)
  }

  // Ticks every item of the row that isn't in that state yet
  const toggleGroup = async (g: TodoGroup, at: number, tab: string) => {
    const items = g.items.filter((i) => i.done === g.done)
    const saved = Promise.all(items.map((i) => toggleAuto(i)))
    if (!g.done) {
      leave({ id: g.id, at, tab, group: { ...g, done: true } })
      if (openWhy === g.id) setOpenWhy(undefined)
      say(`Done: ${g.title}`, () => {
        setToast(null)
        setLeaving((xs) => xs.filter((x) => x.id !== g.id))
        items.forEach((i) => toggleAuto({ ...i, done: true }, saved))
      })
    }
    if ((await saved).includes(false)) {
      setLeaving((xs) => xs.filter((x) => x.id !== g.id))
      say(`Not saved, still ${g.done ? "done" : "open"}: ${g.title}`, undefined, true)
    }
  }

  // One item inside a row (one store): the same message and Undo
  const itemTitle = (i: MustDo) => `${i.store && !i.store.includes(", ") && !i.title.startsWith(storeLabel(i.store)) ? `${storeLabel(i.store)}: ` : ""}${i.title}`
  const toggleItem = async (i: MustDo) => {
    const saved = toggleAuto(i)
    if (!i.done) say(`Done: ${itemTitle(i)}`, () => { setToast(null); toggleAuto({ ...i, done: true }, saved) })
    if (!(await saved)) say(`Not saved, still ${i.done ? "done" : "open"}: ${itemTitle(i)}`, undefined, true)
  }

  // "Send cancel in Slack" on a refunded order (owner, 23 Dec 2026). Only orders that really went out leave the list
  const [sending, setSending] = useState<string | null>(null)
  const sendCancels = async (items: MustDo[], id: string) => {
    const orders = items.flatMap((i) => (i.cancel ? [i.cancel] : []))
    if (!orders.length || sending) return
    setSending(id)
    type Sent = { store: string; order: string; supplier?: string; sent: boolean; case_id?: number; error?: string }
    const r = await trackWrite(fetch("/api/cases", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "cancel_refunded", orders }) })
      .then(async (x) => ({ httpOk: x.ok, ...((await x.json()) as { cancelled?: Sent[]; paused?: boolean; error?: string }) })).catch(() => null))
    setSending(null)
    if (!r?.httpOk || !r.cancelled) return say(`Not sent: ${r?.error || "no answer, try again"}`, undefined, true)
    const saved = r.cancelled.filter((c) => c.case_id)
    const gone = new Set(items.filter((i) => saved.some((c) => c.store === i.cancel?.store && c.order === i.cancel?.order)).map((i) => i.key))
    setIssues((xs) => xs.filter((x) => !gone.has(x.key)))
    const names = (xs: Sent[]) => xs.map((c) => c.order).join(", ")
    const sent = saved.filter((c) => c.sent), later = saved.filter((c) => !c.sent), bad = r.cancelled.filter((c) => !c.case_id)
    say([
      sent.length && `Cancel sent in Slack: ${names(sent)}`,
      later.length && (r.paused ? `Saved, not sent: Slack posting is paused (${names(later)})` : `Goes out within 15 minutes: ${names(later)}`),
      ...bad.map((c) => `Not sent, ${c.order}: ${c.error}`),
    ].filter(Boolean).join(" · "), undefined, bad.length > 0)
  }

  const latest = useRef(custom)
  latest.current = custom
  const setTask = async (t: CustomTodo, next: boolean, after?: Promise<unknown>) => {
    const put = (done: boolean) => {
      latest.current = latest.current.map((x) => (x.id === t.id ? { ...x, done, done_at: done ? new Date().toISOString() : null } : x))
      setCustom(latest.current)
      onCustomChange?.(latest.current)
    }
    put(next)
    await after
    const ok = await trackWrite(fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: t.id, done: next }),
    }).then((r) => r.ok).catch(() => false))
    if (!ok) {
      put(!next)
      setLeaving((xs) => xs.filter((x) => x.id !== `task:${t.id}`))
      say(`Not saved, still ${next ? "open" : "done"}: ${t.label}`, undefined, true)
    }
  }
  const toggleCustom = (t: CustomTodo, at: number) => {
    const saved = setTask(t, !t.done)
    if (!t.done) {
      leave({ id: `task:${t.id}`, at, tab: "open", task: { ...t, done: true } })
      say(`Done: ${t.label}`, () => {
        setToast(null)
        setLeaving((xs) => xs.filter((x) => x.id !== `task:${t.id}`))
        setTask(t, false, saved)
      })
    }
  }

  // Delete: gone from the list at once, from the database when the Undo message leaves (or the page is closed)
  const show = (t: CustomTodo) => setHidden((s) => new Set(Array.from(s).filter((id) => id !== t.id)))
  const commitDelete = () => {
    const t = pendingDelete.current
    if (!t) return
    pendingDelete.current = null
    trackWrite(fetch(`/api/todos?id=${t.id}`, { method: "DELETE", keepalive: true }).then((r) => r.ok).catch(() => false)).then((ok) => {
      if (ok) setCustom((xs) => xs.filter((x) => x.id !== t.id))
      else {
        show(t)
        setToast({ id: Date.now(), text: `Not deleted: ${t.label}`, bad: true })
      }
    })
  }
  const removeCustom = (t: CustomTodo) => {
    say(`Deleted: ${t.label}`, () => {
      pendingDelete.current = null
      setToast(null)
      show(t)
      onCustomChange?.(custom)
    })
    pendingDelete.current = t
    setHidden((s) => new Set([...Array.from(s), t.id]))
    onCustomChange?.(custom.filter((x) => x.id !== t.id))
  }
  const commitRef = useRef(commitDelete)
  commitRef.current = commitDelete
  useEffect(() => {
    const flush = () => commitRef.current()
    window.addEventListener("pagehide", flush)
    return () => { window.removeEventListener("pagehide", flush); flush() }
  }, [])

  const addCustom = async () => {
    if (!form.label.trim()) return
    setSaving(true)
    const ok = await fetch("/api/todos", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ label: form.label.trim(), date: form.date || null, store: form.store || null }),
    }).then((r) => r.ok).catch(() => false)
    if (ok) {
      setForm({ label: "", date: "", store: "" })
      setAdding(false)
      await load()
    } else say(`Not added, try again: ${form.label.trim()}`, undefined, true) // what you typed stays in the field
    setSaving(false)
  }

  const t = today || ""
  const tasks = custom.filter((c) => !hidden.has(c.id))
  const openTasks = [
    ...tasks.filter((c) => !c.done && (!c.date || c.date <= t)),
    ...tasks.filter((c) => !c.done && c.date && c.date > t).sort((a, b) => a.date!.localeCompare(b.date!)),
  ]
  const doneTasks = tasks.filter((c) => c.done)
  const groups = groupMustDos(mustDos)
  const doneCount = groups.filter((g) => g.done).length
  const left = groups.length - doneCount
  const areas = (Object.keys(AREAS) as TodoArea[]).map((a) => ({ a, ...AREAS[a], n: groups.filter((g) => !g.done && g.area === a).length })).filter((x) => x.n)
  const picked = areas.some((x) => x.a === area) ? area : null // its last one done = all of them again
  const shown = picked ? groups.filter((g) => g.area === picked) : groups
  const rows: Record<MustTab, TodoGroup[]> = {
    urgent: shown.filter((g) => !g.done && g.high),
    rest: shown.filter((g) => !g.done && !g.high),
    done: shown.filter((g) => g.done),
  }
  const tab: MustTab = mustTab || (rows.urgent.length || leaving.some((x) => x.tab === "urgent") ? "urgent" : "rest")
  // Rows that were just ticked keep their place until they have folded away
  const withLeaving = <T,>(list: T[], of: string, pick: (x: (typeof leaving)[number]) => T | undefined): { row: T; ghost: boolean }[] => {
    const out = list.map((row) => ({ row, ghost: false }))
    for (const x of leaving) {
      const row = x.tab === of ? pick(x) : undefined
      if (row) out.splice(Math.min(x.at, out.length), 0, { row, ghost: true })
    }
    return out
  }
  const mustRows = withLeaving(rows[tab], tab, (x) => x.group)
  const taskRows = taskTab === "open" ? withLeaving(openTasks, "open", (x) => x.task) : doneTasks.map((row) => ({ row, ghost: false }))
  const firstOpen = tab === "done" ? undefined : mustRows.find((r) => !r.ghost)?.row.id
  const notRead = couldNotCheck(issuesState === "error", [...listMissing, ...(issuesState === "error" ? [] : issuesMissing)])
  const state = savedAt ? `List of ${new Date(savedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}${issuesState === "loading" ? ", updating…" : ""}`
    : issuesState === "loading" ? "Checking the other pages…" : refreshing ? "Updating…" : null

  const mustRow = ({ row: g, ghost }: { row: TodoGroup; ghost: boolean }, at: number) => {
    const many = g.items.length > 1
    // A group of per-product issues opens the page's own issue list, not just the first one
    const href = many ? g.href : todoFixHref(g.first)
    const isOpen = !ghost && (openWhy === undefined ? g.id === firstOpen : openWhy === g.id)
    // Per-product issues have their own why/fix: shown per item behind "Fix →"
    const own = !(many && g.first.group)
    return (
      <div key={`${g.id}${ghost ? ":leaving" : ""}`} className={`todo-row ${ghost ? "todo-leave" : ""}`}>
        <div className="flex items-center gap-3 min-h-[52px] py-2" style={{ paddingInline: "var(--space-card)" }}>
          <CheckCircle done={g.done} onClick={() => { if (!ghost) toggleGroup(g, at, tab) }} label={g.title} />
          <button type="button" className="flex-1 min-w-0 text-left flex items-center gap-3" onClick={() => setOpenWhy(isOpen ? null : g.id)} aria-expanded={isOpen} title={`${AREAS[g.area].label} · click to see why and how to fix`}>
            <span className="hidden sm:inline-flex shrink-0 items-center justify-center w-7 h-7 rounded-[9px]" style={{ background: "rgba(77,163,255,0.12)", color: g.done ? "var(--text-dim)" : "#64b5ff" }}>
              <LineIcon name={AREAS[g.area].icon} size={15} />
            </span>
            <span className="min-w-0 flex flex-col sm:flex-row sm:items-baseline gap-x-2.5">
              <span className="todo-title text-[14px] font-medium tracking-[-0.01em] sm:truncate" data-done={g.done || undefined} style={g.done ? undefined : { color: "var(--text)" }}>{g.title}</span>
              {g.where && <span className="shrink-0 text-[12px]" style={{ color: "var(--text-dim)" }}>{g.where}</span>}
            </span>
          </button>
          {/* A group of Slack questions: each question has its own Open in Slack, so none on the group */}
          {g.first.cancel && !g.done && !ghost ? (
            <Button size="sm" variant={isOpen ? "primary" : "ghost"} disabled={!!sending} onClick={() => sendCancels(g.items, g.id)}>
              {sending === g.id ? "Sending…" : many ? `Send all ${g.items.length} in Slack` : "Send cancel in Slack"}
            </Button>
          ) : href && !g.done && !(many && /^https?:/.test(href)) && (
            <Button size="sm" variant={isOpen ? "primary" : "ghost"} href={href}>{/^https?:/.test(href) ? "Open in Slack ↗" : "Fix →"}</Button>
          )}
        </div>
        <Fold open={isOpen}>
          <div className="text-[13px] leading-relaxed pb-4 space-y-1 max-w-3xl todo-details" style={{ color: "var(--text-muted)" }}>
            {own && g.first.why && <p>{g.first.why}</p>}
            {own && g.first.fix && <p style={{ color: "var(--text)" }}>{g.first.fix}</p>}
            {many && (
              <div className="space-y-1.5 py-1">
                {g.items.map((i) => {
                  const h = todoFixHref(i)
                  return (
                    <div key={i.key} className="flex items-center gap-2.5">
                      <CheckCircle done={i.done} onClick={() => toggleItem(i)} label={i.title} size={16} />
                      <span className="flex-1 truncate" style={{ textDecoration: i.done ? "line-through" : undefined }} title={i.why || undefined}>
                        {itemTitle(i)}
                      </span>
                      {i.cancel ? (!i.done && (
                        <button type="button" disabled={!!sending} onClick={() => sendCancels([i], i.key)} className="text-[12px] font-medium shrink-0 disabled:opacity-50" style={{ color: "#64b5ff" }}>{sending === i.key ? "Sending…" : "Send cancel"}</button>
                      )) : h && !i.done && (/^https?:/.test(h)
                        ? <a href={h} target="_blank" rel="noopener noreferrer" className="text-[12px] font-medium shrink-0" style={{ color: "#64b5ff" }}>Open in Slack ↗</a>
                        : <Link href={h} className="text-[12px] font-medium shrink-0" style={{ color: "#64b5ff" }}>Fix →</Link>)}
                    </div>
                  )
                })}
              </div>
            )}
            <p className="text-[12px]" style={{ color: "var(--text-dim)" }}>Rule: {g.first.source}</p>
          </div>
        </Fold>
      </div>
    )
  }

  const taskRow = ({ row: c, ghost }: { row: CustomTodo; ghost: boolean }, at: number) => {
    const overdue = !c.done && c.date && c.date < t
    const later = !c.done && c.date && c.date > t
    const meta = [c.date && (c.done ? shortDate(c.date) : overdue ? `Overdue · ${shortDate(c.date)}` : later ? `Due ${shortDate(c.date)}` : "Today"), storeLabel(c.store)].filter(Boolean).join(" · ")
    return (
      <div key={`${c.id}${ghost ? ":leaving" : ""}`} className={`todo-row ${ghost ? "todo-leave" : "todo-new"}`}>
        <div className="flex items-center gap-3 min-h-[46px] py-2" style={{ paddingInline: "var(--space-card)" }}>
          <CheckCircle done={c.done} onClick={() => { if (!ghost) toggleCustom(c, at) }} label={c.label} />
          <span className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-baseline gap-x-2.5">
            <span className="todo-title text-[14px] tracking-[-0.01em] sm:truncate" data-done={c.done || undefined} style={c.done ? undefined : { color: "var(--text)" }} title={c.note || undefined}>{c.label}</span>
            {meta && <span className="shrink-0 text-[12px]" style={{ color: overdue ? "var(--red)" : later ? "#64b5ff" : "var(--text-dim)" }}>{meta}</span>}
          </span>
          {!ghost && (
            <button type="button" onClick={() => removeCustom(c)} aria-label={`Delete "${c.label}"`} title="Delete" className="on-hover shrink-0 w-7 h-7 rounded-full flex items-center justify-center hover:bg-white/10" style={{ color: "var(--text-dim)" }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden><path d="M5 5l14 14M19 5L5 19" /></svg>
            </button>
          )}
        </div>
      </div>
    )
  }

  const empty = (text: string) => (
    <div className="flex items-center gap-3 text-[13.5px] py-5" style={{ paddingInline: "var(--space-card)", color: "var(--text-muted)" }}>
      <span className="w-7 h-7 rounded-full flex items-center justify-center shrink-0" style={{ background: "rgba(48,209,88,0.14)", color: "var(--green)" }}><LineIcon name="check" size={15} /></span>
      {text}
    </div>
  )
  const head = "flex flex-wrap items-center justify-between gap-x-4 gap-y-3 pb-3"
  const headStyle = { paddingInline: "var(--space-card)", paddingTop: "calc(var(--space-card) - 4px)" }

  return (
    <div className="mb-4">
      {error && (
        <div className="rounded-xl px-4 py-2.5 mb-4 text-[13px]" style={{ background: "rgba(255,69,58,0.1)", color: "#ff8a80" }}>
          Could not load the to-do list: {error}
        </div>
      )}
      {loading && !error && (
        <div className="grid lg:grid-cols-[1.35fr_1fr] gap-std" aria-label="Loading the to-do list">
          {[6, 5].map((n, i) => (
            <div key={i} className="glass rounded-2xl card-pad space-y-5">
              {Array.from({ length: n }, (_, k) => <div key={k} className="loading-pulse h-4 rounded-full" style={{ background: "rgba(255,255,255,0.07)", width: `${82 - ((k * 13) % 34)}%` }} />)}
            </div>
          ))}
        </div>
      )}

      {!loading && !error && (
        <>
          {progress && (
            <div className="hero-card mb-4">
              <div className="relative z-[1] flex flex-wrap items-center gap-x-6 gap-y-4" style={{ padding: "calc(var(--space-card) - 2px) var(--space-card)" }}>
                <ProgressRing value={groups.length ? doneCount / groups.length : 1} color={left ? "#0a5fd0" : "#138a3a"}>
                  {left ? (
                    <span className="text-[17px] font-semibold tabular-nums tracking-[-0.02em]">{Math.round((doneCount / groups.length) * 100)}%</span>
                  ) : (
                    <svg width="34" height="34" viewBox="0 0 24 24" fill="none" stroke="#138a3a" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5.5 12.5l4.2 4.2 8.8-9.6" /></svg>
                  )}
                </ProgressRing>
                <div>
                  <div className="text-[13.5px]" style={{ opacity: 0.72 }}>Today{today ? ` · ${shortDate(today)}` : ""}</div>
                  <div className="mt-1.5 flex items-baseline gap-2">
                    {left ? (
                      <><span className="num-big text-[clamp(34px,3vw,46px)]">{left}</span><span className="text-[17px] tracking-[-0.01em]">must-{left === 1 ? "do" : "dos"} left</span></>
                    ) : (
                      <span className="text-[24px] font-semibold tracking-[-0.02em]">{halfList ? "Nothing yet" : "All must-dos done"}</span>
                    )}
                  </div>
                </div>
                {areas.length > 0 && (
                  <div className="flex flex-wrap gap-2 lg:ml-auto lg:justify-end" role="group" aria-label="Show one kind of must-do">
                    {areas.map((x) => (
                      <button key={x.a} type="button" className="area-chip" aria-pressed={picked === x.a} title={picked === x.a ? "Show all must-dos" : `Show only ${x.label.toLowerCase()}`}
                        onClick={() => { setArea(picked === x.a ? null : x.a); setMustTab(null); setOpenWhy(undefined) }}>
                        <LineIcon name={x.icon} size={13} />{x.label}<span className="tabular-nums" style={{ opacity: 0.6 }}>{x.n}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="grid lg:grid-cols-[1.35fr_1fr] gap-std items-start">
            <section className="glass rounded-2xl spot" {...spotlight} aria-label="Must do">
              <div className={head} style={headStyle}>
                <h3 className="text-[16px] font-medium tracking-[-0.01em]" style={{ color: "var(--text)" }}>
                  Must do{state && <span className={`ml-2.5 text-[12px] font-normal${issuesState === "error" ? "" : " loading-pulse"}`} style={{ color: "var(--text-dim)" }}>{state}</span>}
                </h3>
                <SlidingTabs<MustTab> label="Must-dos" value={tab} onChange={(v) => { setMustTab(v); setOpenWhy(undefined) }}
                  tabs={[{ value: "urgent", label: "Urgent", count: rows.urgent.length }, { value: "rest", label: "Also today", count: rows.rest.length }, { value: "done", label: "Done", count: rows.done.length }]} />
              </div>
              {notRead && (
                <div className="text-[12px] pb-2" style={{ paddingInline: "var(--space-card)", color: "var(--orange)" }}>
                  {notRead}
                </div>
              )}
              <div className="pb-2">
                {mustRows.map(mustRow)}
                {mustRows.length === 0 && empty(tab === "done" ? "Nothing ticked yet today." : tab === "urgent" ? "Nothing urgent left." : issuesState === "loading" ? "Nothing yet." : "Nothing left here.")}
              </div>
            </section>

            <section className="glass rounded-2xl spot" {...spotlight} aria-label="My tasks">
              <div className={head} style={headStyle}>
                <h3 className="text-[16px] font-medium tracking-[-0.01em]" style={{ color: "var(--text)" }}>My tasks</h3>
                <SlidingTabs label="My tasks" value={taskTab} onChange={setTaskTab} tabs={[{ value: "open", label: "Open", count: openTasks.length }, { value: "done", label: "Done", count: doneTasks.length }]} />
              </div>
              {taskTab === "open" && (
                <div className="pb-2" style={{ paddingInline: "var(--space-card)" }}>
                  <div className="task-add">
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden><path d="M12 5v14M5 12h14" /></svg>
                    <input
                      type="text"
                      placeholder="Add a task…"
                      aria-label="Add a task"
                      value={form.label}
                      onFocus={() => setAdding(true)}
                      onChange={(e) => { setAdding(true); setForm({ ...form, label: e.target.value }) }}
                      onKeyDown={(e) => { if (e.key === "Enter") addCustom() }}
                    />
                  </div>
                  <Fold open={adding}>
                    <div className="flex flex-wrap items-center gap-2 pt-2.5 pb-1">
                      <SingleDatePicker value={form.date} onChange={(date) => setForm({ ...form, date })} align="left" />
                      <PillSelect label="Store" value={form.store} onChange={(v) => setForm({ ...form, store: v })} options={[{ value: "", label: "any" }, ...STORES]} />
                      <span className="ml-auto"><Button size="sm" variant="primary" onClick={addCustom} disabled={saving || !form.label.trim()}>{saving ? "Adding…" : "Add"}</Button></span>
                    </div>
                  </Fold>
                </div>
              )}
              <div className="pb-2">
                {taskRows.map(taskRow)}
                {taskRows.length === 0 && empty(taskTab === "open" ? "No open tasks. Give a task a date to show it on the calendar." : "Nothing done yet.")}
              </div>
            </section>
          </div>
        </>
      )}
      <UndoToast toast={toast} onEnd={() => { setToast(null); commitDelete() }} />
    </div>
  )
}
