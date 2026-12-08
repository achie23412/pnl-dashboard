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
      <button onClick={toggle} className="text-[11.5px] mb-3 pl-10 md:pl-0 hover:underline" style={{ color: "#64b5ff" }}>
        ⓘ What is this page?
      </button>
    )
  }
  return (
    <div className="glass rounded-2xl card-pad mb-4 max-w-3xl">
      <div className="flex items-start justify-between gap-3">
        <div className="text-[14.5px] font-semibold" style={{ color: "var(--text)" }}>{guide.what}</div>
        <button onClick={toggle} className="text-[11.5px] shrink-0 hover:underline" style={{ color: "var(--text-dim)" }} title="Fold this box away (it remembers)">
          Hide
        </button>
      </div>
      <div className="mt-3 text-[11px] font-semibold uppercase tracking-[0.06em]" style={{ color: "var(--text-dim)" }}>What to do</div>
      <ol className="list-decimal pl-5 mt-1.5 space-y-1 text-[13.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
        {guide.steps.map((s, i) => <li key={i}>{s}</li>)}
      </ol>
      <div className="flex flex-wrap gap-2 mt-3 text-[12px]">
        <span className="px-2.5 py-[3px] rounded-full" style={{ background: "rgba(118,118,128,0.24)", color: "var(--text-muted)" }}>When: {guide.when}</span>
        {guide.who && <span className="px-2.5 py-[3px] rounded-full" style={{ background: "rgba(118,118,128,0.24)", color: "var(--text-muted)" }}>Who: {guide.who}</span>}
      </div>
    </div>
  )
}
