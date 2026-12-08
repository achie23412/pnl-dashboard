"use client"
// Box at the top of every page: what the page is for, what to do, when and who. Text lives in
// src/lib/page-guides.ts. It can be folded away; that choice is remembered per page in this browser.
import { useEffect, useState } from "react"
import { usePathname } from "next/navigation"
import { PAGE_GUIDES } from "@/lib/page-guides"

export function PageGuide() {
  const path = usePathname() || "/"
  const guide = PAGE_GUIDES[path]
  const storeKey = `page-guide-hidden:${path}`
  const [hidden, setHidden] = useState(false)
  useEffect(() => {
    try { setHidden(localStorage.getItem(storeKey) === "1") } catch { /* private mode */ }
  }, [storeKey])
  if (!guide) return null
  const toggle = () => {
    const next = !hidden
    setHidden(next)
    try { localStorage.setItem(storeKey, next ? "1" : "0") } catch { /* private mode */ }
  }

  if (hidden) {
    return (
      <button onClick={toggle} className="text-[10px] mb-3 pl-10 md:pl-0 hover:underline" style={{ color: "#a5b4fc" }}>
        ⓘ What is this page?
      </button>
    )
  }
  return (
    <div className="rounded-xl px-4 py-3 mb-4 max-w-3xl" style={{ background: "rgba(99,102,241,0.07)", border: "1px solid rgba(99,102,241,0.25)" }}>
      <div className="flex items-start justify-between gap-3">
        <div className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>{guide.what}</div>
        <button onClick={toggle} className="text-[10px] shrink-0 hover:underline" style={{ color: "var(--text-dim)" }} title="Fold this box away (it remembers)">
          Hide
        </button>
      </div>
      <div className="mt-2 text-[10px] font-semibold uppercase tracking-wider" style={{ color: "var(--text-dim)" }}>What to do</div>
      <ol className="list-decimal pl-5 mt-1 space-y-0.5 text-[12px]" style={{ color: "var(--text-muted)" }}>
        {guide.steps.map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      <div className="flex flex-wrap gap-2 mt-2.5 text-[10px]">
        <span className="px-2 py-0.5 rounded-full" style={{ background: "rgba(255,255,255,0.06)", color: "var(--text-muted)" }}>When: {guide.when}</span>
        {guide.who && <span className="px-2 py-0.5 rounded-full" style={{ background: "rgba(255,255,255,0.06)", color: "var(--text-muted)" }}>Who: {guide.who}</span>}
      </div>
    </div>
  )
}
