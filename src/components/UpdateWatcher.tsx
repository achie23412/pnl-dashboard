"use client"
// Reloads the page when a new version of the dashboard is live (after a push), so an open tab never
// keeps showing an old page. Checks every 2 minutes and when you come back to the tab. While you're
// typing in a field, or while a batch is being applied, it waits and shows a small "New version" button instead.
import { useEffect, useState } from "react"

const BUILT = process.env.NEXT_PUBLIC_BUILD_SHA || "dev"

export function UpdateWatcher() {
  const [stale, setStale] = useState(false)
  useEffect(() => {
    if (BUILT === "dev") return
    let done = false
    const typing = () => {
      const el = document.activeElement as HTMLElement | null
      return !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable)
    }
    const check = async () => {
      if (done) return
      const j = await fetch("/api/version", { cache: "no-store" }).then((r) => r.json()).catch(() => null)
      if (!j?.sha || j.sha === "dev" || j.sha === BUILT) return
      // Never while Approve and apply is changing Shopify: a reload stops the run halfway (owner, 11 Dec 2026)
      const applying = !!(window as unknown as { __applyRunning?: boolean }).__applyRunning
      if (!document.hidden && !typing() && !applying) { done = true; window.location.reload(); return }
      setStale(true)
    }
    const onVisible = () => { if (!document.hidden) check() }
    const t = setInterval(check, 120_000)
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("focus", onVisible)
    check()
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("focus", onVisible) }
  }, [])
  if (!stale) return null
  return (
    <button
      onClick={() => window.location.reload()}
      className="fixed bottom-4 right-4 z-[100] rounded-lg px-3 py-2 text-[12px] font-semibold"
      style={{ background: "#2563eb", color: "#fff", boxShadow: "0 4px 16px rgba(0,0,0,0.4)" }}
    >
      New version of the dashboard · Reload
    </button>
  )
}
