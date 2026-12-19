"use client"
import { storeLabel } from "@/lib/constants"
import { useCallback, useEffect, useRef, useState } from "react"
import Link from "next/link"
import { useLiveReload } from "@/lib/live"
import type { AutoTodo } from "@/lib/todo-rules"
import { todoFixHref, todoPageCounts, TODO_PAGES_CACHE, TODO_PAGES_EVENT, type TodoPages } from "@/lib/todo-pages"
import { calendarAction } from "@/lib/todo-actions"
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
}

type MustDo = AutoTodo & { done: boolean; due?: string }

const STORES = ["LUMEGLASSES", "Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
const inputStyle = { background: "rgba(255,255,255,0.05)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }

const addDays = (d: string, n: number) => {
  const x = new Date(d + "T00:00:00Z")
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}
const shortDate = (d: string) => new Date(d + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" })

// Same issue in several stores (e.g. "4 products with COGS above 32%" per store) = one row.
const STORE_SHORT: Record<string, string> = {
  LUMEGLASSES: "Lumé",
  Blinky: "Blinky",
  "Walsh & Farley": "W&F",
  "Carter & Collins": "C&C",
  "Susan & Allen": "S&A",
  "Helen Downey": "HD",
}
// Each store once ("W&F · C&C · S&A"), not once per item
const storesOf = (items: MustDo[]) => Array.from(new Set(items.map((i) => (i.store ? STORE_SHORT[i.store] || i.store : null)).filter(Boolean))).join(" · ")
type Group = { id: string; title: string; items: MustDo[]; done: boolean; high: boolean; first: MustDo }
// The first number in a title, and the title with that number taken out ("Fix the address on # orders")
const numIn = (t: string) => {
  const m = t.match(/\d+/)
  return m ? { n: Number(m[0]), tpl: t.replace(/\d+/, "#").replace(/\b(order|invoice|product|customer|refund|dispute|ticket)s?\b/, "$1s") } : null
}
const PLURAL_FIX = (t: string, n: number) => (n === 1 ? t.replace(/\b(order|invoice|product|customer|refund|dispute|ticket)s\b/, "$1") : t)
function groupMustDos(list: MustDo[]): Group[] {
  const map = new Map<string, MustDo[]>()
  for (const m of list) {
    const type = m.key.startsWith("issue:") ? m.key.split(":")[1] : null
    const id = type ? `issue:${type}:${m.done ? "done" : "open"}` : m.key
    map.set(id, [...(map.get(id) || []), m])
  }
  return Array.from(map.entries()).map(([id, items]) => {
    const first = items[0]
    let title = first.title
    if (items.length > 1 && first.group && items.every((i) => i.group === first.group)) {
      title = PLURAL_FIX(first.group.replace("#", String(items.length)), items.length)
    } else if (items.length > 1) {
      const parts = items.map((i) => numIn(i.title))
      if (parts.every((x) => x && x.tpl === parts[0]!.tpl)) {
        const n = parts.reduce((a, x) => a + x!.n, 0)
        title = PLURAL_FIX(parts[0]!.tpl.replace("#", String(n)), n)
      } else title = `${first.title} (+${items.length - 1} more)`
    }
    return { id, title, items, done: items.every((i) => i.done), high: items.some((i) => i.priority === "high"), first }
  })
}
const fixHref = (m: MustDo) => todoFixHref(m)
const SHOW = 8

// Last full list, so the panel shows everything at once and then refreshes quietly
const CACHE_KEY = "cache:todos:v1"
type Snapshot = { today: string; auto: MustDo[]; custom: CustomTodo[]; doneKeys: string[]; issues: MustDo[]; issuesMissing: string[] }
const amsterdamDay = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())

export function TodoPanel({ events: eventsProp, onCustomChange }: Props) {
  const ownEvents = useCalendarEvents()
  const events = eventsProp ?? ownEvents
  const [today, setToday] = useState<string | null>(null)
  const [auto, setAuto] = useState<MustDo[]>([])
  const [custom, setCustom] = useState<CustomTodo[]>([])
  const [doneKeys, setDoneKeys] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [openWhy, setOpenWhy] = useState<string | null>(null)
  const [form, setForm] = useState({ label: "", date: "", store: "" })
  const [saving, setSaving] = useState(false)
  const [showDone, setShowDone] = useState(false)
  const [showAllMust, setShowAllMust] = useState(false)
  const [showMustDone, setShowMustDone] = useState(false)
  // Issues flagged on the other pages (refunds, disputes, supplier, orders, stock, inbox) — loaded separately (slower)
  const [issues, setIssues] = useState<MustDo[]>([])
  const [issuesState, setIssuesState] = useState<"loading" | "done" | "error">("loading")
  const [issuesMissing, setIssuesMissing] = useState<string[]>([])

  // Show the last known list straight away; the fresh one replaces it when it arrives
  const [refreshing, setRefreshing] = useState(true)
  useEffect(() => {
    const c = readCache<Snapshot>(CACHE_KEY)
    // A list from an earlier day has yesterday's must-dos and ticks: wait for today's list instead
    if (!c || c.today !== amsterdamDay()) return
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
      setError(null)
      onCustomChange?.(data.custom)
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    }
    if (!silent) setLoading(false)
  }, [onCustomChange])

  // First load: both requests together, then one update of the screen

  const loadIssues = useCallback(
    (silent = false) => {
      const started = Date.now()
      return fetch("/api/todos/issues", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
        .then((d) => {
          if (silent && writing.current > 0) return
          setIssues(keepTicks((d.auto || []) as MustDo[], started))
          setIssuesMissing(d.missing || [])
          setIssuesState("done")
        })
        .catch(() => { if (!silent) setIssuesState("error") })
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  )
  useEffect(() => {
    Promise.allSettled([load(), loadIssues()]).finally(() => setRefreshing(false))
  }, [load, loadIssues])
  // Save the latest full list for next time
  useEffect(() => {
    if (!today || refreshing) return
    writeCache(CACHE_KEY, { today, auto, custom, doneKeys: Array.from(doneKeys), issues, issuesMissing } satisfies Snapshot)
  }, [today, auto, custom, doneKeys, issues, issuesMissing, refreshing])
  useLiveReload(() => Promise.all([load(true), loadIssues(true)]))
  const trackWrite = async <T,>(p: Promise<T>): Promise<T> => {
    writing.current++
    lastWrite.current = Date.now()
    try { return await p } finally { writing.current-- }
  }

  // Calendar must-dos: today's events (not plain season markers) + must-do deadlines in the next 2 days
  const calendarTodos: MustDo[] = today
    ? events
        .filter((e) =>
          (e.date === today && e.type !== "season") ||
          (e.type === "deadline" && e.date > today && e.date <= addDays(today, 2)) ||
          // Season Board keyword tasks stay open for their whole month
          (/season keywords/i.test(e.label) && e.date < today && e.date.slice(0, 7) === today.slice(0, 7)))
        .map((e) => {
          const key = `cal:${e.date}:${e.label}`
          return {
            key,
            title: e.date === today ? e.label : `${e.label} (in ${Math.round((Date.parse(e.date) - Date.parse(today)) / 86400000)} days)`,
            why: e.note || "",
            source: "Calendar",
            ...calendarAction(e),
            priority: e.type === "deadline" || e.type === "shipping" ? "high" : "normal",
            store: e.store,
            done: doneKeys.has(key),
            due: e.date,
          } as MustDo
        })
    : []

  const mustDos = [...auto, ...issues.map((t) => ({ ...t, done: t.done || doneKeys.has(t.key) })), ...calendarTodos].sort(
    (a, b) => Number(a.done) - Number(b.done) || (a.priority === "high" ? 0 : 1) - (b.priority === "high" ? 0 : 1),
  )

  // Tell the menu which pages still have open to-dos (grey dots)
  const pageCounts = JSON.stringify(todoPageCounts(mustDos))
  useEffect(() => {
    if (!today || refreshing) return
    const v: TodoPages = { today, counts: JSON.parse(pageCounts) }
    writeCache(TODO_PAGES_CACHE, v)
    window.dispatchEvent(new CustomEvent(TODO_PAGES_EVENT, { detail: v }))
  }, [today, refreshing, pageCounts])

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
  const toggleAuto = async (t: MustDo) => {
    const next = !t.done
    setTick(t.key, next)
    // Not saved (e.g. the coach login can only view, or the database failed): show the real state again
    const ok = await trackWrite(fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_key: t.key, label: t.title, done: next }),
    }).then((r) => r.ok).catch(() => false))
    if (!ok) setTick(t.key, !next)
  }

  const toggleCustom = async (t: CustomTodo) => {
    const next = !t.done
    const updated = custom.map((x) => (x.id === t.id ? { ...x, done: next, done_at: next ? new Date().toISOString() : null } : x))
    setCustom(updated)
    onCustomChange?.(updated)
    await trackWrite(fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: t.id, done: next }),
    }))
  }

  const removeCustom = async (t: CustomTodo) => {
    const updated = custom.filter((x) => x.id !== t.id)
    setCustom(updated)
    onCustomChange?.(updated)
    await trackWrite(fetch(`/api/todos?id=${t.id}`, { method: "DELETE" }))
  }

  const addCustom = async () => {
    if (!form.label.trim()) return
    setSaving(true)
    try {
      const res = await fetch("/api/todos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ label: form.label.trim(), date: form.date || null, store: form.store || null }),
      })
      if (res.ok) {
        setForm({ label: "", date: "", store: "" })
        await load()
      } else {
        const d = await res.json().catch(() => ({}))
        setError(d.error || `HTTP ${res.status}`)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    }
    setSaving(false)
  }

  const t = today || ""
  const openCustom = custom.filter((c) => !c.done && (!c.date || c.date <= t))
  const laterCustom = custom.filter((c) => !c.done && c.date && c.date > t).sort((a, b) => a.date!.localeCompare(b.date!))
  const doneCustom = custom.filter((c) => c.done)
  const openMust = groupMustDos(mustDos).filter((g) => !g.done).length

  const Check = ({ done, onClick, label }: { done: boolean; onClick: () => void; label: string }) => (
    <button
      onClick={onClick}
      aria-label={done ? `Mark "${label}" as not done` : `Mark "${label}" as done`}
      className="shrink-0 w-4 h-4 mt-[1px] rounded flex items-center justify-center transition-all"
      style={{
        border: `1.5px solid ${done ? "var(--green)" : "rgba(255,255,255,0.25)"}`,
        background: done ? "rgba(48,209,88,0.2)" : "transparent",
      }}
    >
      {done && (
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
          <polyline points="20 6 9 17 4 12" />
        </svg>
      )}
    </button>
  )

  return (
    <div className="glass rounded-2xl p-4 mb-4">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-[14.5px] font-bold" style={{ color: "var(--text)" }}>
          To-do {today && <span className="font-normal text-[12.5px]" style={{ color: "var(--text-dim)" }}>· {shortDate(today)}</span>}
        </h3>
        {!loading && !error && (
          <span className="text-[11.5px]" style={{ color: openMust ? "#ff453a" : "var(--green)" }}>
            {openMust ? `Must-dos left: ${openMust}` : "All must-dos done"}
          </span>
        )}
      </div>

      {error && (
        <div className="rounded-lg px-3 py-2 mb-3 text-[12.5px]" style={{ background: "rgba(255,69,58,0.1)", color: "#ff453a" }}>
          Could not load the to-do list: {error}
        </div>
      )}
      {loading && <div className="text-[12.5px]" style={{ color: "var(--text-dim)" }}>Loading…</div>}

      {!loading && !error && (
        <div className="grid lg:grid-cols-2 gap-std">
          {/* Must do */}
          <div>
            <div className="text-[10.5px] font-semibold uppercase tracking-wider mb-2" style={{ color: "#ff453a" }}>
              Must do · from your data, SOPs and other pages
            </div>
            {issuesState === "loading" && (
              <div className="text-[11.5px] mb-1.5" style={{ color: "var(--text-dim)" }}>Checking refunds, disputes, supplier costs, orders, stock and inbox…</div>
            )}
            {issuesState === "done" && refreshing && (
              <div className="text-[11.5px] mb-1.5" style={{ color: "var(--text-dim)" }}>Updating…</div>
            )}
            {issuesState === "error" && (
              <div className="text-[11.5px] mb-1.5" style={{ color: "var(--amber)" }}>Could not check the other pages right now. Try again later.</div>
            )}
            {issuesState === "done" && issuesMissing.length > 0 && (
              <div className="text-[11.5px] mb-1.5" style={{ color: "var(--text-dim)" }}>Could not check (did not load): {issuesMissing.join(", ")}.</div>
            )}
            <div className="space-y-1">
              {mustDos.length === 0 && (
                <div className="text-[12.5px]" style={{ color: "var(--text-dim)" }}>{issuesState === "loading" ? "Nothing yet…" : "Nothing to do today."}</div>
              )}
              {(() => {
                const groups = groupMustDos(mustDos)
                const open = groups.filter((g) => !g.done)
                const done = groups.filter((g) => g.done)
                const shown = showAllMust ? open : open.slice(0, SHOW)
                const row = (g: Group) => {
                  // A group of per-product issues opens the page's own issue list, not just the first one
                  const href = g.items.length > 1 && g.first.group ? g.first.href : fixHref(g.first)
                  const isOpen = openWhy === g.id
                  return (
                    <div
                      key={g.id}
                      className="rounded-lg px-2.5 py-1.5"
                      style={{
                        background: g.high && !g.done ? "rgba(255,69,58,0.06)" : "rgba(255,255,255,0.02)",
                        borderLeft: `2px solid ${g.high && !g.done ? "#ff453a" : "rgba(255,255,255,0.08)"}`,
                        opacity: g.done ? 0.5 : 1,
                      }}
                    >
                      <div className="flex items-center gap-2">
                        <Check done={g.done} onClick={() => g.items.filter((i) => i.done === g.done).forEach((i) => toggleAuto(i))} label={g.title} />
                        <button className="flex-1 min-w-0 text-left flex items-center gap-2" onClick={() => setOpenWhy(isOpen ? null : g.id)} aria-expanded={isOpen} title="Click to see why and how to fix">
                          <span className="truncate min-w-[40%] text-[12.5px] font-medium" style={{ color: "var(--text)", textDecoration: g.done ? "line-through" : undefined }}>{g.title}</span>
                          <span className="shrink-0 max-w-[40%] truncate text-[10.5px]" style={{ color: "var(--text-dim)" }}>
                            {g.items.length > 1 ? storesOf(g.items) : g.first.store ? STORE_SHORT[g.first.store] || g.first.store : g.first.source.split(":")[0]}
                          </span>
                        </button>
                        {href && !g.done && (
                          <Link href={href} className="shrink-0 text-[11.5px] font-semibold whitespace-nowrap px-2 py-0.5 rounded-md" style={{ background: "rgba(10,132,255,0.15)", color: "#64b5ff" }} title={g.first.hrefLabel ? `Open ${g.first.hrefLabel}` : "Open"}>
                            Fix →
                          </Link>
                        )}
                      </div>
                      {isOpen && (
                        <div className="mt-1.5 pl-6 text-[11.5px] leading-relaxed space-y-0.5">
                          {/* Per-product issues have their own why/fix: shown per item behind "Fix →" */}
                          {g.first.why && !(g.items.length > 1 && g.first.group) && <div style={{ color: "var(--text-muted)" }}><b>Why:</b> {g.first.why}</div>}
                          {g.first.fix && !(g.items.length > 1 && g.first.group) && <div style={{ color: "var(--text)" }}><b>Fix:</b> {g.first.fix}</div>}
                          <div style={{ color: "var(--text-dim)" }}><b>Rule:</b> {g.first.source}</div>
                          {g.items.length > 1 && (
                            <div className="pt-1 space-y-1">
                              {g.items.map((i) => {
                                const h = fixHref(i)
                                return (
                                  <div key={i.key} className="flex items-center gap-2">
                                    <Check done={i.done} onClick={() => toggleAuto(i)} label={i.title} />
                                    <span className="flex-1 truncate" style={{ color: "var(--text-muted)", textDecoration: i.done ? "line-through" : undefined }}>
                                      {i.store ? `${i.store}: ` : ""}{i.title}
                                    </span>
                                    {h && !i.done && <Link href={h} className="text-[11.5px] font-semibold" style={{ color: "#64b5ff" }}>Fix →</Link>}
                                  </div>
                                )
                              })}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )
                }
                return (
                  <>
                    {shown.map(row)}
                    {open.length > SHOW && (
                      <button className="text-[11.5px] font-medium px-1" style={{ color: "#64b5ff" }} onClick={() => setShowAllMust(!showAllMust)}>
                        {showAllMust ? "Show fewer" : `Show ${open.length - SHOW} more`}
                      </button>
                    )}
                    {done.length > 0 && (
                      <button className="block text-[11.5px] px-1" style={{ color: "var(--text-dim)" }} onClick={() => setShowMustDone(!showMustDone)}>
                        {showMustDone ? "Hide done" : `${done.length} done`}
                      </button>
                    )}
                    {showMustDone && done.map(row)}
                  </>
                )
              })()}
            </div>
          </div>

          {/* My tasks */}
          <div>
            <div className="text-[10.5px] font-semibold uppercase tracking-wider mb-2" style={{ color: "#409cff" }}>My tasks</div>
            <div className="flex flex-wrap gap-2 mb-2">
              <input
                type="text"
                placeholder="Add a task…"
                value={form.label}
                onChange={(e) => setForm({ ...form, label: e.target.value })}
                onKeyDown={(e) => { if (e.key === "Enter") addCustom() }}
                className="flex-1 min-w-[160px] px-3 py-1.5 rounded-lg text-[12.5px]"
                style={inputStyle}
              />
              <SingleDatePicker value={form.date} onChange={(date) => setForm({ ...form, date })} />
              <PillSelect
                label="Store"
                value={form.store}
                onChange={(v) => setForm({ ...form, store: v })}
                options={[{ value: "", label: "any" }, ...STORES]}
              />
              <button
                onClick={addCustom}
                disabled={saving || !form.label.trim()}
                className="px-3 py-1.5 rounded-lg text-[12.5px] font-medium"
                style={{
                  background: form.label.trim() ? "var(--accent)" : "rgba(255,255,255,0.05)",
                  color: form.label.trim() ? "#fff" : "var(--text-dim)",
                  opacity: saving ? 0.5 : 1,
                }}
              >
                {saving ? "Adding…" : "Add"}
              </button>
            </div>

            <div className="space-y-1.5">
              {openCustom.length === 0 && laterCustom.length === 0 && (
                <div className="text-[12.5px]" style={{ color: "var(--text-dim)" }}>No open tasks. Add one above. Give it a date to show it on the calendar.</div>
              )}
              {[...openCustom, ...laterCustom].map((c) => {
                const overdue = c.date && c.date < t
                const later = c.date && c.date > t
                return (
                  <div key={c.id} className="group rounded-lg px-3 py-2 flex items-start gap-2" style={{ background: "rgba(255,255,255,0.02)", border: "1px solid rgba(255,255,255,0.05)" }}>
                    <Check done={c.done} onClick={() => toggleCustom(c)} label={c.label} />
                    <div className="flex-1 min-w-0">
                      <div className="text-[12.5px]" style={{ color: "var(--text)" }}>{c.label}</div>
                      {(c.date || c.store) && (
                        <div className="text-[10.5px] mt-0.5" style={{ color: overdue ? "#ff453a" : later ? "#409cff" : "var(--text-dim)" }}>
                          {c.date && (overdue ? `Overdue · ${shortDate(c.date)}` : later ? `Due ${shortDate(c.date)}` : "Today")}
                          {c.date && c.store ? " · " : ""}
                          {storeLabel(c.store)}
                        </div>
                      )}
                    </div>
                    <button
                      onClick={() => removeCustom(c)}
                      aria-label={`Delete "${c.label}"`}
                      className="shrink-0 text-[11.5px] px-1.5 rounded opacity-50 hover:opacity-100"
                      style={{ color: "#ff453a" }}
                    >
                      ✕
                    </button>
                  </div>
                )
              })}
            </div>

            {doneCustom.length > 0 && (
              <div className="mt-2">
                <button onClick={() => setShowDone(!showDone)} className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
                  {showDone ? "Hide" : "Show"} done ({doneCustom.length})
                </button>
                {showDone && (
                  <div className="space-y-1.5 mt-1.5">
                    {doneCustom.map((c) => (
                      <div key={c.id} className="rounded-lg px-3 py-1.5 flex items-start gap-2" style={{ opacity: 0.5 }}>
                        <Check done onClick={() => toggleCustom(c)} label={c.label} />
                        <div className="flex-1 text-[12.5px] line-through" style={{ color: "var(--text)" }}>{c.label}</div>
                        <button onClick={() => removeCustom(c)} aria-label={`Delete "${c.label}"`} className="text-[11.5px] px-1.5" style={{ color: "#ff453a" }}>✕</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
