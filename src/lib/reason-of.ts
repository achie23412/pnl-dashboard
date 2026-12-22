// The reason of a failure in words. A Supabase error is a plain object, so String(error) showed "[object Object]" on the
// Price Ladder (audit, 22 Dec 2026).
export function reasonOf(e: unknown): string {
  const m = (e as { message?: unknown } | null)?.message
  return typeof m === "string" && m ? m : typeof e === "string" && e ? e : "unknown error"
}
