"use client"
// Smooth page switches (owner, 17 Dec 2026: "make it more smooth"):
//   - the page-data cache (fetch-cache.ts) is switched on before any page loads,
//   - a thin bar at the top of the screen shows at once when a page link is clicked and runs until the new page has
//     its data, so a click always gives feedback, even when a page takes a while.
import { usePathname } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { installFetchCache, NET_EVENT } from "@/lib/fetch-cache"

if (typeof window !== "undefined") installFetchCache()

// A plain left click on a link to another page of the dashboard (not a new tab, download or the same page)
export function pageLinkTarget(e: MouseEvent): URL | null {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return null
  const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null
  if (!a || (a.target && a.target !== "_self") || a.hasAttribute("download")) return null
  let url: URL
  try {
    url = new URL(a.href, window.location.href)
  } catch {
    return null
  }
  if (url.origin !== window.location.origin || url.pathname.startsWith("/api/") || /\.[a-z0-9]{2,5}$/i.test(url.pathname)) return null
  if (url.pathname === window.location.pathname) return null // same page (a tab or a filter): already instant
  return url
}

export function SmoothNav() {
  const pathname = usePathname()
  const [width, setWidth] = useState(0)
  const [show, setShow] = useState(false)
  const s = useRef({ active: false, arrived: false, pending: 0, path: "" })
  const trickle = useRef<ReturnType<typeof setInterval> | null>(null)
  const done = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cap = useRef<ReturnType<typeof setTimeout> | null>(null)

  const finish = () => {
    if (!s.current.active) return
    s.current.active = false
    if (trickle.current) clearInterval(trickle.current)
    if (cap.current) clearTimeout(cap.current)
    trickle.current = null
    setWidth(1)
    setTimeout(() => setShow(false), 220)
    setTimeout(() => { if (!s.current.active) setWidth(0) }, 600)
  }
  const maybeFinish = () => {
    if (done.current) clearTimeout(done.current)
    if (!s.current.active || !s.current.arrived || s.current.pending > 0) return
    done.current = setTimeout(finish, 140)
  }
  const start = (arrived = false) => {
    if (s.current.active) return
    s.current.active = true
    s.current.arrived = arrived
    setShow(true)
    setWidth(0.14)
    trickle.current = setInterval(() => setWidth((w) => w + (0.88 - w) * 0.07), 180)
    if (cap.current) clearTimeout(cap.current)
    cap.current = setTimeout(finish, 5_000) // never a bar that keeps running (a slow background check doesn't hold it)
  }

  useEffect(() => {
    const onClick = (e: MouseEvent) => { if (pageLinkTarget(e)) start() }
    const onNet = (e: Event) => {
      s.current.pending = Number((e as CustomEvent).detail) || 0
      maybeFinish()
    }
    document.addEventListener("click", onClick, true)
    window.addEventListener(NET_EVENT, onNet)
    return () => {
      document.removeEventListener("click", onClick, true)
      window.removeEventListener(NET_EVENT, onNet)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    if (!s.current.path) { s.current.path = pathname; return }
    if (s.current.path === pathname) return
    s.current.path = pathname
    // The new page is there (a link, or a button that opened another page): run until its data is in
    if (!s.current.active) start(true)
    s.current.arrived = true
    // A page that asks nothing from the server finishes right away; one that does, once its requests are back
    setTimeout(maybeFinish, 250)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname])

  return <div aria-hidden className="nav-progress" style={{ transform: `scaleX(${width})`, opacity: show ? 1 : 0 }} />
}
