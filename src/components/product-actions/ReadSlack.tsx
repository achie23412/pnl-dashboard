"use client"
// "Read Slack and reprice" on Product Actions (owner, 23 Dec 2026: "read slack channels to see if we need to change
// products make a button for it. and that product actions updates", "a refresher since I just put the COG invoice so that
// you may need to reprice products"). Reads only: nothing is posted in Slack or changed in Shopify. The fixes it finds are
// in the list below and still need Approve and apply.
import { useEffect, useState } from "react"
import { Button, Notice } from "@/components/ui"
import { FoldLine } from "@/components/Section"
import { clearFetchCache } from "@/lib/fetch-cache"
import type { SlackCheck, SlackRound } from "@/lib/slack-products"

export type ListDiff = { added: number; prices: number; offline: number; gone: number } | null // null = the list didn't load
type PriceStep = { saved: number; unmatched: string[]; last: { file: string; at: string } | null }
const when = (iso: string, time = false) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", ...(time ? { hour: "2-digit", minute: "2-digit" } : {}), timeZone: "Europe/Amsterdam" })
const n = (x: number, one: string, more = `${one}s`) => `${x.toLocaleString("en-GB")} ${x === 1 ? one : more}`
const MAX_ROUNDS = 25 // about 40 s each; the first time reads 30 days of threads

async function post<T>(body: object): Promise<T> {
  const r = await fetch("/api/product-actions/refresh", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` }))
  if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
  return j as T
}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e))

// loading = the list below isn't there yet: what a click adds to it can't be counted then
export function useReadSlack(reload: () => Promise<ListDiff>, loading: boolean) {
  const [owner, setOwner] = useState(false)
  const [readAt, setReadAt] = useState<string | null>(null)
  const [check, setCheck] = useState<SlackCheck[]>([])
  const [busy, setBusy] = useState("")
  const [res, setRes] = useState<{ ok: string; problems: string[] } | null>(null)
  useEffect(() => {
    fetch("/api/product-actions/refresh", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (j) { setOwner(true); setReadAt(j.read_at); setCheck(j.check || []) } }).catch(() => {})
  }, [])

  const run = async () => {
    setRes(null)
    const said: string[] = [], problems: string[] = []
    setBusy("Reading the invoices…")
    try {
      const p = await post<PriceStep>({ step: "prices" })
      said.push(`${p.last ? `Newest invoice ${p.last.file} (${when(p.last.at)})` : "No invoice uploaded yet"}: ${p.saved ? `${n(p.saved, "product")} got a USAdrop price` : "every matched product already had its price"}`)
      if (p.unmatched.length) problems.push(`${n(p.unmatched.length, "invoice line")} not matched to a product: ${p.unmatched.slice(0, 3).join("; ")}${p.unmatched.length > 3 ? "…" : ""}`)
    } catch (e) { problems.push(`Invoices not read: ${why(e)}`) }
    setBusy("Reading Slack…")
    try {
      let messages = 0, chats = 0, left = 0
      const errors = new Set<string>()
      for (let i = 0; i < MAX_ROUNDS; i++) {
        const r = await post<SlackRound>({ step: "slack" })
        messages += r.messages; chats = Math.max(chats, r.chats); left = r.left
        r.errors.forEach((e) => errors.add(e))
        setCheck(r.check)
        setReadAt(new Date().toISOString())
        if (!left) break
        setBusy(`Reading Slack… ${n(left, "thread")} to go`)
        if (r.wait) await new Promise((ok) => setTimeout(ok, r.wait * 1000))
      }
      said.push(`Slack: ${n(messages, "new message")} read in ${n(chats, "chat")}`)
      if (left) problems.push(`Slack: ${n(left, "thread")} not read yet, click again`)
      problems.push(...Array.from(errors).slice(0, 3))
    } catch (e) { problems.push(`Slack not read: ${why(e)}`) }
    setBusy("Updating the list…")
    clearFetchCache() // never an answer that was asked for before this read
    const d = await reload().catch(() => null)
    if (d) said.push(`List: ${d.added ? `${n(d.added, "new fix", "new fixes")}${d.prices || d.offline ? ` (${[d.prices && n(d.prices, "price"), d.offline && `${d.offline} out of stock`].filter(Boolean).join(", ")})` : ""}` : "no new fixes"}${d.gone ? `, ${d.gone} gone` : ""}`)
    else problems.push("The list below didn't load again: reload the page")
    setRes({ ok: said.join(" · "), problems })
    setBusy("")
  }
  const hide = async (key: string) => {
    setCheck((c) => c.filter((x) => x.key !== key))
    try { setCheck((await post<{ check: SlackCheck[] }>({ hide: key })).check) } catch (e) { setRes({ ok: "", problems: [`Not saved: ${why(e)}`] }) }
  }

  return {
    button: owner ? (
      <Button size="sm" disabled={!!busy || loading} onClick={run} title={`Reads every supplier chat and the newest USAdrop invoice, then updates this list. It posts nothing in Slack and changes nothing in Shopify.${readAt ? ` Last read ${when(readAt, true)}.` : ""}`}>
        {busy || "Read Slack and reprice"}
      </Button>
    ) : null,
    below: owner && (res || check.length > 0) ? (
      <div className="mb-4 space-y-2">
        {res?.ok && <Notice tone="success">{res.ok}</Notice>}
        {res && res.problems.length > 0 && <Notice tone="warning">{res.problems.join(" · ")}</Notice>}
        {check.length > 0 && (
          <FoldLine title="Supplier messages to check in Slack" count={check.length}>
            <ul>
              {check.map((c) => (
                <li key={c.key} className="todo-row flex items-center gap-2.5 min-h-[34px] text-[12.5px]">
                  <span className="w-[46px] shrink-0 tabular-nums" style={{ color: "var(--text-dim)" }}>{when(c.at)}</span>
                  <span className="min-w-0 flex-1 truncate" style={{ color: "var(--text)" }} title={`#${c.chat}: "${c.text}" (${c.why})`}>{c.text}</span>
                  <a href={c.link} target="_blank" rel="noopener noreferrer" className="shrink-0 hover:underline" style={{ color: "#64b5ff" }}>Slack ↗</a>
                  <button type="button" className="shrink-0 hover:underline" style={{ color: "#64b5ff" }} title="Checked: take it off this list" onClick={() => hide(c.key)}>Done</button>
                </li>
              ))}
            </ul>
          </FoldLine>
        )}
      </div>
    ) : null,
  }
}
