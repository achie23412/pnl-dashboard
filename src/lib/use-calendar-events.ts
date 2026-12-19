"use client"
// Calendar events for the to-do list when it isn't on the Calendar page: fixed dates, Season Board
// keyword tasks and events we added. Shows the last known list at once, then refreshes.
import { useCallback, useEffect, useState } from "react"
import { HARDCODED_EVENTS } from "@/lib/calendar-hardcoded"
import { useLiveReload } from "@/lib/live"
import { readCache, writeCache } from "@/lib/cached-state"

export type TodoCalEvent = { date: string; label: string; type: string; note?: string; store?: string }
const KEY = "cache:calendar-events:v1"

// The fixed dates plus the last events this browser read: no request, for Home and the menu count
export const savedCalendarEvents = (): TodoCalEvent[] => [...(HARDCODED_EVENTS as TodoCalEvent[]), ...(readCache<TodoCalEvent[]>(KEY) || [])]

export function useCalendarEvents(): TodoCalEvent[] {
  const [extra, setExtra] = useState<TodoCalEvent[]>([])
  useEffect(() => { const c = readCache<TodoCalEvent[]>(KEY); if (c) setExtra(c) }, [])
  const load = useCallback(async () => {
    const [season, dynamic] = await Promise.all([
      fetch("/api/season?view=calendar").then((r) => (r.ok ? r.json() : null)).catch(() => null),
      fetch("/api/calendar-events").then((r) => (r.ok ? r.json() : null)).catch(() => null),
    ])
    if (!season && !dynamic) return
    const next = [...((season?.events as TodoCalEvent[]) || []), ...((Array.isArray(dynamic) ? dynamic : []) as TodoCalEvent[])]
    setExtra(next)
    writeCache(KEY, next)
  }, [])
  useEffect(() => { load() }, [load])
  useLiveReload(load)
  return [...(HARDCODED_EVENTS as TodoCalEvent[]), ...extra]
}
