"use client"
// Catches a crash inside one part of a page, so the rest of the page (menu, header, other panels) keeps working
// (owner, 11 Dec 2026: "make all pages work bulletproof"). Shows what broke with Try again; after a new deploy an
// old page can ask for code files that no longer exist (ChunkLoadError): then the page reloads itself once.
import React from "react"

const isStaleDeploy = (e: unknown) => /ChunkLoadError|Loading chunk|Failed to fetch dynamically imported module|Importing a module script failed/i.test(String((e as Error)?.name || "") + String((e as Error)?.message || e))

export function reloadOnceForStaleDeploy(e: unknown): boolean {
  if (typeof window === "undefined" || !isStaleDeploy(e)) return false
  const k = "stale-reload-at"
  const last = Number(sessionStorage.getItem(k) || 0)
  if (Date.now() - last < 60_000) return false // reloaded a minute ago already: show the error instead of looping
  sessionStorage.setItem(k, String(Date.now()))
  window.location.reload()
  return true
}

export function ErrorCard({ error, onRetry, label }: { error: unknown; onRetry: () => void; label?: string }) {
  const msg = error instanceof Error ? error.message : String(error)
  return (
    <div className="rounded-2xl p-5 my-4" style={{ background: "rgba(255,69,58,0.08)", border: "1px solid rgba(255,69,58,0.3)" }}>
      <div className="text-[14px] font-semibold mb-1" style={{ color: "var(--text)" }}>{label ? `${label} hit a problem` : "This part of the page hit a problem"}</div>
      <div className="text-[12.5px] mb-3" style={{ color: "var(--text-muted)" }}>The rest of the dashboard still works. Try again, or reload the page. If it keeps happening, send this line: <code style={{ color: "var(--text)" }}>{msg.slice(0, 300)}</code></div>
      <div className="flex gap-2">
        <button onClick={onRetry} className="h-8 px-3 rounded-lg text-[12.5px] font-medium" style={{ background: "#636366", color: "var(--text)" }}>Try again</button>
        <button onClick={() => window.location.reload()} className="h-8 px-3 rounded-lg text-[12.5px]" style={{ border: "1px solid rgba(255,255,255,0.15)", color: "var(--text)" }}>Reload page</button>
      </div>
    </div>
  )
}

export class SafeBoundary extends React.Component<{ children: React.ReactNode; label?: string }, { error: unknown }> {
  state = { error: null as unknown }
  static getDerivedStateFromError(error: unknown) { return { error } }
  componentDidCatch(error: unknown) { reloadOnceForStaleDeploy(error); console.error("[SafeBoundary]", this.props.label || "", error) }
  render() {
    if (this.state.error) return <ErrorCard error={this.state.error} label={this.props.label} onRetry={() => this.setState({ error: null })} />
    return this.props.children
  }
}
