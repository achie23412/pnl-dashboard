"use client"
// Calendar events for the to-do list when it isn't on the Calendar page: fixed dates, Season Board
// keyword tasks and events we added. Shows the last known list at once, then refreshes.
import { useCallback, useEffect, useState } from "react"
import { HARDCODED_EVENTS } from "@/lib/calendar-hardcoded"
import { useLiveReload } from "@/lib/live"
import { readCache, writeCache } from "@/lib/cached-state"

export type TodoCalEvent = { date: string; label: string; type: string; note?: string; store?: string }
const KEY = "cache:calendar-events:v1"
const DAY_KEY = "cache:calendar-events:day" // the day the list above was last read

// The fixed dates plus the last events this browser read: no request, for Home and the menu count
export const savedCalendarEvents = (): TodoCalEvent[] => [...(HARDCODED_EVENTS as TodoCalEvent[]), ...(readCache<TodoCalEvent[]>(KEY) || [])]

// Season Board keyword tasks + events we added; null when neither answered
async function fetchCalendarEvents(): Promise<TodoCalEvent[] | null> {
  const [season, dynamic] = await Promise.all([
    fetch("/api/season?view=calendar").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    fetch("/api/calendar-events").then((r) => (r.ok ? r.json() : null)).catch(() => null),
  ])
  if (!season && !dynamic) return null
  return [...((season?.events as TodoCalEvent[]) || []), ...((Array.isArray(dynamic) ? dynamic : []) as TodoCalEvent[])]
}

// Home and the menu count the calendar's must-dos from the saved list, which only the To-do and Calendar pages
// refreshed: a device that hadn't opened them missed items the To-do page counts. They read it once a day themselves
// (audit, 20 Dec 2026). day = today's Amsterdam day.
export async function refreshCalendarDaily(day: string): Promise<void> {
  if (readCache<string>(DAY_KEY) === day) return
  const next = await fetchCalendarEvents()
  if (!next) return
  writeCache(KEY, next)
  writeCache(DAY_KEY, day)
}

export function useCalendarEvents(): TodoCalEvent[] {
  const [extra, setExtra] = useState<TodoCalEvent[]>([])
  useEffect(() => { const c = readCache<TodoCalEvent[]>(KEY); if (c) setExtra(c) }, [])
  const load = useCallback(async () => {
    const next = await fetchCalendarEvents()
    if (!next) return
    setExtra(next)
    writeCache(KEY, next)
  }, [])
  useEffect(() => { load() }, [load])
  useLiveReload(load)
  return [...(HARDCODED_EVENTS as TodoCalEvent[]), ...extra]
}
