"use client"
// Team Hub: OnlineJobs.ph Timeproof hours next to Hubstaff, per day. OnlineJobs.ph has no API,
// so the hours come from the worker's Timeproof calendar, copied and pasted here.
import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import { Panel, Badge, Button, Notice, Loading, TH, TD, ROW_BORDER } from "@/components/ui"
import { More } from "@/components/Section"
import { PillSelect } from "@/components/PillSelect"
import { fmtMinutes } from "@/lib/timeproof"
import { useLiveReload } from "@/lib/live"
import { addDays, dayName, payWeekOf, weekName } from "@/lib/pay-week"

interface Data {
  month: string
  from: string
  to: string
  workers: Record<string, { days: Record<string, number>; imported_at: string }>
  hubstaff: { user_id: number; name: string; days: Record<string, number> }[]
  hubstaffError: string | null
}
interface Preview {
  worker: string | null
  month: string | null
  days: { date: string; minutes: number }[]
  ojMonthTotal: number | null
  parsedTotal: number
  warnings: string[]
}

const OJ_WORKERS_URL = "https://v2.onlinejobs.ph/myaccount"
const box = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }
const amsterdamMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date()).slice(0, 7)
const firstName = (s: string) => s.trim().split(/\s+/)[0]?.toLowerCase() || ""
// Whole minutes, rounded down like the tiles (Hubstaff's days come in with seconds)
const hm = (m: number | undefined) => (m == null ? "—" : fmtMinutes(Math.floor(m + 1e-6)))
const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })

export function TimeproofPanel() {
  const [month, setMonth] = useState(amsterdamMonth())
  const [data, setData] = useState<Data | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [worker, setWorker] = useState<string>("")
  const [hsUser, setHsUser] = useState<number | "">("")
  const [showImport, setShowImport] = useState(false)
  const [text, setText] = useState("")
  const [preview, setPreview] = useState<Preview | null>(null)
  const [importName, setImportName] = useState("")
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: "error" | "success" | "warning"; text: string } | null>(null)
  // Owner only: the key the "Timeproof sync" Chrome extension picks up from this page
  const [syncKey, setSyncKey] = useState<string | null>(null)
  useEffect(() => {
    fetch("/api/timeproof/sync", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => setSyncKey(j?.key || null)).catch(() => {})
  }, [])

  const load = useCallback(async (silent = false) => {
    if (!silent) setErr(null)
    try {
      const r = await fetch(`/api/timeproof?month=${month}`, { cache: "no-store" })
      const j = await r.json()
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      setData(j)
    } catch (e) { if (!silent) setErr(e instanceof Error ? e.message : String(e)) }
  }, [month])
  useEffect(() => { setData(null); load() }, [load])
  useLiveReload(() => load(true))

  const workerNames = useMemo(() => Object.keys(data?.workers || {}).sort(), [data])
  const activeWorker = worker && workerNames.includes(worker) ? worker : workerNames[0] || ""
  // Hubstaff member to compare with: picked, or the one with the same first name
  const matched = data?.hubstaff.find((h) => firstName(h.name) === firstName(activeWorker))
  const hs = data?.hubstaff.find((h) => h.user_id === hsUser) || (hsUser === "" ? matched : undefined)

  const rows = useMemo(() => {
    if (!data || !activeWorker) return []
    const out: { date: string; oj?: number; hs?: number }[] = []
    for (let d = new Date(`${data.from}T12:00:00Z`); d.toISOString().slice(0, 10) <= data.to; d.setUTCDate(d.getUTCDate() + 1)) {
      const date = d.toISOString().slice(0, 10)
      out.push({ date, oj: data.workers[activeWorker]?.days[date], hs: hs ? hs.days[date] ?? 0 : undefined })
    }
    return out
  }, [data, activeWorker, hs])
  // Total of a pay week, Saturday to Friday, also the days before the 1st; OnlineJobs.ph only when all its days are in
  const weekTotal = (last: string) => {
    const w = payWeekOf(last)
    const days = Array.from({ length: 7 }, (_, i) => addDays(w.start, i)).filter((d) => d <= last)
    const oj = days.map((d) => data?.workers[activeWorker]?.days[d])
    return { w, done: last === w.end, oj: oj.every((m) => m != null) ? oj.reduce<number>((a, m) => a + (m || 0), 0) : undefined, hs: hs ? days.reduce((a, d) => a + (hs.days[d] || 0), 0) : undefined }
  }
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam" }).format(new Date())
  const totOj = rows.reduce((a, r) => a + (r.oj || 0), 0)
  const totHs = Math.floor(rows.reduce((a, r) => a + (r.hs || 0), 0) + 1e-6)
  const missingDays = rows.filter((r) => r.oj == null).length

  const read = async () => {
    setBusy(true); setMsg(null); setPreview(null)
    const r = await fetch("/api/timeproof", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, month }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || j.error) setMsg({ tone: "error", text: j.error || `HTTP ${r.status}` })
    else { setPreview(j); setImportName(j.worker || activeWorker || "") }
    setBusy(false)
  }
  const save = async () => {
    setBusy(true); setMsg(null)
    const r = await fetch("/api/timeproof", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text, month, worker: importName, save: true }) })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || j.error) setMsg({ tone: "error", text: j.error || `HTTP ${r.status}` })
    else {
      setMsg({ tone: j.warnings?.length ? "warning" : "success", text: `Saved ${j.saved} days for ${j.worker} (${fmtMinutes(j.parsedTotal)} in total).${j.warnings?.length ? ` ${j.warnings.join(" ")}` : ""}` })
      setText(""); setPreview(null); setShowImport(false); setWorker(j.worker)
      if (j.month && j.month !== month) setMonth(j.month); else load()
    }
    setBusy(false)
  }

  const lastSync = Object.values(data?.workers || {}).reduce((a, w) => (w.imported_at > a ? w.imported_at : a), "")
  const syncAgeH = lastSync ? (Date.now() - Date.parse(lastSync)) / 3600000 : null

  const right = (
    <>
      <input type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} className="px-2 py-1 rounded-md text-[11.5px]" style={box} />
      <Button size="sm" variant={showImport ? "secondary" : "primary"} onClick={() => { setShowImport(!showImport); setMsg(null) }}>{showImport ? "Close" : "Import hours"}</Button>
      <a href={OJ_WORKERS_URL} target="_blank" rel="noopener noreferrer" className="text-[11.5px] underline" style={{ color: "#64b5ff" }}>Open OnlineJobs.ph</a>
    </>
  )

  return (
    // Less text (owner, 17 Dec 2026): one short line under the title; how the sync and the paste work sit behind "How it works"
    <Panel title="OnlineJobs.ph Timeproof" sub="Hours from OnlineJobs.ph next to Hubstaff." right={right}>
      {/* The extension reads this to connect itself (Owner only, never shown) */}
      {syncKey && <span hidden data-timeproof-sync-key={syncKey} />}
      {syncKey && (
        <div className="mb-3 text-[11.5px] flex flex-wrap items-center gap-2" style={{ color: "var(--text-muted)" }}>
          <Badge tone={syncAgeH != null && syncAgeH < 30 ? "green" : "amber"}>
            {syncAgeH == null ? "Auto-sync: no hours yet" : syncAgeH < 30 ? `Auto-sync OK · last ${Math.round(syncAgeH)} hours ago` : `Last sync ${Math.round(syncAgeH / 24)} days ago`}
          </Badge>
        </div>
      )}
      {showImport && (
        <div className="mb-3 rounded-lg p-3" style={{ border: "1px solid rgba(255,255,255,0.08)" }}>
          <More label="How to copy the hours" className="mb-2">
            <ol className="list-decimal pl-4 space-y-0.5">
              <li>On OnlineJobs.ph, open <b>My Account → Your Workers → Show Timeproof</b> for the worker and pick the month.</li>
              <li>Press <b>Cmd+A</b>, then <b>Cmd+C</b>, and paste the whole page below. Lines like <code>2026-11-01 08:55</code> work too.</li>
              <li>Click <b>Read paste</b>, check the days, then <b>Save</b>. Saving again replaces the same days.</li>
            </ol>
          </More>
          <textarea value={text} onChange={(e) => { setText(e.target.value); setPreview(null) }} rows={6} placeholder="Paste the Timeproof calendar here" className="w-full px-2 py-1.5 rounded-md text-[12.5px] font-mono" style={box} />
          <div className="flex flex-wrap items-center gap-2 mt-2">
            <Button size="sm" onClick={read} disabled={busy || !text.trim()}>{busy && !preview ? "Reading…" : "Read paste"}</Button>
            {preview && preview.days.length > 0 && (
              <>
                <input value={importName} onChange={(e) => setImportName(e.target.value)} placeholder="Worker name" className="px-2 py-1 rounded-md text-[11.5px]" style={box} />
                <Button size="sm" variant="primary" onClick={save} disabled={busy || !importName.trim()}>{busy ? "Saving…" : `Save ${preview.days.length} days`}</Button>
              </>
            )}
          </div>
          {preview && (
            <div className="mt-2 text-[11.5px]" style={{ color: "var(--text-muted)" }}>
              {preview.days.length > 0 ? (
                <>
                  Read <b>{preview.days.length} days</b>{preview.month ? ` of ${preview.month}` : ""}, total <b>{fmtMinutes(preview.parsedTotal)}</b>
                  {preview.ojMonthTotal != null && <> (OnlineJobs.ph month total {fmtMinutes(preview.ojMonthTotal)} {Math.abs(preview.ojMonthTotal - preview.parsedTotal) <= preview.days.length + 1 ? "✓" : "✗"})</>}.
                  <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 font-mono">
                    {preview.days.map((d) => <span key={d.date}>{d.date.slice(8)}: {fmtMinutes(d.minutes)}</span>)}
                  </div>
                </>
              ) : "No days found."}
              {preview.warnings.length > 0 && <div className="mt-1"><Notice tone="warning">{preview.warnings.join(" ")}</Notice></div>}
            </div>
          )}
        </div>
      )}
      {msg && <div className="mb-2"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
      {err ? <Notice tone="error">{err}</Notice> : !data ? <Loading /> : workerNames.length === 0 ? (
        <div className="text-[12.5px]" style={{ color: "var(--text-muted)" }}>No Timeproof hours saved for {month} yet. Click <b>Import hours</b> to paste them.</div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 mb-2 text-[11.5px]">
            {/* PillSelect, not a native select (STYLE.md: one look for every control) */}
            {workerNames.length > 1 && (
              <PillSelect label="Worker" value={activeWorker} onChange={(v) => { setWorker(v); setHsUser("") }} options={workerNames} />
            )}
            {workerNames.length === 1 && <span style={{ color: "var(--text)" }}>{activeWorker}</span>}
            <span style={{ color: "var(--text-dim)" }}>compared with Hubstaff:</span>
            <PillSelect
              value={hsUser === "" ? "" : String(hsUser)}
              onChange={(v) => setHsUser(v ? Number(v) : "")}
              options={[
                { value: "", label: matched ? matched.name : "No match" },
                ...data.hubstaff.filter((h) => h.user_id !== matched?.user_id).map((h) => ({ value: String(h.user_id), label: h.name })),
              ]}
            />
            <span style={{ color: "var(--text-dim)" }}>Last import {new Date(data.workers[activeWorker].imported_at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}</span>
            {missingDays > 0 && <Badge tone="amber">{missingDays} day{missingDays > 1 ? "s" : ""} not imported</Badge>}
          </div>
          {data.hubstaffError && <div className="mb-2"><Notice tone="warning">Could not read Hubstaff: {data.hubstaffError}</Notice></div>}
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead><tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Day</th>
                <th className={`${TH} text-right`}>OnlineJobs.ph</th>
                <th className={`${TH} text-right`}>Hubstaff</th>
                <th className={`${TH} text-right`}>Difference</th>
              </tr></thead>
              <tbody>
                {rows.map((r) => {
                  const diff = r.oj != null && r.hs != null ? r.oj - Math.floor(r.hs + 1e-6) : null
                  const big = diff != null && Math.abs(diff) > 30
                  // Under every Friday (and under today): the pay week's total
                  const week = payWeekOf(r.date).end === r.date || r.date === today ? weekTotal(r.date) : null
                  return (
                    <Fragment key={r.date}>
                    <tr style={ROW_BORDER}>
                      <td className={TD} style={{ color: "var(--text-muted)" }}>{dayLabel(r.date)}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{hm(r.oj)}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{hs ? hm(r.hs) : "—"}</td>
                      <td className={`${TD} text-right tabular-nums`} style={{ color: big ? "var(--amber, #fbbf24)" : "var(--text-dim)" }}>{diff == null ? "—" : `${diff > 0 ? "+" : diff < 0 ? "−" : ""}${fmtMinutes(Math.abs(diff))}`}</td>
                    </tr>
                    {week && (
                      <tr style={{ ...ROW_BORDER, background: "rgba(100,181,255,0.06)" }}>
                        <td className={`${TD} font-semibold`} style={{ color: "var(--text)" }}>{week.done ? `${weekName(week.w)}, pay ${dayName(week.w.payDay)}` : `Since ${dayName(week.w.start)}, pay ${dayName(week.w.payDay)}`}</td>
                        <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: "var(--text)" }}>{hm(week.oj)}</td>
                        <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: "var(--text)" }}>{hm(week.hs)}</td>
                        <td className={TD} />
                      </tr>
                    )}
                    </Fragment>
                  )
                })}
                <tr style={{ borderTop: "1px solid rgba(255,255,255,0.12)" }}>
                  <td className={`${TD} font-semibold`} style={{ color: "var(--text)" }}>Total</td>
                  <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: "var(--text)" }}>{fmtMinutes(totOj)}</td>
                  <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: "var(--text)" }}>{hs ? fmtMinutes(totHs) : "—"}</td>
                  <td className={`${TD} text-right tabular-nums font-semibold`} style={{ color: "var(--text)" }}>{hs ? `${totOj - totHs > 0 ? "+" : totOj - totHs < 0 ? "−" : ""}${fmtMinutes(Math.abs(totOj - totHs))}` : "—"}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </>
      )}
      <More className="mt-2">
        <div>A Claude task in your Chrome syncs the hours every day at 08:00 (stay signed in to OnlineJobs.ph). Pasting still works as a backup.</div>
        {syncKey && (
          <div>
            Daily sync at 08:00: a Claude task opens each worker&apos;s Timeproof in your Chrome. It needs: Mac on, Claude app open, signed in to OnlineJobs.ph. Other option: the <b>Timeproof sync</b> extension (<a className="underline" href="/timeproof-sync-extension.zip" download>download</a>).
          </div>
        )}
        <div>OnlineJobs.ph shows days in your timezone; Hubstaff uses the worker&apos;s, so hours can shift to the day before or after. Compare the totals. Differences over 30 minutes are amber.</div>
      </More>
    </Panel>
  )
}
