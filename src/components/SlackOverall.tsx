"use client"
// Slack Overview → Overall (owner, 31 Dec 2026: "more like overall view, not each chat … stats, insights, what we can improve,
// suggestions, optimize faster responses"). Every number is counted from the same lines as the tabs and opens exactly those
// lines. Nothing is posted: "Copy" puts one message on the clipboard, a person pastes it in Slack.
import { useMemo, useState } from "react"
import { Badge, Button, EmptyState, Panel, ROW_BORDER, TD, TH } from "@/components/ui"
import { More } from "@/components/Section"
import { day, type Row, type Supplier, type Tab } from "@/lib/slack-overview-rules"
import { ASK_CHAT, WHO, SUP, SUPPLIERS, askFirst, awake, clock, pct, score, subjects, tips, took, verdict, type Cell } from "@/lib/slack-overall"
import { ASK_MAX, askText } from "@/lib/slack-words"
import type { Overview } from "@/lib/slack-overview"

export type Show = { tab: Tab | "money"; ids?: string[]; label?: string; supplier?: Supplier }
const DOT: Record<Row["tone"], string> = { red: "var(--red)", amber: "var(--orange)", green: "var(--green)", grey: "var(--text-dim)" }
const DIM = { color: "var(--text-dim)" }, NUM = `${TD} text-right tabular-nums whitespace-nowrap`
const when = (iso: string) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })
const usd = (n: number) => `$${n.toFixed(2)}`

function Num({ n, onClick, title }: { n: number | string; onClick: () => void; title: string }) {
  return n === 0 ? <span style={DIM}>0</span> : <button type="button" onClick={onClick} title={title} className="hover:underline" style={{ color: "var(--accent)" }}>{n}</button>
}

export function Overall({ data, onShow }: { data: Overview; onShow: (s: Show) => void }) {
  const now = Date.parse(data.at)
  const x = useMemo(() => ({ per: SUPPLIERS.map((s) => ({ s, score: score(data.rows.filter((r) => r.supplier === s), now) })), tips: tips(data.rows, data.money, now), first: askFirst(data.rows, now), subjects: subjects(data.rows, now) }), [data, now])
  if (!data.wrote) return <EmptyState title="Reading Slack for the overall view…" />
  return (
    <>
      <Panel title="How they do" sub="Last 30 days" pad={false}>
        <table className="w-full text-[12.5px] table-tight" style={{ minWidth: 900 }}>
          <thead><tr style={DIM}>
            <th className={`${TH} text-left`}>Supplier</th><th className={`${TH} text-left`}>Now</th><th className={`${TH} text-right`} title="Things we asked that they answered or did, of what we asked">Answered or done</th><th className={`${TH} text-right`} title="From our first message to their first answer, the middle one">Usual reply time</th>
            <th className={`${TH} text-right`} title="They answered with an emoji only">Working on it</th><th className={`${TH} text-right`}>No answer</th><th className={`${TH} text-right`}>Waiting for us</th><th className={`${TH} text-right`}>Not done yet</th><th className={`${TH} text-right`}>Owes us</th><th className={`${TH} text-left`}>Last message</th>
          </tr></thead>
          <tbody>{x.per.map(({ s, score: c }) => {
            const v = verdict(c), open = data.rows.filter((r) => r.supplier === s && r.working).map((r) => r.id)
            return (
              <tr key={s} style={ROW_BORDER}>
                <td className={`${TD} font-medium`}>{SUP[s]}</td>
                <td className={`${TD} whitespace-nowrap`}><Badge tone={v.tone} title={v.over}>{v.label}{pct(v.share) == null ? "" : ` · ${pct(v.share)}%`}</Badge></td>
                <td className={NUM} title={c.quiet ? `${c.quiet} of them done without a word` : undefined}>{c.month.yes} of {c.month.of}</td>
                <td className={NUM} title={c.timed ? `Over ${c.timed} answers` : undefined}>{c.hours == null ? <span style={DIM}>–</span> : took(c.hours)}</td>
                <td className={NUM}><Num n={c.working} title="Show these" onClick={() => onShow({ tab: "open", ids: open, label: "working on it", supplier: s })} /></td>
                <td className={NUM}><Num n={c.none} title="Show these" onClick={() => onShow({ tab: "none", supplier: s })} /></td>
                <td className={NUM}><Num n={c.us} title="Show these" onClick={() => onShow({ tab: "us", supplier: s })} /></td>
                <td className={NUM}><Num n={c.open} title="Show these" onClick={() => onShow({ tab: "open", supplier: s })} /></td>
                <td className={NUM}><Num n={usd(data.totals[s].left)} title="Show the money lines" onClick={() => onShow({ tab: "money", supplier: s })} /></td>
                <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{data.wrote![s].last ? when(data.wrote![s].last!) : "–"}</td>
              </tr>
            )
          })}</tbody>
        </table>
      </Panel>

      <Panel title="What we can do better" icon="trend">
        {x.tips.length ? x.tips.map((t) => (
          <div key={t.id} className="flex items-start gap-3 py-2.5 text-[13px]" style={ROW_BORDER}>
            <span aria-hidden className="mt-[6px] h-2 w-2 shrink-0 rounded-full" style={{ background: DOT[t.tone] }} />
            <div className="min-w-0 flex-1">
              <div className="font-medium">{t.fact}</div>
              <div style={{ color: "var(--text-muted)" }}>{t.todo}</div>
            </div>
            {t.show && <Button size="sm" onClick={() => onShow(t.show!)}>Show</Button>}
          </div>
        )) : <EmptyState title="Nothing stands out" />}
        <More label="How these are found" className="mt-3">
          Counted from the messages of the last 30 days. Asked in the last 24 hours doesn&apos;t count yet. A subject is shown when we asked it 10 times or more and 60% or more got no answer. Faster means the usual time is at least 1.5 times and 2 hours shorter, over 8 answers or more on each side, order messages only. Those limits are the dashboard&apos;s own.
        </More>
      </Panel>

      <AskFirst list={x.first} />

      <Panel title="Per subject" sub="Answered or done, usual reply time, no answer" pad={false}>
        <table className="w-full text-[12.5px] table-tight" style={{ minWidth: 720 }}>
          <thead><tr style={DIM}><th className={`${TH} text-left`}>We asked about</th>{SUPPLIERS.map((s) => <th key={s} className={`${TH} text-left`} style={{ width: "40%" }}>{SUP[s]}</th>)}</tr></thead>
          <tbody>{x.subjects.map((s) => (
            <tr key={s.kind} style={ROW_BORDER}>
              <td className={`${TD} whitespace-nowrap`}>{s.kind}</td>
              {SUPPLIERS.map((k) => <td key={k} className={TD}><SubjectCell c={s.cells[k]} onNone={() => onShow({ tab: "none", ids: s.cells[k].none, label: `${s.kind.toLowerCase()} without an answer`, supplier: k })} /></td>)}
            </tr>
          ))}</tbody>
        </table>
      </Panel>

      <Panel title="When they write" icon="clock" sub="Our time. Brighter = more messages">
        {SUPPLIERS.map((s) => <Hours key={s} s={s} hours={data.wrote![s].hours} />)}
        <div className="flex text-[11px] tabular-nums" style={DIM}>{[0, 6, 12, 18].map((h) => <span key={h} className="flex-1">{clock(h)}</span>)}</div>
      </Panel>
    </>
  )
}

function SubjectCell({ c, onNone }: { c: Cell; onNone: () => void }) {
  const p = pct(c.share)
  if (p == null) return <span style={DIM}>–</span>
  return (
    <div className="flex items-center gap-3 whitespace-nowrap tabular-nums">
      <span aria-hidden className="h-[6px] w-[72px] shrink-0 overflow-hidden rounded-full" style={{ background: "rgba(118,118,128,0.24)" }}><span className="block h-full rounded-full" style={{ width: `${p}%`, background: "var(--accent)" }} /></span>
      <span className="w-[74px]" title={`${p}%`}>{c.share.yes} of {c.share.of}</span>
      <span className="w-[58px]" style={{ color: "var(--text-muted)" }} title={c.timed >= 3 ? `Usual reply time, over ${c.timed} answers` : "Fewer than 3 answers with a time"}>{c.hours == null || c.timed < 3 ? "–" : took(c.hours)}</span>
      {c.none.length > 0 && <button type="button" onClick={onNone} className="hover:underline" style={{ color: "var(--accent)" }} title="Show these">{c.none.length} no answer</button>}
    </div>
  )
}

function Hours({ s, hours }: { s: Supplier; hours: number[] }) {
  const most = Math.max(...hours, 1), all = hours.reduce((a, b) => a + b, 0), a = awake(hours)
  return (
    <div className="mb-3 text-[12.5px]">
      <div className="mb-1.5 flex items-baseline gap-2">{SUP[s]}<span className="tabular-nums" style={{ color: "var(--text-muted)" }} title={a ? `90% of their ${all} messages` : undefined}>{a ? `mostly ${clock(a.from)} to ${clock(a.to)}` : "too few messages"}</span></div>
      <div className="flex gap-[2px]" role="img" aria-label={a ? `${SUP[s]} writes mostly from ${clock(a.from)} to ${clock(a.to)}` : SUP[s]}>
        {hours.map((n, h) => <span key={h} title={`${clock(h)} to ${clock((h + 1) % 24)}: ${n} message${n === 1 ? "" : "s"}`} className="h-6 flex-1 rounded-[3px]" style={{ background: n ? `rgba(10,132,255,${(0.18 + 0.82 * (n / most)).toFixed(2)})` : "rgba(118,118,128,0.16)" }} />)}
      </div>
    </div>
  )
}

function AskFirst({ list }: { list: ReturnType<typeof askFirst> }) {
  const [all, setAll] = useState(false)
  const [copied, setCopied] = useState<Supplier | null>(null)
  const copy = async (s: Supplier) => {
    try { await navigator.clipboard.writeText(askText(list.filter((l) => l.row.supplier === s).map((l) => l.ask), WHO[s])); setCopied(s); setTimeout(() => setCopied(null), 8000) } catch { window.alert("Couldn't copy: the browser didn't allow it") }
  }
  const shown = all ? list : list.slice(0, 8)
  return (
    <Panel title="Ask these first" icon="mail" sub="A customer or our money waits for them" pad={false} right={<div className="flex flex-wrap gap-2">{SUPPLIERS.map((s) => {
      const n = Math.min(ASK_MAX, list.filter((l) => l.row.supplier === s).length)
      return n > 0 && <Button key={s} size="sm" onClick={() => copy(s)} title={`One message for ${WHO[s]} with the ${n} most urgent. Paste it in #${ASK_CHAT[s]} yourself and tag them: their answers per line are read there.`}>{copied === s ? `Copied, paste in #${ASK_CHAT[s]}` : `Copy ${n} for ${SUP[s]}`}</Button>
    })}</div>}>
      {list.length ? (
        <div>
          <table className="w-full text-[12.5px] table-tight" style={{ minWidth: 760 }}>
            <tbody>{shown.map(({ row: r, ask }) => (
              <tr key={r.id} style={ROW_BORDER}>
                <td className={`${TD} whitespace-nowrap`} style={{ color: "var(--text-muted)" }}>{SUP[r.supplier]}</td>
                <td className={TD}><span className="block truncate" style={{ maxWidth: 300 }} title={`In the message: ${ask}`}>{r.url ? <a href={r.url} target="_blank" rel="noreferrer" title="Open this message in Slack" className="hover:underline" style={{ color: "var(--accent)" }}>{r.what}</a> : r.what}</span></td>
                <td className={TD}><span className="block truncate" style={{ maxWidth: 380, color: "var(--text-muted)" }} title={r.fact}>{r.fact}</span></td>
                <td className={NUM} title={r.times > 1 ? `Asked ${r.times} times` : undefined}>{day(r.first.at)}{r.times > 1 ? ` · ${r.times}×` : ""}</td>
              </tr>
            ))}</tbody>
          </table>
          {list.length > 8 && <div className="px-4 py-2.5"><button type="button" onClick={() => setAll(!all)} className="text-[12.5px] hover:underline" style={{ color: "var(--accent)" }}>{all ? "Show less" : `Show all ${list.length}`}</button></div>}
        </div>
      ) : <EmptyState title="Nothing urgent waits for an answer" />}
    </Panel>
  )
}
