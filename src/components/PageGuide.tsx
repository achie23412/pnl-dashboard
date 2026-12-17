"use client"
// Box at the top of every page, laid out like coach Kevin's Dashboard Guide: What it is for · How to use it ·
// What to look out for · How it connects. Text lives in src/lib/page-guides.ts. Always starts hidden (owner:
// never open by itself); "How to use this page" opens it until you leave the page.
import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname } from "next/navigation"
import { PAGE_GUIDES } from "@/lib/page-guides"

const HEAD = "text-[11px] font-semibold uppercase tracking-[0.06em]"

const RED = { background: "#e5484d", color: "#fff" }
const BLUE = { background: "rgba(10,132,255,0.18)", color: "#64b5ff" }

function Steps({ items, red }: { items: string[]; red?: Set<number> }) {
  return (
    <ol className="mt-2 space-y-1.5">
      {items.map((s, i) => (
        <li key={i} className="flex gap-2.5 text-[13.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
          <span className="shrink-0 w-5 h-5 mt-[1px] rounded-full grid place-items-center text-[11px] font-semibold tabular-nums"
            style={red?.has(i + 1) ? RED : BLUE}>{i + 1}</span>
          <span>{s}</span>
        </li>
      ))}
    </ol>
  )
}

export function PageGuide({ description }: { description?: string }) {
  const path = usePathname() || "/"
  const guide = PAGE_GUIDES[path]
  const [hidden, setHidden] = useState(true)
  // Fold it again on every page change; clear old "keep open" marks from before
  useEffect(() => {
    setHidden(true)
    try { Object.keys(localStorage).filter((k) => k.startsWith("page-guide-open:")).forEach((k) => localStorage.removeItem(k)) } catch { /* private mode */ }
  }, [path])
  if (!guide && !description) return null
  const toggle = () => setHidden((h) => !h)
  if (hidden) {
    return (
      <button onClick={toggle} className="text-[11.5px] mb-3 pl-10 md:pl-0 hover:underline" style={{ color: "#64b5ff" }}>
        ⓘ {guide ? "How to use this page" : "More detail"}
      </button>
    )
  }
  if (!guide) {
    return (
      <div className="glass rounded-2xl card-pad mb-4 max-w-3xl flex items-start justify-between gap-3">
        <p className="text-[13px] leading-relaxed" style={{ color: "var(--text-muted)" }}>{description}</p>
        <button onClick={toggle} className="text-[11.5px] shrink-0 hover:underline" style={{ color: "var(--text-dim)" }}>Hide</button>
      </div>
    )
  }
  const side = (guide.watch?.length || 0) + (guide.connects?.length || 0) > 0
  return (
    <div className={`glass rounded-2xl card-pad mb-4 ${guide.shots?.length ? "" : side ? "max-w-6xl" : "max-w-3xl"}`}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className={HEAD} style={{ color: "var(--text-dim)" }}>What it is for</div>
          <div className="mt-1 text-[14.5px] font-semibold leading-snug" style={{ color: "var(--text)" }}>{guide.what}</div>
          {description && <p className="mt-1.5 text-[13px] leading-relaxed max-w-3xl" style={{ color: "var(--text-muted)" }}>{description}</p>}
        </div>
        <button onClick={toggle} className="text-[11.5px] shrink-0 hover:underline" style={{ color: "var(--text-dim)" }} title="Fold this box away">
          Hide
        </button>
      </div>

      {guide.shots && guide.shots.length > 0 && (
        <div className="mt-4 space-y-4">
          {guide.shots.map((shot, si) => (
            <figure key={shot.src}>
              {guide.shots!.length > 1 && (
                <div className="mb-1.5 text-[12px] font-semibold" style={{ color: "var(--text-muted)" }}>
                  Screen {si + 1}{si === 0 ? ": top of the page" : ": scroll down"}
                </div>
              )}
              <a href={shot.src} target="_blank" rel="noreferrer" title="Open the picture full size"
                className="relative block rounded-xl overflow-hidden" style={{ border: "1px solid rgba(255,255,255,0.1)" }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={shot.src} alt={shot.caption} className="block w-full h-auto" loading="lazy" />
                {shot.marks.map((m) => (
                  <span key={`${m.n}-${m.x}-${m.y}`} className="absolute -translate-x-1/2 -translate-y-1/2 w-7 h-7 rounded-full grid place-items-center text-[13px] font-bold tabular-nums"
                    style={{ left: `${m.x}%`, top: `${m.y}%`, ...RED, boxShadow: "0 0 0 2px rgba(255,255,255,0.9), 0 2px 6px rgba(0,0,0,0.5)" }}>{m.n}</span>
                ))}
              </a>
              <figcaption className="mt-1.5 text-[12px]" style={{ color: "var(--text-dim)" }}>{shot.caption}</figcaption>
            </figure>
          ))}
          <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>
            The red numbers match the red steps below. A blue step is in a pop-up or further down the page.
          </div>
        </div>
      )}

      <div className={`mt-4 grid gap-x-8 gap-y-4 ${side ? "lg:grid-cols-2" : ""}`}>
        <div>
          <div className={HEAD} style={{ color: "var(--text-dim)" }}>How to use it</div>
          <Steps items={guide.steps} red={guide.shots ? new Set(guide.shots.flatMap((s) => s.marks.map((m) => m.n))) : undefined} />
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
