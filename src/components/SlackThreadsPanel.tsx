"use client"
// The bot's Slack threads, read back into the dashboard (Slack ↔ dashboard in sync). Used on Workflows (all channels)
// and on USAdrop's Issues page (their usadrop- channels only, filtered by the API).
import { useEffect, useMemo, useState } from "react"

type T = {
  key: string; kind: string; channel_name: string | null; label: string; topic: string; opened_at: string | null
  done: boolean; replies: number; last_reply: string | null; last_reply_at: string | null; checked_at: string | null; url: string
}
const day = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "")

export default function SlackThreadsPanel({ title = "Slack threads (in sync with the dashboard)" }: { title?: string }) {
  const [rows, setRows] = useState<T[] | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [show, setShow] = useState<"open" | "waiting" | "all">("waiting")
  useEffect(() => {
    // Live: Slack replies and ✅ arrive by Slack events; the panel reloads every 30 seconds
    const load = () => fetch("/api/slack/threads").then((r) => r.json()).then((j) => { if (j.error) throw new Error(j.error); setRows(j.threads || []); setErr(null) }).catch((e) => setErr(String(e instanceof Error ? e.message : e)))
    load()
    const t = setInterval(load, 30000)
    return () => clearInterval(t)
  }, [])
  const list = useMemo(() => (rows || []).filter((t) => show === "all" || (!t.done && (show === "open" || t.replies === 0))), [rows, show])
  const n = (f: (t: T) => boolean) => (rows || []).filter(f).length
  const lastCheck = (rows || []).map((t) => t.checked_at || "").sort().pop() || null
  return (
    <div className="rounded-xl mb-4" style={{ border: "1px solid var(--border)", background: "var(--card, transparent)" }}>
      <div className="flex flex-wrap items-center gap-2 px-4 pt-3 pb-2">
        <div className="text-[13px] font-semibold" style={{ color: "var(--text)" }}>{title}</div>
        <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }} title="One thread per order or product. A tick (white_check_mark) on the post in Slack = done here too. Updates the moment someone replies or ticks it in Slack.">One thread per order or product{lastCheck ? ` · last update ${day(lastCheck)}` : ""}</div>
        <div className="ml-auto flex gap-1 text-[11.5px]">
          {([["waiting", `No reply yet (${n((t) => !t.done && t.replies === 0)})`], ["open", `Open (${n((t) => !t.done)})`], ["all", `All (${n(() => true)})`]] as const).map(([k, label]) => (
            <button key={k} onClick={() => setShow(k)} className="rounded-md px-2 py-1" style={{ border: "1px solid var(--border)", color: show === k ? "var(--text)" : "var(--text-dim)", fontWeight: show === k ? 600 : 400 }}>{label}</button>
          ))}
        </div>
      </div>
      {err && <div className="px-4 pb-3 text-[12px]" style={{ color: "#f2555a" }}>{err}</div>}
      {!rows && !err && <div className="px-4 pb-3 text-[12px]" style={{ color: "var(--text-dim)" }}>Loading…</div>}
      {rows && (
        <div className="overflow-x-auto">
          <table className="w-full text-[12px]">
            <thead><tr style={{ color: "var(--text-dim)" }}>
              {["Channel", "Order / product", "About", "Posted", "Status", "Last reply", ""].map((h) => <th key={h} className="text-left font-medium px-4 py-1.5">{h}</th>)}
            </tr></thead>
            <tbody>
              {list.slice(0, 200).map((t) => (
                <tr key={t.key} style={{ borderTop: "1px solid var(--border)" }}>
                  <td className="px-4 py-1.5" style={{ color: "var(--text-muted)" }}>#{t.channel_name || "?"}</td>
                  <td className="px-4 py-1.5 font-medium" style={{ color: "var(--text)" }}>{t.label}</td>
                  <td className="px-4 py-1.5" style={{ color: "var(--text-muted)" }}>{t.topic}</td>
                  <td className="px-4 py-1.5" style={{ color: "var(--text-dim)" }}>{day(t.opened_at)}</td>
                  <td className="px-4 py-1.5" style={{ color: t.done ? "var(--text-muted)" : t.replies ? "var(--orange)" : "#f2555a" }}>{t.done ? "Done" : t.replies ? `Replied (${t.replies})` : "No reply yet"}</td>
                  <td className="px-4 py-1.5 max-w-[380px]" style={{ color: "var(--text-muted)" }}>{t.last_reply ? `${day(t.last_reply_at)}: ${t.last_reply}` : ""}</td>
                  <td className="px-4 py-1.5"><a href={t.url} target="_blank" rel="noreferrer" className="font-semibold hover:underline" style={{ color: "#85b3ee" }}>Open in Slack</a></td>
                </tr>
              ))}
              {!list.length && <tr><td colSpan={7} className="px-4 py-3" style={{ color: "var(--text-dim)" }}>Nothing here.</td></tr>}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
