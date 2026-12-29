"use client"
// Slack Overview (owner, 29 Dec 2026): what we asked USAdrop and ShipGoods in Slack, who answered, what is really done
// (Shopify, their bills) and which money came back. Reads only: answering goes in Slack or on Supplier Chats.
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { SlidingTabs } from "@/components/motion"
import { readCache, writeCache } from "@/lib/cached-state"
import { useLiveReload } from "@/lib/live"
import { day, type MoneyLine, type Row, type Tab } from "@/lib/slack-overview-rules"
import type { Overview } from "@/lib/slack-overview"

const CACHE = "slack-overview"
const STALE = 60 * 60_000 // read again by itself after an hour: Slack allows about 50 threads a minute
const SUP = { usadrop: "USAdrop", shipgoods: "ShipGoods" }
const usd = (n: number) => `$${n.toFixed(2)}`
type View = Tab | "money"
const EMPTY: Record<Tab, string> = { none: "Everything has an answer", us: "Nothing waits for us", open: "Nothing is half done", done: "Nothing done in the last 30 days" }
const HELP: Record<View, string> = {
  none: "We asked, they didn't answer. Longest waiting first.",
  us: "They asked us something and nobody answered yet, or they cancelled an order and our customer isn't refunded.",
  open: "They answered or put 👀 on it (working on it), but Shopify or their bill doesn't show it's done.",
  done: "Shown by Shopify, their bill or their answer. Newest first.",
  money: "Got back = seen on ShipGoods' own bill. USAdrop pays back to its wallet, which only you can see: Wallet → Top Up History. Then press Credit received on Supplier Chats.",
}

export default function SlackOverviewPage() {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [view, setView] = useState<View>("none")
  const [supplier, setSupplier] = useState("all")
  const [topic, setTopic] = useState("all")
  const reading = useRef(false)

  const get = useCallback(async (refresh: boolean): Promise<Overview | null> => {
    const r = await fetch(`/api/slack/overview${refresh ? "?refresh=1" : ""}`)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error || `The server answered ${r.status}`)
    if (j.overview) { setData(j.overview); writeCache(CACHE, j.overview) }
    return j.overview || null
  }, [])
  const refresh = useCallback(async () => {
    if (reading.current) return
    reading.current = true; setBusy(true); setError(null)
    try { await get(true) } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { reading.current = false; setBusy(false) }
  }, [get])
  useEffect(() => {
    const kept = readCache<Overview>(CACHE)
    if (kept?.rows) setData(kept)
    get(false).then((o) => { if (!o || Date.now() - Date.parse(o.at) > STALE) refresh() }, (e) => setError(e instanceof Error ? e.message : String(e))).finally(() => setReady(true))
  }, [get, refresh])
  useLiveReload(() => (reading.current ? undefined : get(false).catch(() => undefined)))

  const fits = useCallback((r: { supplier: string }) => supplier === "all" || r.supplier === supplier, [supplier])
  const rows = useMemo(() => (data?.rows || []).filter((r) => fits(r) && (topic === "all" || r.topic === topic)), [data, fits, topic])
  const money = useMemo(() => (data?.money || []).filter(fits), [data, fits])
  const count = (t: Tab) => rows.filter((r) => r.tab === t).length
  const n = (t: Tab) => (data?.rows || []).filter((r) => r.tab === t).length
  const list = view === "money" ? [] : rows.filter((r) => r.tab === view)
  const t = data?.totals

  return (
    <PageShell
      title="Slack Overview"
      breadcrumb="Slack → Slack Overview"
      description="Everything we asked USAdrop and ShipGoods in Slack in the last 30 days: what has no answer, what they answered, what is really done, and the money they still owe us."
      stats={data ? [
        { label: "No answer", value: String(n("none")), color: n("none") ? "#ff453a" : undefined },
        { label: "Waiting for us", value: String(n("us")), color: n("us") ? "#ff9f0a" : undefined },
        { label: "Not done yet", value: String(n("open")) },
        { label: "ShipGoods owes", value: usd(t!.shipgoods.left), sub: `${usd(t!.shipgoods.back)} came back` },
        { label: "USAdrop owes", value: usd(t!.usadrop.left), sub: t!.usadrop.back ? `${usd(t!.usadrop.back)} came back` : "wallet not readable" },
      ] : undefined}
      actions={<Button onClick={refresh} disabled={busy} title="Reads Slack, Shopify and the bills again. Posts nothing.">{busy ? "Reading Slack…" : "Refresh"}</Button>}
    >
      {error && <Notice tone="error">Slack Overview couldn&apos;t be read: {error}</Notice>}
      {(data?.warnings || []).map((w) => <Notice key={w} tone="warning">{w}</Notice>)}
      {!data && !error && <Loading>{ready || busy ? "Reading Slack, Shopify and the bills. The first time takes a few minutes…" : "Loading…"}</Loading>}
      {data && (
        <>
          <FilterBar right={<span className="text-[12px]" style={{ color: "var(--text-dim)" }}>Read {new Date(data.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}</span>}>
            <SlidingTabs<View> label="Which messages" value={view} onChange={setView} tabs={[
              { value: "none", label: "No answer", count: count("none"), title: HELP.none }, { value: "us", label: "Waiting for us", count: count("us"), title: HELP.us },
              { value: "open", label: "Not done yet", count: count("open"), title: HELP.open }, { value: "done", label: "Done", count: count("done"), title: HELP.done },
              { value: "money", label: "Money back", count: money.filter((m) => m.state !== "back").length, title: HELP.money },
            ]} />
            <PillSelect label="Supplier" value={supplier} onChange={setSupplier} options={[{ value: "all", label: "all" }, { value: "usadrop", label: "USAdrop" }, { value: "shipgoods", label: "ShipGoods" }]} />
            {view !== "money" && <PillSelect label="About" value={topic} onChange={setTopic} options={[{ value: "all", label: "all" }, ...["Orders", "Money", "Prices", "Quality checks", "Questions"].map((x) => ({ value: x, label: x }))]} />}
          </FilterBar>
          <Panel pad={false}>
            {view === "money" ? <MoneyTable lines={money} /> : list.length ? <Messages rows={list} /> : <EmptyState title={EMPTY[view]} />}
          </Panel>
        </>
      )}
    </PageShell>
  )
}

const CUT = "block truncate"
// The chat's name opens the message itself in Slack
function Chat({ url, children }: { url: string | null; children: string }) {
  return url ? <a href={url} target="_blank" rel="noreferrer" title="Open this message in Slack" className="hover:underline" style={{ color: "var(--accent)" }}>{children}</a> : <span title="Not posted in Slack">{children}</span>
}

function Messages({ rows }: { rows: Row[] }) {
  return (
    <table className="w-full text-[12.5px] table-tight" style={{ minWidth: 980 }}>
      <thead><tr style={{ color: "var(--text-dim)" }}>
        <th className={`${TH} text-left`}>What we asked</th><th className={`${TH} text-left`}>Chat</th><th className={`${TH} text-left`}>Asked</th>
        <th className={`${TH} text-left`}>Their answer</th><th className={`${TH} text-left`}>What&apos;s true</th><th className={`${TH} text-left`}>Status</th>
      </tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} style={ROW_BORDER}>
            <td className={TD}><span className={CUT} style={{ maxWidth: 240 }} title={r.full}>{r.what}</span></td>
            <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-muted)" }}><Chat url={r.url}>{r.channel ? `#${r.channel}` : SUP[r.supplier]}</Chat></td>
            <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-muted)" }} title={`${r.by}${r.times > 1 ? `, asked ${r.times} times` : ""}`}>{day(r.at)}{r.times > 1 ? ` · ${r.times}×` : ""}</td>
            <td className={TD}>{r.said ? <span className={CUT} style={{ maxWidth: 210 }} title={`${r.said.who}, ${day(r.said.at)}: ${r.said.text}`}>{day(r.said.at)}: {r.said.text}</span> : <span style={{ color: "var(--text-dim)" }}>–</span>}</td>
            <td className={TD}><span className={CUT} style={{ maxWidth: 230 }} title={r.fact}>{r.fact}</span></td>
            <td className={`${TD} whitespace-nowrap`}><Badge tone={r.tone}>{r.label}</Badge></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}

function MoneyTable({ lines }: { lines: MoneyLine[] }) {
  if (!lines.length) return <EmptyState title="No money asked back" />
  return (
    <table className="w-full text-[12.5px] table-tight" style={{ minWidth: 900 }}>
      <thead><tr style={{ color: "var(--text-dim)" }}>
        <th className={`${TH} text-left`}>For what</th><th className={`${TH} text-left`}>Supplier</th><th className={`${TH} text-left`}>Asked in</th><th className={`${TH} text-right`}>Asked back</th>
        <th className={`${TH} text-right`}>Got back</th><th className={`${TH} text-left`}>They said</th><th className={`${TH} text-left`}>Status</th>
      </tr></thead>
      <tbody>
        {lines.map((m) => (
          <tr key={m.id} style={ROW_BORDER}>
            <td className={TD}><span className={CUT} style={{ maxWidth: 300 }} title={m.what}>{m.what}</span></td>
            <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{SUP[m.supplier]}</td>
            <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-muted)" }}><Chat url={m.url}>{m.group}</Chat></td>
            <td className={`${TD} text-right tabular-nums`}>{m.asked != null ? usd(m.asked) : <span title={m.state === "back" ? "No amount asked in a money message" : "Not on a bill we can read, so the amount isn't known"} style={{ color: "var(--text-dim)" }}>–</span>}</td>
            <td className={`${TD} text-right tabular-nums`}>{usd(m.back)}</td>
            <td className={TD}>{m.said ? <span className={CUT} style={{ maxWidth: 230 }} title={m.said}>{m.said}</span> : <span style={{ color: "var(--text-dim)" }}>–</span>}</td>
            <td className={`${TD} whitespace-nowrap`}><Badge tone={m.tone}>{m.label}</Badge></td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
