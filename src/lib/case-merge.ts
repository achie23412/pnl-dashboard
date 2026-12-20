// Pure helpers for writing a supplier case (slack-cases.ts). No imports, so tests can load it (tests/case-merge.test.mjs).
export type MergeField = { k: string; v: string }

// Three-way merge of a case's field list (audit, 20 Dec 2026). base = the fields as the caller read them, mine = the list
// the caller wants to save, now = the fields in the table right now. What the caller changed wins. A value someone else
// changed in the meantime (the supplier's "Tracking", filled in by a Slack reply a second ago) is kept, and so is a field
// someone else added. A field the caller left out on purpose stays out. Before, the caller's whole list was written back
// and the supplier's answer was gone.
export function mergeFields(base: MergeField[], mine: MergeField[], now: MergeField[]): MergeField[] {
  const val = (l: MergeField[], k: string) => l.find((f) => f.k === k)?.v
  const out = mine.map((f) => {
    const b = val(base, f.k), n = val(now, f.k)
    return b !== undefined && b === f.v && n !== undefined && n !== b ? { k: f.k, v: n } : { k: f.k, v: f.v }
  })
  // Added by someone else: right after the field it follows in the table now
  for (let i = 0; i < now.length; i++) {
    const f = now[i]
    if (val(base, f.k) !== undefined || val(mine, f.k) !== undefined) continue
    const after = i > 0 ? out.findIndex((x) => x.k === now[i - 1].k) : -1
    if (i === 0) out.unshift({ k: f.k, v: f.v })
    else if (after >= 0) out.splice(after + 1, 0, { k: f.k, v: f.v })
    else out.push({ k: f.k, v: f.v })
  }
  return out
}

// The next updated_at: always later than the one read, so two writes in the same millisecond still tell apart
export function nextStamp(prev: string | null | undefined, nowMs = Date.now()): string {
  const p = prev ? Date.parse(prev) : NaN
  return new Date(Number.isFinite(p) ? Math.max(nowMs, p + 1) : nowMs).toISOString()
}
