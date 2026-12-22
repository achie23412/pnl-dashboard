// The Product Ideas rebuild takes minutes. What someone decided meanwhile (approved, rejected, queued, picked a store)
// must stay, so every write here checks how the idea is NOW in the database, not how it was when the rebuild started
// (audit, 22 Dec 2026). The database comes in as an argument, so npm test can run it with a fake one.
import { NOT_STRONG } from "@/lib/competitor-rules"

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = { from: (table: string) => any }
const CHUNK = 200

async function inChunks(ids: number[], write: (part: number[]) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<number[]> {
  const hit: number[] = []
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data, error } = await write(ids.slice(i, i + CHUNK))
    if (error) throw new Error(error.message)
    for (const r of (data || []) as { id: number }[]) hit.push(r.id)
  }
  return hit
}

// Rejected ideas that come back: only the ones that are still rejected. Returns the ids that really changed.
export const resurfaceIdeas = (db: Db, ids: number[], now: string) =>
  inChunks(ids, (part) => db.from("opportunities").update({ status: "new", updated_at: now }).in("id", part).eq("status", "rejected").select("id"))

// The store an idea fits, only where no store is set yet
export async function fillStores(db: Db, rows: { id: number; store: string }[]): Promise<void> {
  const byStore = new Map<string, number[]>()
  for (const r of rows) byStore.set(r.store, [...(byStore.get(r.store) || []), r.id])
  for (const [store, ids] of Array.from(byStore))
    await inChunks(ids, (part) => db.from("opportunities").update({ target_store: store }).in("id", part).is("target_store", null).select("id"))
}

// Ideas that are kept (someone acted on them) but aren't a strong competitor's bestseller
export const markNotStrong = (db: Db, ids: number[]) =>
  inChunks(ids, (part) => db.from("opportunities").update({ priority: "low", evidence_score: 0, priority_reason: NOT_STRONG }).in("id", part).select("id"))

// Ideas that no longer qualify: only the ones nobody has touched. Returns the ids that were really removed.
export const removeStaleIdeas = (db: Db, ids: number[]) =>
  inChunks(ids, (part) => db.from("opportunities").delete().in("id", part).eq("status", "new").select("id"))
