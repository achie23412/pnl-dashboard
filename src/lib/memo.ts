// Short server-side memory cache (Supabase disk IO + egress, 15 Dec 2026). Pages re-read their data every minute
// (src/lib/live.ts), and some reads pull thousands of rows (GMC issues, season keywords). Within one server instance
// the same read is shared for `ttlMs`, and callers that arrive while it is running wait for that one read instead of
// starting their own. Works for results of any size (Next's shared data cache refuses items over 2 MB).
const store = new Map<string, { at: number; value: Promise<unknown> }>()

export function memo<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  const hit = store.get(key)
  if (hit && Date.now() - hit.at < ttlMs) return hit.value as Promise<T>
  const value = load()
  store.set(key, { at: Date.now(), value })
  // A failed read is not kept: the next caller tries again
  value.catch(() => { if (store.get(key)?.value === value) store.delete(key) })
  return value
}

// Drop cached reads whose key starts with `prefix` (after a sync or a save changed the data)
export function forget(prefix: string) {
  store.forEach((_, k) => { if (k.startsWith(prefix)) store.delete(k) })
}
