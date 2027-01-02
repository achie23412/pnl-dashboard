"use client"
// Smooth page switches (owner, 17 Dec 2026: "make all pages less buggy ... make it more smooth"). One layer around the
// browser's fetch for the dashboard's own GET /api calls:
//   - Opening a page shows the answer it got last time at once (max 10 minutes old) instead of "Loading…", and asks
//     the server again in the background. When the new answer differs, pages swap it in silently (live reload).
//     Only the FIRST request of each URL on a page is served this way: reloads, polls and live ticks always ask the
//     server, so a page never keeps showing an old answer.
//   - The same request made twice at once (two panels on one page) goes to the server once.
//   - Any save (a change request) empties the cache, so what you just changed is never shown in its old state.
// Files, logins, status polls, Shopify order look-ups and ?fresh=1 requests are never cached.
import { fireLive, isChangeRequest } from "@/lib/live"

type Entry = { body: string; status: number; type: string; at: number; boost?: number }
const MAX_STALE = 10 * 60_000
const MAX_BODY = 4_000_000 // characters; bigger answers are not kept
const MAX_TOTAL = 24_000_000 // all kept answers together (oldest go first)
const RECENT = 4_000 // an answer this new is served again (the silent reload right after a background refresh)
const SKIP_PATH = /^\/api\/(auth|version|live-sync|refresh-now|shopify-order|cs-evidence|cron|db)\b|status|job|progress|download|export|csv|xlsx|pdf|image|photo|file|upload|preview/i
const SKIP_QUERY = /(^|&)(fresh|saved|preview|nocache|apply|dry)=/i

export const NET_EVENT = "pnl-net" // detail: number of dashboard requests still running (the top progress bar)

const cache = new Map<string, Entry>()
const inflight = new Map<string, Promise<Response>>()
const revalidating = new Set<string>()
const seen = new Set<string>()
let view = ""
let gen = 0 // bumped by every save: answers that started before it are not kept
let pending = 0
let freshTimer: ReturnType<typeof setTimeout> | null = null
let batch = new Set<string>() // background refreshes of this page that came back
let batchChanged = false
let total = 0

const emit = () => window.dispatchEvent(new CustomEvent(NET_EVENT, { detail: pending }))
const toResponse = (e: Entry) => new Response(e.body, { status: e.status, headers: { "content-type": e.type, "x-pnl-cache": "hit" } })

export function clearFetchCache() {
  gen++
  cache.clear()
  inflight.clear() // a read that started before the save isn't shared with the reload after it (audit, 22 Dec 2026)
  total = 0
}

export function installFetchCache() {
  if (typeof window === "undefined") return
  const w = window as unknown as { __pnlFetchCache?: boolean }
  if (w.__pnlFetchCache) return
  w.__pnlFetchCache = true
  const original = window.fetch.bind(window)

  const track = (p: Promise<Response>) => {
    pending++
    emit()
    return p.finally(() => {
      pending = Math.max(0, pending - 1)
      emit()
    })
  }

  const keep = async (key: string, res: Response, g: number): Promise<string | null> => {
    if (!res.ok) return null
    const type = res.headers.get("content-type") || ""
    if (!type.includes("application/json")) return null
    const body = await res.text().catch(() => null)
    if (body == null || body.length > MAX_BODY || g !== gen) return null
    if (/^\s*\{\s*"error"\s*:/.test(body)) return null // an error answer is never shown again
    const old = cache.get(key)
    if (old) total -= old.body.length
    cache.delete(key)
    cache.set(key, { body, status: res.status, type, at: Date.now() })
    total += body.length
    while (cache.size > 250 || total > MAX_TOTAL) {
      const k = cache.keys().next().value as string
      total -= cache.get(k)?.body.length || 0
      cache.delete(k)
    }
    return body
  }

  // After the background refreshes of a page are back: one silent live reload, only when an answer changed.
  // The reload's own requests are then served from these just-refreshed answers (RECENT), not sent again.
  const freshDone = (key: string | null, changed: boolean) => {
    if (key) batch.add(key)
    if (changed) batchChanged = true
    if (revalidating.size > 0) return
    const keys = batch, any = batchChanged
    batch = new Set()
    batchChanged = false
    if (!any) return
    if (freshTimer) clearTimeout(freshTimer)
    freshTimer = setTimeout(() => {
      freshTimer = null
      const now = Date.now()
      keys.forEach((k) => { const e = cache.get(k); if (e) e.boost = now })
      fireLive("fresh")
    }, 150)
  }

  const revalidate = (key: string, url: string, old: string) => {
    if (revalidating.has(key)) return
    revalidating.add(key)
    const g = gen
    original(url, { cache: "no-store", credentials: "same-origin" })
      .then((res) => keep(key, res, g))
      .then((body) => { revalidating.delete(key); freshDone(body != null ? key : null, body != null && body !== old) })
      .catch(() => { revalidating.delete(key); freshDone(null, false) })
  }

  const network = (key: string, input: RequestInfo | URL, init: RequestInit | undefined, shareable: boolean): Promise<Response> => {
    if (shareable) {
      const running = inflight.get(key)
      if (running) return running.then((r) => r.clone())
    }
    const g = gen
    const p = track(original(input, init)).then((res) => {
      keep(key, res.clone(), g).catch(() => null)
      return res
    })
    if (!shareable) return p
    inflight.set(key, p)
    p.finally(() => { if (inflight.get(key) === p) inflight.delete(key) }).catch(() => {})
    return p.then((r) => r.clone())
  }

  window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    let url: URL
    try {
      url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url, window.location.origin)
    } catch {
      return original(input, init)
    }
    if (url.origin !== window.location.origin || !url.pathname.startsWith("/api/")) return original(input, init)
    // Logging in or out: nothing kept from the other login is ever shown (the customer service login sees less)
    if (url.pathname.startsWith("/api/auth")) {
      clearFetchCache()
      return original(input, init).finally(clearFetchCache)
    }
    const method = (init?.method || (input instanceof Request ? input.method : "GET")).toUpperCase()

    if (method !== "GET" && method !== "HEAD") {
      // A save: nothing from before it is shown again (also emptied when it is done)
      const change = isChangeRequest(url.href, method, init?.body)
      if (change) clearFetchCache()
      // A save or background job isn't counted for the top bar (Refunds' Shopify check, ~9 s, held it); reads sent
      // as POST (/api/db selects) still are
      return (change ? original(input, init) : track(original(input, init))).then((res) => {
        if (change) clearFetchCache()
        return res
      })
    }
    const custom = !!init?.headers || input instanceof Request
    if (method === "HEAD" || custom || SKIP_PATH.test(url.pathname) || SKIP_QUERY.test(url.search.slice(1))) return track(original(input, init))

    const key = url.pathname + url.search
    if (window.location.pathname !== view) {
      view = window.location.pathname
      seen.clear()
    }
    const first = !seen.has(key)
    seen.add(key)
    const hit = cache.get(key)
    const now = Date.now()
    if (hit && hit.boost && now - hit.boost < RECENT) return toResponse(hit) // the silent reload right after a refresh
    if (hit && first && now - hit.at < MAX_STALE) {
      if (now - hit.at > 3000) revalidate(key, url.href, hit.body)
      return toResponse(hit)
    }
    return network(key, input, init, !init?.signal)
  }
}
