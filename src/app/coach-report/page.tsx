"use client"
// Preview of the daily coach post (Slack): one "Day by day" P&L image per Google store,
// posted automatically between 09:00 and 10:00 Amsterdam, one image per run. "Send now" posts them one by one straight away.
import { useEffect, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { useLiveReload } from "@/lib/live"
import { Panel, Notice, Loading, Button } from "@/components/ui"

type Data = {
  reportDate: string
  lastDay: string
  slack: { token: boolean; channel: boolean }
  wfChannel?: boolean
  messages: { store: string; text: string }[]
  parts?: string[]
  log?: { part: string; status: "sending" | "sent" | "error"; attempts: number; started_at: string; finished_at: string | null; error: string | null }[] | null
  error?: string
}

const WF_PART = "OAK: Walsh & Farley"
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" }) : "")

export default function CoachReportPage() {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [result, setResult] = useState<string | null>(null)
  const [stamp, setStamp] = useState(() => Date.now())

  useEffect(() => {
    fetch("/api/coach-report").then((r) => r.json()).then((j) => (j.error ? setError(j.error) : setData(j))).catch((e) => setError(String(e)))
  }, [])
  // Live reload: re-read the preview text silently; the images are rebuilt only after a data sync.
  useLiveReload((reason) =>
    fetch("/api/coach-report")
      .then((r) => r.json())
      .then((j) => {
        if (j.error) return
        setData(j)
        setError(null)
        if (reason === "sync") setStamp(Date.now())
      })
      .catch(() => {})
  )

  const ready = !!data && data.slack.token && data.slack.channel

  const reload = () => fetch("/api/coach-report").then((r) => r.json()).then((j) => !j.error && setData(j)).catch(() => {})

  // One image per request, in order, so each has its own 60 seconds on Vercel
  async function sendParts(parts: string[], question: string) {
    if (!parts.length || !confirm(question)) return
    setSending(true)
    setResult(null)
    const sent: string[] = []
    const failed: string[] = []
    for (const part of parts) {
      setResult(`Sending ${part}… (${sent.length + failed.length + 1} of ${parts.length})`)
      try {
        const j = await fetch(`/api/coach-report?part=${encodeURIComponent(part)}`, { method: "POST" }).then((r) => r.json())
        if (j.ok) sent.push(part)
        else failed.push(`${part}: ${j.error || "failed"}`)
      } catch (e) {
        failed.push(`${part}: ${String(e)}`)
      }
    }
    setResult(`Sent: ${sent.join(", ") || "nothing"}${failed.length ? ` · Failed: ${failed.join(" · ")}` : ""}`)
    setSending(false)
    reload()
  }

  const coachParts = (data?.parts || []).filter((p) => p !== WF_PART)
  const sendNow = () =>
    sendParts(coachParts, `Post these ${coachParts.length} images to the coach's Slack channel now, one by one? The automatic 09:00 post still goes out every day (it skips images already sent today).`)

  const wfReady = !!data && data.slack.token && !!data.wfChannel
  const sendWf = () =>
    sendParts([WF_PART], "Post today's Walsh & Farley image to the OAK Media channel (#oak_keano_walsh-and-farley) now?")

  const logFor = (part: string) => data?.log?.find((l) => l.part === part)
  const statusLine = (part: string) => {
    if (!data || data.log === undefined) return null
    if (data.log === null) return { tone: "#ff9f0a", text: "Send log off: run supabase/coach-report-log.sql in Supabase" }
    const l = logFor(part)
    if (!l) return { tone: "var(--text-dim)", text: "Not sent yet today" }
    if (l.status === "sent") return { tone: "var(--green)", text: `✓ Sent ${time(l.finished_at)}` }
    if (l.status === "sending") return { tone: "#64b5ff", text: `Sending… (started ${time(l.started_at)})` }
    return { tone: "var(--red)", text: `✗ Failed ${time(l.finished_at)} (try ${l.attempts} of 3): ${l.error || "unknown error"}` }
  }

  return (
    <PageShell
      title="Coach Report"
      breadcrumb="Finance → Coach Report"
      description="Every day between 09:00 and 10:00 (Amsterdam time) the dashboard posts to the coach's Slack channel. First the Main Hub: Google stores only, last 30 days up to yesterday. Then one post per Google store (for example “27 November | Walsh & Farley”). Each post shows the Day by day profit table for this month, up to and including yesterday. At the same time the Walsh & Farley image also goes to the OAK Media channel (#oak_keano_walsh-and-farley)."
      actions={
        <div className="flex gap-2">
          <Button onClick={sendWf} disabled={!wfReady || sending}>Send W&amp;F to OAK Media now</Button>
          <Button variant="primary" onClick={sendNow} disabled={!ready || sending}>{sending ? "Sending…" : "Send to Slack now"}</Button>
        </div>
      }
    >
      {error && <Notice tone="error">Couldn&apos;t build the report: {error}</Notice>}
      {result && <Notice tone={result.startsWith("Sent") && !result.includes("Failed") ? "success" : "error"}>{result}</Notice>}
      {data && !ready && (
        <Notice tone="warning">
          Slack is not connected yet, so nothing gets posted. Add this setting in Vercel:{" "}
          {[!data.slack.token && "SLACK_BOT_TOKEN", !data.slack.channel && "SLACK_COACH_CHANNEL"].filter(Boolean).join(" and ")}.
        </Notice>
      )}
      {data && data.slack.token && !data.wfChannel && (
        <Notice tone="warning">
          The Walsh &amp; Farley post to OAK Media is off. To turn it on: add the &quot;PnL Coach Report&quot; app to #oak_keano_walsh-and-farley in Slack, then add SLACK_WF_CHANNEL in Vercel with that channel&apos;s ID.
        </Notice>
      )}
      {!data && !error && <Loading>Building today&apos;s report…</Loading>}
      {data?.messages.map((m) => (
        <Panel key={m.store} title={m.text} sub={statusLine(m.store) && <span style={{ color: statusLine(m.store)!.tone }}>{statusLine(m.store)!.text}</span>} className="mb-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/coach-report/image?store=${encodeURIComponent(m.store)}&t=${stamp}`} alt={`Day by day: ${m.store}`} className="w-full rounded-lg" />
        </Panel>
      ))}
    </PageShell>
  )
}
