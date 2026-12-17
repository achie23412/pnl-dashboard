"use client"
// Near-live dashboard. The sidebar (LiveSync in NavBar) fires LIVE_EVENT:
//   - every 3 minutes while the tab is visible and nobody is typing (pages re-read their saved data),
//   - when you come back to the tab after a minute or more,
//   - right after a data sync (every 10 minutes while the dashboard is open, or "Refresh all data now").
// Pages subscribe with useLiveReload(reload). The reload must be SILENT: no loading spinner, no reset of
// filters, selections, open rows or form input; just swap in the new data when it arrives.
import { useEffect, useRef } from "react"

export const LIVE_EVENT = "pnl-live"
// change = something was just saved in the dashboard (this tab or another open tab)
// fresh = the page opened with its last answers (fetch-cache.ts) and newer ones just came in
export type LiveReason = "tick" | "focus" | "sync" | "change" | "fresh"

// How many mounted components listen, so "Refresh all data now" only does a full page reload
// on pages that can't reload themselves.
let listeners = 0
export const liveListenerCount = () => listeners

export function fireLive(reason: LiveReason) {
  window.dispatchEvent(new CustomEvent(LIVE_EVENT, { detail: { reason } }))
}

// Is this request a change (a save, tick, delete, draft…)? Reads that are sent as POST don't count,
// otherwise a page's own reload could trigger another reload.
const READ_POSTS = ["/api/inbox", "/api/live-sync", "/api/refresh-now", "/api/competitor-finder", "/api/auth/"]
export function isChangeRequest(url: string, method: string, body: unknown): boolean {
  if (method === "GET" || method === "HEAD") return false
  let path: string
  try {
    const u = new URL(url, window.location.origin)
    if (u.origin !== window.location.origin) return false
    path = u.pathname
  } catch {
    return false
  }
  if (!path.startsWith("/api/")) return false
  if (READ_POSTS.some((p) => path === p || (p.endsWith("/") && path.startsWith(p)))) return false
  if (path === "/api/db") {
    // The browser database client sends reads as POST { op: "select" }
    try {
      return typeof body === "string" && JSON.parse(body).op !== "select"
    } catch {
      return false
    }
  }
  return true
}

// True while the user is typing in a field: a reload then could overwrite what they're typing.
export function isUserEditing(): boolean {
  const el = document.activeElement as HTMLElement | null
  if (!el) return false
  return el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable
}

export function useLiveReload(reload: (reason: LiveReason) => unknown, enabled = true) {
  const ref = useRef(reload)
  ref.current = reload
  useEffect(() => {
    if (!enabled) return
    let running = false
    const on = (e: Event) => {
      if (running) return // the previous reload is still busy: skip this one
      running = true
      const reason = ((e as CustomEvent).detail?.reason || "tick") as LiveReason
      Promise.resolve()
        .then(() => ref.current(reason))
        .catch(() => {})
        .finally(() => {
          running = false
        })
    }
    listeners++
    window.addEventListener(LIVE_EVENT, on)
    return () => {
      listeners--
      window.removeEventListener(LIVE_EVENT, on)
    }
  }, [enabled])
}
