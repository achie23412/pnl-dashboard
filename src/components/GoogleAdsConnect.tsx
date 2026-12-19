"use client"
// Store Settings card: connect the Google Ads accounts so ad spend comes live from Google instead of
// Windsor's once-a-day copy. Read-only access; the dashboard never changes anything in Google Ads.
import { useEffect, useState } from "react"
import { Panel, Badge, Notice } from "@/components/ui"

type Status = { client: boolean; connected: boolean; connected_at: string | null; test: { account: string; spend: number }[] | null; error: string | null }

const RESULT: Record<string, { tone: "success" | "error"; text: string }> = {
  connected: { tone: "success", text: "Google Ads connected. Spend now comes straight from Google at every refresh." },
  declined: { tone: "error", text: "Google access was not given." },
  expired: { tone: "error", text: "The connect link expired. Click Connect Google Ads again." },
  failed: { tone: "error", text: "Google did not give access. Check the OAuth client's redirect URI and try again." },
  save_failed: { tone: "error", text: "Could not save the connection. Run supabase/google-ads-auth.sql once in Supabase." },
  not_owner: { tone: "error", text: "Only the Owner login can connect Google Ads." },
}

export function GoogleAdsConnect() {
  const [st, setSt] = useState<Status | null>(null)
  const [result, setResult] = useState<string | null>(null)

  useEffect(() => {
    setResult(new URLSearchParams(window.location.search).get("google_ads"))
    fetch("/api/google-ads/status", { cache: "no-store" })
      .then((r) => r.json())
      .then((j) => !j.error && setSt(j))
      .catch(() => {})
  }, [])

  if (!st) return null
  const r = result ? RESULT[result] : null
  return (
    <div className="mb-4">
    <Panel
      title="Google Ads: live ad spend"
      sub="Read-only. The dashboard only reads spend, clicks and impressions. It never changes campaigns, budgets or products."
      right={st.connected ? <Badge tone="green">Connected</Badge> : <Badge tone="grey">Not connected (using Windsor)</Badge>}
    >
      {r && <Notice tone={r.tone}>{r.text}</Notice>}
      {!st.client ? (
        <p className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>
          Add <code>GOOGLE_ADS_CLIENT_ID</code> and <code>GOOGLE_ADS_CLIENT_SECRET</code> in Vercel (OAuth &quot;Web application&quot; client in the Google Cloud project that has the Google Ads API on). Then redeploy and come back here.
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <a
            href="/api/google-ads/connect"
            className="px-3 py-1.5 rounded-lg text-[12.5px] font-semibold"
            style={{ background: "rgba(10,132,255,0.9)", color: "#fff" }}
          >
            {st.connected ? "Reconnect Google Ads" : "Connect Google Ads"}
          </a>
          {st.connected_at && (
            <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
              Connected {new Date(st.connected_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}
            </span>
          )}
        </div>
      )}
      {st.error && <p className="text-[12.5px] mt-2" style={{ color: "var(--red)" }}>Google Ads API: {st.error}. Until this works, the data comes from Windsor.</p>}
      {st.test && (
        <p className="text-[12.5px] mt-2" style={{ color: "var(--text-muted)" }}>
          Live from Google today: {st.test.length ? st.test.map((t) => `${t.account} ${t.spend.toFixed(2)}`).join(" · ") : "no spend yet"}
        </p>
      )}
    </Panel>
    </div>
  )
}
