"use client"
// Cmd+K search (owner, 20 Dec 2026): Cmd+K (Ctrl+K on Windows) on any page opens one box in the middle of the screen.
// Type a page name, a product or an order number, choose with the arrow keys, Enter opens it, Esc closes.
// On a phone a search button sits top right (the menu button is top left). Matching: lib/command-search.ts.
// Pages come from the sidebar (NavBar passes them in, only the ones this login may open). Products come from the
// catalog the product pages already load (/api/product-catalog?store=all, kept 15 minutes on the server), so the box
// asks Shopify nothing new. Order numbers open "Find an order" on Supplier Chats, which looks the order up itself.
import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import { flushSync } from "react-dom"
import {
  buildResults, productEntries, wantsProducts, OPEN_HERE_EVENT, OPEN_SEARCH_EVENT,
  type Can, type Hit, type PageEntry, type ProductEntry,
} from "@/lib/command-search"
import { STORE_COLORS, storeLabel } from "@/lib/constants"

export type SearchPage = PageEntry & { icon?: React.ReactNode }

// The product list is asked once and kept for this visit (15 minutes, like the server's copy)
type Loaded = { at: number; list: ProductEntry[]; missing: string[] }
const KEEP_MS = 15 * 60_000
const RETRY_MS = 30_000 // after a failed load, wait this long before asking again
let saved: Loaded | null = null
let asking: Promise<Loaded> | null = null
let failedAt = 0
const fresh = () => !!saved && Date.now() - saved.at < KEEP_MS

function loadProducts(): Promise<Loaded> {
  if (saved && fresh()) return Promise.resolve(saved)
  if (asking) return asking
  asking = fetch("/api/product-catalog?store=all")
    .then(async (r) => {
      const j = await r.json().catch(() => null)
      if (!r.ok || !j || !Array.isArray(j.products)) throw new Error(j?.error || `HTTP ${r.status}`)
      const got: Loaded = { at: Date.now(), list: productEntries(j.products), missing: Array.isArray(j.incomplete_sales) ? j.incomplete_sales : [] }
      saved = got
      failedAt = 0
      return got
    })
    .catch((e) => { failedAt = Date.now(); throw e })
    .finally(() => { asking = null })
  return asking
}

function SearchGlyph({ size = 16 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
      <circle cx="11" cy="11" r="7" /><line x1="21" y1="21" x2="16.5" y2="16.5" />
    </svg>
  )
}

const ORDER_ICON = (
  <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M21 8l-9-5-9 5 9 5 9-5z" /><path d="M3 8v8l9 5 9-5V8" /><path d="M12 13v8" />
  </svg>
)

export function CommandSearch({ pages, can }: { pages: SearchPage[]; can: Can }) {
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const [pick, setPick] = useState(0)
  const [products, setProducts] = useState<Loaded | null>(saved)
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const back = useRef<HTMLElement | null>(null) // the focus goes back here when the box closes without opening anything
  const openRef = useRef(false)
  openRef.current = open
  const enterWaiting = useRef(false) // Enter pressed while the products were still loading

  const show = () => {
    if (openRef.current) { inputRef.current?.focus(); return }
    back.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    // At once, so what is typed right after Cmd+K lands in the box
    flushSync(() => { setOpen(true); setQ(""); setPick(0) })
    inputRef.current?.focus()
  }
  const hide = (restoreFocus = true) => {
    setOpen(false)
    enterWaiting.current = false
    if (restoreFocus) back.current?.focus?.()
  }

  // Cmd+K / Ctrl+K works everywhere, also while typing in another box; a second Cmd+K closes it again.
  // The menu's folded search icon (and anything else) opens it with OPEN_SEARCH_EVENT.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key || "").toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey) || e.altKey || e.shiftKey || e.repeat) return
      e.preventDefault()
      if (openRef.current) hide()
      else show()
    }
    const onOpen = () => show()
    window.addEventListener("keydown", onKey)
    window.addEventListener(OPEN_SEARCH_EVENT, onOpen)
    return () => {
      window.removeEventListener("keydown", onKey)
      window.removeEventListener(OPEN_SEARCH_EVENT, onOpen)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The page behind doesn't scroll while the box is open
  useEffect(() => {
    if (!open) return
    const before = document.body.style.overflow
    document.body.style.overflow = "hidden"
    return () => { document.body.style.overflow = before }
  }, [open])

  // Products: loaded the first time a search needs them
  const needProducts = open && can.products && wantsProducts(q)
  useEffect(() => {
    if (!needProducts) return
    if (saved && fresh()) { setProducts(saved); setLoading(false); return }
    if (failedAt && Date.now() - failedAt < RETRY_MS) { setLoading(false); return }
    let live = true
    setLoading(true)
    setLoadError(null)
    loadProducts()
      .then((l) => { if (live) setProducts(l) })
      .catch((e) => { if (live) setLoadError(e instanceof Error ? e.message : String(e)) })
      .finally(() => { if (live) setLoading(false) })
    return () => { live = false }
  }, [needProducts, q])

  const groups = open ? buildResults(q, pages, products?.list || [], can, storeLabel) : []
  const flat = groups.flatMap((g) => g.hits)
  const at = Math.min(pick, Math.max(0, flat.length - 1))

  useEffect(() => { setPick(0); enterWaiting.current = false }, [q])
  // The picked line stays in view while moving with the arrow keys
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>("[data-picked]")?.scrollIntoView({ block: "nearest" })
  }, [at, open])

  // Open a result. Another page: the link or router.push (no full reload). The page that is already open: its address
  // changes in place and it is told (OPEN_HERE_EVENT; Supplier Chats' order lookup listens to "find-order").
  const go = (hit: Hit, e?: React.MouseEvent) => {
    const url = new URL(hit.href, window.location.origin)
    if (url.pathname === window.location.pathname) {
      e?.preventDefault()
      hide(false)
      if (url.search) {
        if (url.search !== window.location.search) window.history.replaceState(null, "", url.pathname + url.search)
        if (hit.kind === "order") window.dispatchEvent(new CustomEvent("find-order", { detail: url.searchParams.get("order") || "" }))
        window.dispatchEvent(new CustomEvent(OPEN_HERE_EVENT, { detail: url.pathname + url.search }))
      }
      return
    }
    hide(false)
    if (!e) router.push(hit.href) // Enter; a click lets the link itself open the page
  }
  useEffect(() => {
    if (enterWaiting.current && flat.length && !loading) { enterWaiting.current = false; go(flat[0]) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flat.length, loading])

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault()
      if (!flat.length) return
      const step = e.key === "ArrowDown" ? 1 : -1
      setPick((at + step + flat.length) % flat.length)
    } else if (e.key === "Enter") {
      e.preventDefault()
      if (flat[at]) go(flat[at])
      else if (loading) enterWaiting.current = true
    } else if (e.key === "Escape") {
      e.preventDefault()
      e.stopPropagation()
      hide()
    } else if (e.key === "Tab") {
      e.preventDefault() // the cursor stays in the box
    }
  }

  const text = q.trim()
  const what = can.products ? "page, product or order number" : can.orders ? "page or order number" : "page name"
  const missing = (products?.missing || []).map(storeLabel)

  return (
    <>
      {/* Phone: the search button in the top bar, on the right (the menu button is on the left) */}
      <button
        type="button"
        onClick={show}
        title="Search (⌘K)"
        aria-label="Search"
        className="fixed top-4 right-4 z-[60] w-10 h-10 rounded-full flex items-center justify-center sm:hidden"
        style={{ background: "rgba(28,28,30,0.85)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }}
      >
        <SearchGlyph />
      </button>

      {open && (
        <div
          className="fixed inset-0 z-[90] flex items-start justify-center px-4 pt-[10vh] sm:pt-[14vh]"
          style={{ background: "rgba(0,0,0,0.5)" }}
          onMouseDown={(e) => { if (e.target === e.currentTarget) hide() }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Search"
            className="page-enter w-full max-w-[600px] min-w-0 flex flex-col rounded-2xl overflow-hidden"
            style={{
              zoom: "var(--ui-zoom)",
              maxHeight: "min(560px, 78vh)",
              background: "rgba(30,30,33,0.94)",
              backdropFilter: "saturate(180%) blur(30px)",
              WebkitBackdropFilter: "saturate(180%) blur(30px)",
              border: "1px solid var(--border-light)",
              boxShadow: "0 24px 64px rgba(0,0,0,0.55)",
            }}
          >
            <div className="flex items-center gap-2.5 pl-4 pr-2.5 h-[52px] shrink-0" style={{ borderBottom: "1px solid var(--border)" }}>
              <span className="shrink-0" style={{ color: "var(--text-dim)" }}><SearchGlyph /></span>
              <input
                ref={inputRef}
                value={q}
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={onKeyDown}
                placeholder={what.charAt(0).toUpperCase() + what.slice(1)}
                title="↑ ↓ to choose, Enter to open, Esc to close"
                role="combobox"
                aria-label={`Search: ${what}`}
                aria-expanded={flat.length > 0}
                aria-controls="cmdk-list"
                aria-autocomplete="list"
                aria-activedescendant={flat[at] ? `cmdk-${at}` : undefined}
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                className="flex-1 min-w-0 bg-transparent text-[15px]"
                style={{ color: "var(--text)", outline: "none", boxShadow: "none" }}
              />
              <kbd className="hidden sm:inline shrink-0 text-[11px] px-1.5 rounded" style={{ background: "rgba(255,255,255,0.07)", color: "var(--text-dim)", fontFamily: "inherit" }}>Esc</kbd>
              <button type="button" onClick={() => hide()} title="Close" aria-label="Close search" className="row-icon sm:hidden">
                <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden>
                  <line x1="18" y1="6" x2="6" y2="18" /><line x1="6" y1="6" x2="18" y2="18" />
                </svg>
              </button>
            </div>

            <div id="cmdk-list" ref={listRef} role="listbox" aria-label="Results" className="overflow-y-auto overscroll-contain py-1.5">
              {(() => {
                let i = -1
                return groups.map((g) => (
                  <div key={g.kind} role="group" aria-label={g.label}>
                    <div className="text-[11px] font-semibold px-4 pt-2 pb-1 select-none" style={{ color: "var(--text-dim)" }}>{g.label}</div>
                    {g.hits.map((hit) => {
                      i++
                      const n = i
                      const picked = n === at
                      const icon = hit.kind === "page"
                        ? pages.find((p) => p.href === hit.href)?.icon
                        : hit.kind === "order"
                          ? ORDER_ICON
                          : <span className="block w-1.5 h-1.5 rounded-full" style={{ background: STORE_COLORS[hit.store || ""] || "var(--text-dim)" }} />
                      return (
                        <Link
                          key={hit.key}
                          id={`cmdk-${n}`}
                          href={hit.href}
                          prefetch={false}
                          role="option"
                          aria-selected={picked}
                          data-picked={picked ? "" : undefined}
                          title={hit.tip}
                          onClick={(e) => { if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) go(hit, e) }}
                          onMouseMove={() => { if (!picked) setPick(n) }}
                          className="mx-1.5 flex items-center gap-2.5 px-2.5 h-9 rounded-[10px] text-[13.5px] min-w-0"
                          style={{ background: picked ? "rgba(10,132,255,0.16)" : undefined, color: "var(--text)" }}
                        >
                          <span className="shrink-0 w-4 flex items-center justify-center" style={{ color: "var(--accent)", opacity: 0.8 }}>{icon}</span>
                          <span className="truncate flex-1 min-w-0">{hit.title}</span>
                          {hit.hint && (
                            <span className="shrink-0 text-[11.5px] whitespace-nowrap" style={{ color: "var(--text-dim)" }}>
                              {hit.hint}{hit.where && <span className="hidden sm:inline"> · {hit.where}</span>}
                            </span>
                          )}
                        </Link>
                      )
                    })}
                  </div>
                ))
              })()}

              {/* One short line each: what to type, still loading, what went wrong, nothing found */}
              <div className="px-4 text-[12px] leading-[18px]">
                {!text && <div className="py-2" style={{ color: "var(--text-dim)" }}>Type a {what}</div>}
                {text && needProducts && loading && <div className="py-2" style={{ color: "var(--text-dim)" }}>Loading products…</div>}
                {text && needProducts && loadError && <div className="py-2" style={{ color: "var(--red)" }}>Couldn&apos;t load products: {loadError}</div>}
                {text && needProducts && !loading && missing.length > 0 && (
                  <div className="py-2 truncate" style={{ color: "var(--orange)" }} title="Shopify didn't give all sales of these stores, so products that only show through their sales may be missing">
                    Products of {missing.join(", ")} may be missing
                  </div>
                )}
                {text && !flat.length && !(needProducts && loading) && (
                  <div className="py-2 truncate" style={{ color: "var(--text-dim)" }}>Nothing found for “{text}”</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
