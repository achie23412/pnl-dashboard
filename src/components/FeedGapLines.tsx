"use client"
// Live products that are not in Google, one line per store on Product Launch, the products on a click (owner, 2 Jan 2027:
// "go fix all"). What is counted: lib/feed-gap.ts. The answer is what the hourly Merchant Center check saved, so it is
// there at once. Nothing to change from here. A store that couldn't be compared yet says so, never "all in Google".
import { useCallback, useEffect, useState } from "react"
import { FoldLine } from "@/components/Section"
import { Notice } from "@/components/ui"
import { storeLabel } from "@/lib/constants"
import { useLiveReload } from "@/lib/live"
import { gapLine, type FeedGap } from "@/lib/feed-gap"

const OLD_MS = 3 * 3_600_000 // the check runs every hour; older than this = the time is in the line
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })

export function FeedGapLines() {
  const [gaps, setGaps] = useState<FeedGap[] | null>(null)
  const [unknown, setUnknown] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  const load = useCallback(() => fetch("/api/gmc-health?part=feed-gap").then((r) => r.json()).then((j) => {
    if (j.error) throw new Error(j.error)
    setGaps(j.feed_gap || [])
    setUnknown(j.unknown || [])
    setErr(null)
  }).catch((e) => setErr(e instanceof Error ? e.message : String(e))), []) // what was read before stays
  useEffect(() => { load() }, [load])
  useLiveReload(() => load())

  const lines = (gaps || []).map((g) => ({ g, line: gapLine(g) })).filter((x) => x.line)
  if (!gaps && err) return <Notice tone="warning">Couldn&apos;t load which live products are in Google: {err.slice(0, 120)}. The page tries again.</Notice>
  if (!lines.length && !unknown.length) return null
  return (
    <div className="glass rounded-2xl mb-4" style={{ padding: "8px var(--space-card)" }}>
      {lines.map(({ g, line }) => (
        <FoldLine key={g.store} plain color="#ff9f0a" title={
          <span title={`${line!.tip}\nChecked ${when(g.read_at)}.`}>
            {storeLabel(g.store)}: {line!.text}{Date.now() - Date.parse(g.read_at) > OLD_MS ? ` (checked ${when(g.read_at)})` : ""}
          </span>
        }>
          <div className="max-h-[320px] overflow-auto">
            {g.items.map((p) => (
              <div key={p.id} className="flex items-center gap-3 py-1 text-[12px]" style={{ borderTop: "1px solid rgba(255,255,255,0.04)" }}>
                {p.url ? <a href={p.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1 truncate" style={{ color: "#64b5ff" }} title={p.title}>{p.title} ↗</a>
                  : <span className="min-w-0 flex-1 truncate" style={{ color: "var(--text)" }} title={p.title}>{p.title}</span>}
                <span className="flex-shrink-0 tabular-nums" style={{ color: "var(--text-dim)" }}>{p.days_live == null ? "days live not known" : p.days_live === 0 ? "less than a day live" : `${p.days_live} day${p.days_live === 1 ? "" : "s"} live`}</span>
              </div>
            ))}
          </div>
        </FoldLine>
      ))}
      {unknown.length > 0 && <div className="text-[12px] py-1" style={{ color: "var(--text-dim)" }} title="The hourly check of Google Merchant Center hasn't been able to compare this store yet.">{unknown.map(storeLabel).join(", ")}: not known yet which live products are in Google</div>}
    </div>
  )
}
