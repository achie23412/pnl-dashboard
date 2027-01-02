"use client"
// Click a product photo to see it big (owner, 19 Dec 2026: "able to zoom in on images" on Product Launch). All the
// product's photos: arrows or ← → to flip, Esc or a click outside to close. ZoomThumb = the small photo that opens it.
import { useEffect, useState } from "react"

export function PhotoZoom({ images, title, start = 0, onClose }: { images: string[]; title?: string; start?: number; onClose: () => void }) {
  const [i, setI] = useState(Math.min(Math.max(0, start), Math.max(0, images.length - 1)))
  const n = images.length
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose()
      else if (e.key === "ArrowRight") setI((x) => (x + 1) % n)
      else if (e.key === "ArrowLeft") setI((x) => (x - 1 + n) % n)
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  }, [n, onClose])
  if (!n) return null
  const arrow = "absolute top-1/2 -translate-y-1/2 w-10 h-10 rounded-full grid place-items-center text-[20px]"
  return (
    <div className="fixed inset-0 z-50 flex flex-col items-center justify-center p-4 gap-3" style={{ background: "rgba(0,0,0,0.85)" }} onClick={onClose}>
      <div className="relative flex items-center justify-center max-w-[92vw]" onClick={(e) => e.stopPropagation()}>
        <img src={images[i]} alt={title || ""} className="max-h-[78vh] max-w-[88vw] rounded-lg object-contain" style={{ background: "rgba(255,255,255,0.04)" }} />
        {n > 1 && <button onClick={() => setI((x) => (x - 1 + n) % n)} className={`${arrow} -left-12`} style={{ background: "rgba(255,255,255,0.1)", color: "#fff" }} title="Previous (←)">‹</button>}
        {n > 1 && <button onClick={() => setI((x) => (x + 1) % n)} className={`${arrow} -right-12`} style={{ background: "rgba(255,255,255,0.1)", color: "#fff" }} title="Next (→)">›</button>}
      </div>
      <div className="flex items-center gap-3 text-[12.5px]" style={{ color: "rgba(255,255,255,0.8)" }} onClick={(e) => e.stopPropagation()}>
        {title && <span className="truncate max-w-[60vw]">{title}</span>}
        {n > 1 && <span className="tabular-nums" style={{ color: "rgba(255,255,255,0.5)" }}>{i + 1} / {n}</span>}
        <button onClick={onClose} className="underline" style={{ color: "rgba(255,255,255,0.7)" }}>Close</button>
      </div>
      {n > 1 && (
        <div className="flex gap-1.5 overflow-x-auto max-w-[92vw] pb-1" onClick={(e) => e.stopPropagation()}>
          {images.map((src, k) => (
            <button key={k} onClick={() => setI(k)} className="flex-shrink-0 rounded" style={{ outline: k === i ? "2px solid #64b5ff" : "1px solid rgba(255,255,255,0.15)" }}>
              <img src={src} alt="" className="w-12 h-12 rounded object-cover" />
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// The small photo in a list: click to zoom; no photo = an empty square. more = reads the product's other photos when it is
// opened (lists carry only the first one; owner, 2 Jan 2027). Until they are in the first one shows; not
// read = said next to the title.
export function ZoomThumb({ images, title, size = "w-8 h-8", more }: { images?: string[] | null; title?: string; size?: string; more?: () => Promise<string[]> }) {
  const [open, setOpen] = useState(false)
  const [all, setAll] = useState<string[] | null>(null)
  const [failed, setFailed] = useState(false)
  const list = (images || []).filter(Boolean)
  if (!list.length) return <div className={`${size} rounded flex-shrink-0`} style={{ background: "rgba(255,255,255,0.05)" }} />
  const show = () => {
    setOpen(true)
    setFailed(false)
    if (more && !all) more().then((x) => { const got = x.filter(Boolean); if (got.length) setAll(got) }, () => setFailed(true))
  }
  return (
    <>
      <button onClick={show} className="flex-shrink-0 cursor-zoom-in" title={`See the photo${more ? "s" : list.length > 1 ? `s (${list.length})` : ""} big`}>
        <img src={list[0]} alt="" className={`${size} rounded object-cover`} />
      </button>
      {open && <PhotoZoom images={all || list} title={failed ? `The other photos didn't load · ${title || ""}` : title} onClose={() => setOpen(false)} />}
    </>
  )
}
