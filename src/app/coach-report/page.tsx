"use client"
// Preview of the daily coach post (Slack): one "Day by day" P&L image per Google store,
// posted automatically at 09:00 Amsterdam. "Send now" posts the same thing straight away.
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
  error?: string
}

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

  async function sendNow() {
    if (!data || !confirm(`Post these ${data.messages.length} messages to the coach's Slack channel now? The automatic 09:00 post still goes out every day.`)) return
    setSending(true)
    setResult(null)
    try {
      const j = await fetch("/api/coach-report", { method: "POST" }).then((r) => r.json())
      setResult(j.error ? `Error: ${j.error}` : j.skipped ? j.skipped : `Sent: ${j.sent.join(", ") || "nothing"}${j.errors.length ? ` · Failed: ${j.errors.join(" · ")}` : ""}`)
    } catch (e) {
      setResult(`Error: ${String(e)}`)
    } finally {
      setSending(false)
    }
  }

  const wfReady = !!data && data.slack.token && !!data.wfChannel

  async function sendWf() {
    if (!confirm("Post today's Walsh & Farley image to the OAK Media channel (#oak_keano_walsh-and-farley) now? The automatic 09:00 post still goes out every day.")) return
    setSending(true)
    setResult(null)
    try {
      const j = await fetch("/api/coach-report?to=wf", { method: "POST" }).then((r) => r.json())
      setResult(j.error ? `Error: ${j.error}` : `Sent: ${j.sent.join(", ") || "nothing"}${j.errors.length ? ` · Failed: ${j.errors.join(" · ")}` : ""}${j.skipped?.length ? ` · ${j.skipped.join(" · ")}` : ""}`)
    } catch (e) {
      setResult(`Error: ${String(e)}`)
    } finally {
      setSending(false)
    }
  }

  return (
    <PageShell
      title="Coach Report"
      breadcrumb="Finance → Coach Report"
      description="Every day at 09:00 (Amsterdam time) the dashboard posts to the coach's Slack channel. First the Main Hub: Google stores only, last 30 days up to yesterday. Then one post per Google store (for example “27 November | Walsh & Farley”). Each post shows the Day by day profit table for this month, up to and including yesterday. At the same time the Walsh & Farley image also goes to the OAK Media channel (#oak_keano_walsh-and-farley)."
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
        <Panel key={m.store} title={m.text} className="mb-4">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={`/api/coach-report/image?store=${encodeURIComponent(m.store)}&t=${stamp}`} alt={`Day by day: ${m.store}`} className="w-full rounded-lg" />
        </Panel>
      ))}
    </PageShell>
  )
}
