// A failed database read is not "nothing there" (audit, 22 Dec 2026). The browser database client answers
// { data: null, error } and doesn't throw, so Home and the Daily Report showed €0 for a read that failed.
// Give the reads a page can't do without, by name: the first failed one comes back as one short line, null = all good.
export type ReadResult = { error?: { message: string } | null }

export function failedRead(reads: Record<string, ReadResult>): string | null {
  for (const [name, r] of Object.entries(reads)) if (r.error) return `${name} not read (${r.error.message})`
  return null
}
