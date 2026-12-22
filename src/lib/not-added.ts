// Product links that didn't get a listing (audit, 22 Dec 2026: they were skipped and the box was emptied without a word).
export type NotAdded = { url: string; why: string }

// A link whose answer got lost can still have its listing: it is new in the list then, and not "not added".
// jobs = the list read again after the run (null = it couldn't be read), before = the listing ids from before the run.
export function notAdded(failed: NotAdded[], jobs: { id: number; store: string; source_url: string }[] | null, a: { store: string; before: Set<string>; norm: (url: string) => string }): NotAdded[] {
  if (!jobs) return failed
  const now = new Set(jobs.filter((j) => j.store === a.store && !a.before.has(String(j.id))).map((j) => a.norm(j.source_url)))
  return failed.filter((f) => !now.has(a.norm(f.url)))
}

export function notAddedText(failed: NotAdded[]): string {
  if (!failed.length) return ""
  const why = Array.from(new Set(failed.map((f) => f.why.replace(/[.\s]+$/, "")))).slice(0, 2).join("; ")
  return `${failed.length} link${failed.length === 1 ? "" : "s"} not added: ${why}.`
}
