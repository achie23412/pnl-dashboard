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
import { day, type MoneyLine, type Row, type Supplier, type Tab } from "@/lib/slack-overview-rules"
import { SUP, SUPPLIERS, pct, score, took } from "@/lib/slack-overall"
import { Overall, type Show } from "@/components/SlackOverall"
import type { Overview } from "@/lib/slack-overview"

const CACHE = "slack-overview"
const STALE = 60 * 60_000 // read again by itself after an hour: Slack allows about 50 threads a minute
const usd = (n: number) => `$${n.toFixed(2)}`
// A copy from before the overall view misses what it counts with, and the page broke on it (31 Dec 2026): read again instead
const whole = (o: Overview | null | undefined): o is Overview => !!o?.rows && !!o.wrote && o.rows.every((r) => !!r.first)
type View = "all" | Tab | "money"
const EMPTY: Record<Tab, string> = { none: "Everything has an answer", us: "Nothing waits for us", open: "Nothing is half done", done: "Nothing done in the last 30 days" }
const HELP: Record<View, string> = {
  all: "Both suppliers at a glance: do they answer, what we can do better and what to ask first.",
  none: "We asked, they didn't answer. Longest waiting first.",
  us: "They asked us something and nobody answered yet, or they cancelled an order and our customer isn't refunded.",
  open: "They answered or put an emoji on it (working on it), but Shopify or their bill doesn't show it's done.",
  done: "Shown by Shopify, their bill or their answer. Newest first.",
  money: "Got back = seen on ShipGoods' own bill. USAdrop pays back to its wallet, which only you can see: Wallet → Top Up History. Then press Credit received on Supplier Chats.",
}

export default function SlackOverviewPage() {
  const [data, setData] = useState<Overview | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [ready, setReady] = useState(false)
  const [view, setView] = useState<View>("all")
  const [supplier, setSupplier] = useState("all")
  const [topic, setTopic] = useState("all")
  const [only, setOnly] = useState<{ ids: string[]; label: string } | null>(null) // the exact lines behind a number of the overall view
  const reading = useRef(false)

  const get = useCallback(async (refresh: boolean): Promise<Overview | null> => {
    const r = await fetch(`/api/slack/overview${refresh ? "?refresh=1" : ""}`)
    const j = await r.json().catch(() => ({}))
    if (!r.ok) throw new Error(j.error || `The server answered ${r.status}`)
    if (whole(j.overview)) { setData(j.overview); writeCache(CACHE, j.overview) }
    return j.overview || null
  }, [])
  const refresh = useCallback(async () => {
    if (reading.current) return
    reading.current = true; setBusy(true); setError(null)
    try { await get(true) } catch (e) { setError(e instanceof Error ? e.message : String(e)) } finally { reading.current = false; setBusy(false) }
  }, [get])
  useEffect(() => {
    const kept = readCache<Overview>(CACHE)
    if (whole(kept)) setData(kept)
    get(false).then((o) => { if (!o?.wrote || Date.now() - Date.parse(o.at) > STALE) refresh() }, (e) => setError(e instanceof Error ? e.message : String(e))).finally(() => setReady(true))
  }, [get, refresh])
  useLiveReload(() => (reading.current ? undefined : get(false).catch(() => undefined)))

  const fits = useCallback((r: { supplier: string }) => supplier === "all" || r.supplier === supplier, [supplier])
  const rows = useMemo(() => (data?.rows || []).filter((r) => fits(r) && (topic === "all" || r.topic === topic)), [data, fits, topic])
  const money = useMemo(() => (data?.money || []).filter(fits), [data, fits])
  const count = (t: Tab) => rows.filter((r) => r.tab === t).length
  const n = (t: Tab) => (data?.rows || []).filter((r) => r.tab === t).length
  const list = view === "money" || view === "all" ? [] : rows.filter((r) => r.tab === view && (!only || only.ids.includes(r.id)))
  const go = (v: View) => { setOnly(null); setView(v) }
  const show = (s: Show) => {
    setTopic("all"); setSupplier(s.supplier || "all"); setOnly(s.tab !== "money" && s.ids ? { ids: s.ids, label: s.label || "" } : null); setView(s.tab)
    window.scrollTo({ top: 0 })
  }
  const all = useMemo(() => (data?.wrote ? score(data.rows, Date.parse(data.at)) : null), [data])
  const each = useMemo(() => (data?.wrote ? SUPPLIERS.map((s) => [s, score(data.rows.filter((r) => r.supplier === s), Date.parse(data.at))] as const) : []), [data])
  const t = data?.totals

  return (
    <PageShell
      title="Slack Overview"
      breadcrumb="Slack → Slack Overview"
      description="Everything we asked USAdrop and ShipGoods in Slack in the last 30 days: what has no answer, what they answered, what is really done, and the money they still owe us."
      stats={data ? [
        ...(all ? [
          { label: "Answered or done", value: pct(all.week) == null ? "–" : `${pct(all.week)}%`, sub: `last 7 days${pct(all.before) == null ? "" : ` · ${pct(all.before)}% the week before`}` },
          { label: "Usual reply time", value: all.hours == null ? "–" : took(all.hours), sub: each.map(([s, x]) => `${SUP[s]} ${x.hours == null ? "–" : took(x.hours)}`).join(" · ") },
        ] : []),
        { label: "No answer", value: String(n("none")), color: n("none") ? "#ff453a" : undefined },
        { label: "Waiting for us", value: String(n("us")), color: n("us") ? "#ff9f0a" : undefined },
        { label: "They owe us", value: usd(t!.shipgoods.left + t!.usadrop.left), sub: `ShipGoods ${usd(t!.shipgoods.left)} · USAdrop ${usd(t!.usadrop.left)}` },
      ] : undefined}
      actions={<Button onClick={refresh} disabled={busy} title="Reads Slack, Shopify and the bills again. Posts nothing.">{busy ? "Reading Slack…" : "Refresh"}</Button>}
    >
      {error && <Notice tone="error">Slack Overview couldn&apos;t be read: {error}</Notice>}
      {(data?.warnings || []).map((w) => <Notice key={w} tone="warning">{w}</Notice>)}
      {!data && !error && <Loading>{ready || busy ? "Reading Slack, Shopify and the bills. The first time takes a few minutes…" : "Loading…"}</Loading>}
      {data && (
        <>
          <FilterBar right={<span className="text-[12px]" style={{ color: "var(--text-dim)" }}>Read {new Date(data.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}</span>}>
            <SlidingTabs<View> label="Which messages" value={view} onChange={go} tabs={[
              { value: "all", label: "Overall", title: HELP.all },
              { value: "none", label: "No answer", count: count("none"), title: HELP.none }, { value: "us", label: "Waiting for us", count: count("us"), title: HELP.us },
              { value: "open", label: "Not done yet", count: count("open"), title: HELP.open }, { value: "done", label: "Done", count: count("done"), title: HELP.done },
              { value: "money", label: "Money back", count: money.filter((m) => m.state !== "back").length, title: HELP.money },
            ]} />
            {view !== "all" && <PillSelect label="Supplier" value={supplier} onChange={setSupplier} options={[{ value: "all", label: "all" }, { value: "usadrop", label: "USAdrop" }, { value: "shipgoods", label: "ShipGoods" }]} />}
            {view !== "money" && view !== "all" && <PillSelect label="About" value={topic} onChange={setTopic} options={[{ value: "all", label: "all" }, ...["Orders", "Money", "Prices", "Quality checks", "Questions"].map((x) => ({ value: x, label: x }))]} />}
          </FilterBar>
          {only && view !== "all" && view !== "money" && <div className="mb-3"><Button size="sm" onClick={() => setOnly(null)} title="Show all lines of this tab again">{`Only ${only.label} (${list.length}) ✕`}</Button></div>}
          {view === "all" ? <Overall data={data} onShow={show} /> : <Panel pad={false}>
            {view === "money" ? <MoneyTable lines={money} /> : list.length ? <Messages rows={list} /> : <EmptyState title={EMPTY[view]} />}
          </Panel>}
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
