"use client"
// A new version of the dashboard (after a push) is picked up on your NEXT page click: that click opens the page fresh
// with the new version. It no longer reloads the page you are looking at by itself (owner, 17 Dec 2026: "make all
// pages less buggy ... more smooth": every deploy used to reload each open tab, losing scroll, open rows and filters).
// Checks every 2 minutes and when you come back to the tab; a small "Update" button also does it at once.
import { useEffect, useState } from "react"
import { pageLinkTarget } from "@/components/SmoothNav"

const BUILT = process.env.NEXT_PUBLIC_BUILD_SHA || "dev"

export function UpdateWatcher() {
  const [stale, setStale] = useState(false)
  useEffect(() => {
    if (BUILT === "dev") return
    let found = false
    const check = async () => {
      if (found) return
      const j = await fetch("/api/version", { cache: "no-store" }).then((r) => r.json()).catch(() => null)
      if (!j?.sha || j.sha === "dev" || j.sha === BUILT) return
      found = true
      setStale(true)
    }
    const onVisible = () => { if (!document.hidden) check() }
    const t = setInterval(check, 120_000)
    document.addEventListener("visibilitychange", onVisible)
    window.addEventListener("focus", onVisible)
    check()
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", onVisible); window.removeEventListener("focus", onVisible) }
  }, [])

  // New version known: the next page link opens as a normal (full) page load, so it comes up in the new version.
  // Never while Approve and apply is changing Shopify (owner, 11 Dec 2026): then the link works as usual.
  useEffect(() => {
    if (!stale) return
    const onClick = (e: MouseEvent) => {
      if ((window as unknown as { __applyRunning?: boolean }).__applyRunning) return
      const url = pageLinkTarget(e)
      if (!url) return
      e.preventDefault()
      e.stopPropagation()
      window.location.assign(url.href)
    }
    document.addEventListener("click", onClick, true)
    return () => document.removeEventListener("click", onClick, true)
  }, [stale])

  if (!stale) return null
  return (
    <button
      onClick={() => window.location.reload()}
      title="A newer version of the dashboard is live. Your next page click opens it; this button updates this page now."
      className="fixed bottom-4 right-4 z-[100] rounded-full px-3 py-1.5 text-[11.5px] font-medium transition-colors"
      style={{ background: "rgba(10,132,255,0.16)", color: "#64b5ff", border: "1px solid rgba(10,132,255,0.35)", backdropFilter: "blur(8px)" }}
    >
      Update ready · refresh
    </button>
  )
}
