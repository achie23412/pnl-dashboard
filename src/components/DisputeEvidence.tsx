"use client"
// Evidence pack for one chargeback: what Shopify proves (payment checks, delivery, customer history),
// the customer's CommsLayer emails, the response in the dispute-response format (or written by Claude),
// the files to upload, a win chance, and "Save to Shopify", which fills the evidence form without submitting.
import { useState } from "react"
import { safeHref } from "@/lib/safe-href"
import { Badge, Button, Notice } from "@/components/ui"
import type { EvidencePack } from "@/lib/dispute-evidence"

const FIELD_LABELS: { key: "uncategorizedText" | "accessActivityLog" | "refundRefusalExplanation" | "refundPolicyDisclosure"; label: string; rows: number }[] = [
  { key: "uncategorizedText", label: "Main response text: summary → timeline → evidence → conclusion", rows: 22 },
  { key: "accessActivityLog", label: "Activity log (order, payment, shipping scans)", rows: 7 },
  { key: "refundRefusalExplanation", label: "Why no refund was given", rows: 2 },
  { key: "refundPolicyDisclosure", label: "Refund policy disclosure", rows: 2 },
]
const box = { background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }

export function DisputeEvidence({ store, disputeId }: { store: string; disputeId: string }) {
  const [pack, setPack] = useState<EvidencePack | null>(null)
  const [fields, setFields] = useState<EvidencePack["fields"] | null>(null)
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ tone: "error" | "success" | "info"; text: string } | null>(null)
  const [files, setFiles] = useState<string[]>([])
  const [win, setWin] = useState<EvidencePack["winChance"] | null>(null)
  const [writing, setWriting] = useState(false)

  const build = async () => {
    setBusy(true); setMsg(null)
    try {
      const r = await fetch(`/api/disputes/evidence?store=${encodeURIComponent(store)}&id=${encodeURIComponent(disputeId)}`, { cache: "no-store" })
      const j = await r.json()
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      setPack(j); setFields(j.fields); setFiles(j.filesNeeded || []); setWin(j.winChance || null)
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setBusy(false)
  }
  const save = async () => {
    if (!pack || !fields) return
    setBusy(true); setMsg(null)
    const r = await fetch("/api/disputes/evidence", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store, id: pack.disputeId, fields }) })
    const j = await r.json().catch(() => ({}))
    setMsg(j.ok ? { tone: "success", text: "Saved in Shopify's evidence form. Next: 1. Open the order in Shopify. 2. Check the text. 3. Click Submit response before the deadline." } : { tone: "error", text: j.error || `HTTP ${r.status}` })
    setBusy(false)
  }
  const writeWithClaude = async () => {
    if (!pack || !fields) return
    if (/\S/.test(fields.uncategorizedText) && !confirm("Claude will rewrite the response text from the facts above. Your edits in that box will be lost. Continue?")) return
    setWriting(true); setMsg(null)
    try {
      const r = await fetch("/api/disputes/write", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pack: { ...pack, fields } }) })
      const j = await r.json()
      if (!r.ok || j.error) throw new Error(j.error || `HTTP ${r.status}`)
      setFields({ ...fields, uncategorizedText: j.text })
      if (j.files?.length) setFiles(j.files)
      if (j.winChance) setWin(j.winChance)
      setMsg({ tone: "info", text: "Claude wrote the response from the facts in the pack. Read it, fill in any [CS: …] line, then save." })
    } catch (e) { setMsg({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setWriting(false)
  }
  const copyFiles = () => {
    navigator.clipboard?.writeText(files.map((f) => `- ${f}`).join("\n"))
    setMsg({ tone: "info", text: "File list copied." })
  }
  const copyAll = () => {
    if (!fields) return
    navigator.clipboard?.writeText(FIELD_LABELS.map((f) => `${f.label}\n${fields[f.key]}`).join("\n\n"))
    setMsg({ tone: "info", text: "Copied. Paste it into the evidence fields in Shopify." })
  }

  if (!pack || !fields) return (
    <div className="mb-2">
      <Button size="sm" variant="primary" onClick={build} disabled={busy}>{busy ? "Collecting evidence…" : "Build evidence pack"}</Button>
      <span className="ml-2 text-[11.5px]" style={{ color: "var(--text-dim)" }}>Gets payment checks, addresses, tracking, delivery scans and customer history from Shopify. Then it writes the reply to the dispute.</span>
      {msg && <div className="mt-2"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
    </div>
  )

  const placeholders = Object.values(fields).filter((v) => typeof v === "string" && v.includes("[CS:")).length
  return (
    <div className="mb-3 rounded-lg p-3" style={{ border: "1px solid rgba(255,255,255,0.08)" }}>
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <span className="font-semibold" style={{ color: "var(--text)" }}>Evidence pack</span>
        {win && <Badge tone={win === "High" ? "green" : win === "Medium" ? "amber" : "red"}>Win chance: {win}</Badge>}
        {pack.reason && <span className="text-[11.5px]">Reason: {pack.reason.replace(/_/g, " ").toLowerCase()}</span>}
        {pack.shopifyEvidence?.submitted && <Badge tone="blue">Already submitted in Shopify</Badge>}
      </div>
      {!pack.open && <Notice tone="info">This dispute is {String(pack.status || "closed").replace(/_/g, " ").toLowerCase()}, so you can no longer send evidence. The pack is shown only so you can look at it.</Notice>}
      {pack.missing.length > 0 && <Notice tone="warning">Could not read: {pack.missing.join("; ")}.</Notice>}

      <div className="grid sm:grid-cols-2 gap-x-4 gap-y-1 my-2">
        {pack.checks.map((c) => (
          <div key={c.label} className="flex gap-1.5 text-[12.5px]">
            <span style={{ color: c.ok === true ? "var(--green)" : c.ok === false ? "var(--red)" : "var(--text-dim)" }}>{c.ok === true ? "✓" : c.ok === false ? "✗" : "–"}</span>
            <span><span style={{ color: "var(--text)" }}>{c.label}:</span> {c.detail}</span>
          </div>
        ))}
      </div>

      {pack.comms.found ? (
        <details className="mb-2 text-[12.5px]">
          <summary className="cursor-pointer" style={{ color: "var(--text)" }}>Customer emails in CommsLayer ({pack.comms.threads.reduce((a, t) => a + t.messages.length, 0)} messages)</summary>
          {pack.comms.threads.map((t) => (
            <div key={t.url} className="mt-1.5 pl-2" style={{ borderLeft: "2px solid rgba(255,255,255,0.08)" }}>
              <a href={safeHref(t.url)} target="_blank" rel="noreferrer" className="underline text-[11.5px]" style={{ color: "#64b5ff" }}>{t.subject || "Conversation"} · {t.createdAt.slice(0, 10)}</a>
              {t.messages.map((m, i) => (
                <div key={i} className="text-[11.5px] mt-0.5"><span style={{ color: m.from === "customer" ? "#fbbf24" : "var(--text-dim)" }}>{m.at.slice(0, 10)} {m.from === "customer" ? "customer" : "us"}:</span> {m.text}</div>
              ))}
            </div>
          ))}
        </details>
      ) : pack.comms.note ? <div className="text-[11.5px] mb-2" style={{ color: "var(--text-dim)" }}>Customer emails: {pack.comms.note}</div> : null}

      <div className="flex flex-wrap items-center gap-2 mb-2">
        <Button size="sm" variant="primary" onClick={writeWithClaude} disabled={busy || writing}>{writing ? "Claude is writing…" : "Write response with Claude"}</Button>
        <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>Uses only the facts above. Anything missing stays as a [CS: …] line.</span>
      </div>

      {FIELD_LABELS.map((f) => (
        <label key={f.key} className="block mb-2">
          <span className="block text-[11.5px] mb-0.5" style={{ color: "var(--text-dim)" }}>{f.label}</span>
          <textarea value={fields[f.key]} rows={f.rows} onChange={(e) => setFields({ ...fields, [f.key]: e.target.value })} className="w-full px-2 py-1.5 rounded-md text-[12.5px] font-mono" style={box} />
        </label>
      ))}
      {files.length > 0 && (
        <div className="mb-2 text-[12.5px]">
          <div className="flex items-center gap-2 mb-0.5">
            <span style={{ color: "var(--text)" }}>Evidence files to upload in Shopify</span>
            <Button size="sm" variant="ghost" onClick={copyFiles}>Copy list</Button>
          </div>
          <ul className="list-disc pl-5 space-y-0.5" style={{ color: "var(--text-muted)" }}>{files.map((f) => <li key={f}>{f}</li>)}</ul>
          <div className="text-[11.5px] mt-1" style={{ color: "var(--text-dim)" }}>Files can only be added in Shopify admin, on the dispute.</div>
        </div>
      )}
      {placeholders > 0 && <Notice tone="warning">{placeholders} field{placeholders > 1 ? "s" : ""} still contain a [CS: …] line. Fill it in with what really happened, or delete it, before saving.</Notice>}
      <div className="flex flex-wrap items-center gap-2 mt-2">
        {pack.canSave && <Button size="sm" variant="primary" onClick={save} disabled={busy || placeholders > 0}>{busy ? "Saving…" : "Save to Shopify (does not submit)"}</Button>}
        <Button size="sm" onClick={copyAll}>Copy texts</Button>
        <Button size="sm" variant="ghost" onClick={build} disabled={busy}>Build again</Button>
        {pack.adminDisputeUrl && <a href={pack.adminDisputeUrl} target="_blank" rel="noreferrer" className="underline text-[11.5px]" style={{ color: "#64b5ff" }}>Open order in Shopify to submit</a>}
        {pack.open && !pack.shopifyEvidence && <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>Could not read Shopify&apos;s evidence form for this dispute (see the note above). Copy the texts into Shopify yourself.</span>}
      </div>
      {msg && <div className="mt-2"><Notice tone={msg.tone}>{msg.text}</Notice></div>}
    </div>
  )
}
