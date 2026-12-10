"use client"
// Box at the top of every page, laid out like coach Kevin's Dashboard Guide: What it is for · How to use it ·
// What to look out for · How it connects. Text lives in src/lib/page-guides.ts. Hidden by default; opening it
// is remembered per page in this browser.
import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { PAGE_GUIDES } from "@/lib/page-guides"

const HEAD = "text-[11px] font-semibold uppercase tracking-[0.06em]"

function Steps({ items }: { items: string[] }) {
  return (
    <ol className="mt-2 space-y-1.5">
      {items.map((s, i) => (
        <li key={i} className="flex gap-2.5 text-[13.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
          <span className="shrink-0 w-5 h-5 mt-[1px] rounded-full grid place-items-center text-[11px] font-semibold tabular-nums"
            style={{ background: "rgba(10,132,255,0.18)", color: "#64b5ff" }}>{i + 1}</span>
          <span>{s}</span>
        </li>
      ))}
    </ol>
  )
}

export function PageGuide() {
  const path = usePathname() || "/"
  const guide = PAGE_GUIDES[path]
  const storeKey = `page-guide-open:${path}`
  const [hidden, setHidden] = useState(true)
  useEffect(() => {
    try { setHidden(localStorage.getItem(storeKey) !== "1") } catch { /* private mode */ }
  }, [storeKey])
  if (!guide) return null
  const toggle = () => {
    const next = !hidden
    setHidden(next)
    try { localStorage.setItem(storeKey, next ? "0" : "1") } catch { /* private mode */ }
  }

  if (hidden) {
    return (
      <button onClick={toggle} className="text-[11.5px] mb-3 pl-10 md:pl-0 hover:underline" style={{ color: "#64b5ff" }}>
        ⓘ How to use this page
      </button>
    )
  }
  const side = (guide.watch?.length || 0) + (guide.connects?.length || 0) > 0
  return (
    <div className={`glass rounded-2xl card-pad mb-4 ${side ? "max-w-6xl" : "max-w-3xl"}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className={HEAD} style={{ color: "var(--text-dim)" }}>What it is for</div>
          <div className="mt-1 text-[14.5px] font-semibold leading-snug" style={{ color: "var(--text)" }}>{guide.what}</div>
        </div>
        <button onClick={toggle} className="text-[11.5px] shrink-0 hover:underline" style={{ color: "var(--text-dim)" }} title="Fold this box away">
          Hide
        </button>
      </div>

      <div className={`mt-4 grid gap-x-8 gap-y-4 ${side ? "lg:grid-cols-2" : ""}`}>
        <div>
          <div className={HEAD} style={{ color: "var(--text-dim)" }}>How to use it</div>
          <Steps items={guide.steps} />
          {guide.parts?.map((p) => (
            <div key={p.title} className="mt-4">
              <div className="text-[12.5px] font-semibold" style={{ color: "var(--text)" }}>{p.title}</div>
              <Steps items={p.steps} />
            </div>
          ))}
        </div>

        {side && (
          <div>
            {guide.watch && guide.watch.length > 0 && (
              <>
                <div className={HEAD} style={{ color: "var(--text-dim)" }}>What to look out for</div>
                <ul className="mt-2 space-y-1.5">
                  {guide.watch.map((w, i) => (
                    <li key={i} className="flex gap-2.5 text-[13.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
                      <span className="shrink-0 mt-[7px] w-1.5 h-1.5 rounded-full" style={{ background: "var(--orange)" }} />
                      <span>{w}</span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {guide.connects && guide.connects.length > 0 && (
              <div className={guide.watch?.length ? "mt-4" : ""}>
                <div className={HEAD} style={{ color: "var(--text-dim)" }}>How it connects</div>
                <ul className="mt-2 space-y-1.5">
                  {guide.connects.map((c) => (
                    <li key={c.href} className="text-[13.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
                      <Link href={c.href} className="font-medium hover:underline" style={{ color: "var(--accent)" }}>{c.label} →</Link>{" "}
                      <span>{c.why}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>

      <div className="flex flex-wrap gap-2 mt-4 text-[12px]">
        <span className="px-2.5 py-[3px] rounded-full" style={{ background: "rgba(118,118,128,0.24)", color: "var(--text-muted)" }}>When: {guide.when}</span>
        {guide.who && <span className="px-2.5 py-[3px] rounded-full" style={{ background: "rgba(118,118,128,0.24)", color: "var(--text-muted)" }}>Who: {guide.who}</span>}
      </div>
    </div>
  )
}
