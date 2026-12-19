"use client"
// Store Settings card: connect the TikTok ad accounts so TikTok spend comes live from TikTok instead
// of Windsor. Read-only access; the dashboard never changes anything in TikTok.
import { useEffect, useState } from "react"
import { Panel, Badge, Notice } from "@/components/ui"

type Status = { client: boolean; connected: boolean; accounts?: string[]; connected_at: string | null; test: { account: string; spend: number }[] | null; error: string | null }

const RESULT: Record<string, { tone: "success" | "error"; text: string }> = {
  connected: { tone: "success", text: "TikTok connected. Spend now comes straight from TikTok at every refresh." },
  declined: { tone: "error", text: "TikTok access was not given." },
  expired: { tone: "error", text: "The connect link expired. Click Connect TikTok Ads again." },
  failed: { tone: "error", text: "TikTok did not give access. Check the app's redirect URL and try again." },
  save_failed: { tone: "error", text: "Could not save the connection. Run supabase/google-ads-auth.sql once in Supabase." },
  not_owner: { tone: "error", text: "Only the Owner login can connect TikTok Ads." },
}

export function TikTokConnect() {
  const [st, setSt] = useState<Status | null>(null)
  const [result, setResult] = useState<string | null>(null)

  useEffect(() => {
    setResult(new URLSearchParams(window.location.search).get("tiktok"))
    fetch("/api/tiktok/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => !j.error && setSt(j))
      .catch(() => {})
  }, [])

  if (!st) return null
  const r = result ? RESULT[result] : null
  return (
    <div className="mb-4">
    <Panel
      title="TikTok Ads: live ad spend"
      sub="Read-only. The dashboard only reads spend, clicks and impressions. It never changes campaigns, budgets or ads."
      right={st.connected ? <Badge tone="green">Connected</Badge> : <Badge tone="grey">Not connected (using Windsor)</Badge>}
    >
      {r && <Notice tone={r.tone}>{r.text}</Notice>}
      {!st.client ? (
        <p className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          Add <code>TIKTOK_APP_ID</code> and <code>TIKTOK_APP_SECRET</code> in Vercel (from your app on business-api.tiktok.com, redirect URL <code>/api/tiktok/callback</code>). Then redeploy and come back here.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <a
            href="/api/tiktok/connect"
            className="px-3 py-1.5 rounded-lg text-[12.5px] font-semibold"
            style={{ background: "rgba(10,132,255,0.9)", color: "#fff" }}
          >
            {st.connected ? "Reconnect TikTok Ads" : "Connect TikTok Ads"}
          </a>
          {st.connected_at && (
            <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
              Connected {new Date(st.connected_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
        </div>
      )}
      {st.error && <p className="text-[12.5px] mt-2" style={{ color: "var(--red)" }}>TikTok API: {st.error}. Until this works, the data comes from Windsor.</p>}
      {st.test && (
        <p className="text-[12.5px] mt-2" style={{ color: "var(--text-muted)" }}>
          Live from TikTok today: {st.test.length ? st.test.map((t) => `${t.account} ${t.spend.toFixed(2)}`).join(" · ") : "no spend yet"}
        </p>
      )}
    </Panel>
    </div>
  )
}
