// Feed watch (server only): every hour, read every Shopify product (status, title, prices, main photo)
// and compare with the last known state (feed_snapshot).
// 1. A change nobody logged in the dashboard (made in Shopify admin, Kopy, an app…) is logged in
//    feed_changes as "Shopify (outside dashboard)", so it counts toward the Google stores' 15% daily target (20% max)
//    feed limit and every recommendation sees the room that's really left.
// 2. The product status (active / draft / archived) is the fact the alerts use: a product that is
//    drafted closes its alerts by itself and never comes back as open.
import { SHOPIFY_STORES } from "@/lib/constants"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { inFeedLog } from "@/lib/product-match"
import { shopify, isGoogleStore, amsterdamDay, OUTSIDE_BY, type ChangeKind } from "@/lib/gmc-health"

type Snap = { store: string; product_id: string; status: string; title: string | null; price_sig: string | null; image: string | null; status_changed_at: string | null }
// Off the feed = draft or archived. Active and unlisted products can still be in Google Shopping.
export const isOff = (status: string) => status === "draft" || status === "archived"
export type ShopProduct = { id: number; status: string; title: string; updated_at?: string; variants?: { price: string }[]; image?: { src: string } | null }

const priceSig = (p: ShopProduct) => (p.variants || []).map((v) => Number(v.price).toFixed(2)).sort().join(",")

async function allProducts(store: string): Promise<ShopProduct[]> {
  const out: ShopProduct[] = []
  let since = 0
  for (let i = 0; i < 40; i++) {
    const j = await shopify<{ products?: ShopProduct[] }>(store, `products.json?limit=250&since_id=${since}&fields=id,status,title,updated_at,variants,image`)
    const list = j.products || []
    out.push(...list)
    if (list.length < 250) break
    since = list[list.length - 1].id
  }
  return out
}

// The hourly check started on 9 Dec 2026 at 17:15 (Amsterdam). Products changed in Shopify earlier that
// day were already in the first snapshot, so the diff can't see them: count those once from Shopify's
// "last updated" time. Works only for that day (a change after the start is found by the diff).
const WATCH_START = "2026-12-09T16:15:00Z"
const amsterdamMidnightUtc = (day: string) => {
  const noon = new Date(`${day}T12:00:00Z`)
  const offH = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Amsterdam", hour: "2-digit", hour12: false }).format(noon)) - 12
  return new Date(Date.parse(`${day}T00:00:00Z`) - offH * 3600000).toISOString()
}

type Found = { product_id: string; title: string; kind: ChangeKind; old_value: string | null; new_value: string | null }

// One product against its last known state: the new snapshot row and the feed changes it shows
function diffProduct(store: string, o: Snap | undefined, p: ShopProduct, now: string, seeded: boolean): { cur: Snap; found: Found[] } {
  const id = String(p.id)
  const found: Found[] = []
  const cur: Snap = { store, product_id: id, status: p.status, title: p.title, price_sig: priceSig(p), image: p.image?.src || null, status_changed_at: o?.status_changed_at || null }
  if (o && o.status !== cur.status) cur.status_changed_at = now
  if (!o || seeded) {
    // A product new since the last check that is live = published into the feed
    if (!seeded && !o && !isOff(p.status)) found.push({ product_id: id, title: p.title, kind: "publish", old_value: null, new_value: "active" })
    return { cur, found }
  }
  const live = !isOff(o.status) || !isOff(cur.status) // only changes to live products touch the feed
  if (isOff(o.status) !== isOff(cur.status)) found.push({ product_id: id, title: p.title, kind: isOff(cur.status) ? "draft" : "publish", old_value: o.status, new_value: cur.status })
  if (!live) return { cur, found }
  if ((o.title || "") !== (cur.title || "")) found.push({ product_id: id, title: p.title, kind: "title", old_value: o.title, new_value: cur.title })
  if ((o.price_sig || "") !== (cur.price_sig || "")) found.push({ product_id: id, title: p.title, kind: "price", old_value: o.price_sig, new_value: cur.price_sig })
  if ((o.image || "") !== (cur.image || "")) found.push({ product_id: id, title: p.title, kind: "image", old_value: o.image, new_value: cur.image })
  return { cur, found }
}

// Log the changes the dashboard didn't log itself (its own applied changes from the last 36 hours are skipped, a price only
// when it's the same price or the same day; one the read-back found was never in Shopify doesn't hide a real change made
// there later)
async function logOutside(store: string, found: Found[], now: string): Promise<number> {
  if (!found.length) return 0
  const db = getServiceClient()
  const since = new Date(Date.now() - 36 * 3600000).toISOString()
  // applied_at: a queued change is made a day before it is applied. Not readable = stop, the next check finds it again
  type Row = { product_id: string; kind: string; new_value: string | null; applied_at: string }
  const rows: Row[] = []
  const ids = Array.from(new Set(found.map((f) => f.product_id)))
  // 200 products at a time: an app can change a whole store at once, and a longer address is refused
  for (let i = 0; i < ids.length; i += 200) rows.push(...await selectAll<Row>(db, "feed_changes", "id,product_id,kind,new_value,applied_at",
    (q) => q.eq("store", store).in("product_id", ids.slice(i, i + 200)).eq("status", "applied").gte("applied_at", since), "id"))
  const logged = rows.map((r) => ({ ...r, day: amsterdamDay(new Date(r.applied_at)) }))
  const day = amsterdamDay()
  const ins = found.filter((f) => !inFeedLog(f, logged, day)).map((f) => ({
    store, product_id: f.product_id, title: f.title?.slice(0, 300) || null, kind: f.kind,
    old_value: f.old_value?.slice(0, 500) ?? null, new_value: f.new_value?.slice(0, 500) ?? null,
    reason: "Changed in Shopify (found by the hourly check)", status: "applied", planned_for: day, applied_at: now, created_by: OUTSIDE_BY,
  }))
  if (!ins.length) return 0
  const { error } = await db.from("feed_changes").insert(ins)
  if (error) throw new Error(`feed_changes: ${error.message}`)
  return ins.length
}

// One product read back right after a dashboard change (owner, 18 Dec 2026): its snapshot is updated at once, so
// every page sees the new status without waiting for the next full check. Anything else that changed on it since the
// last check (and that the dashboard didn't log) is counted the same way the full check would count it.
export async function snapshotProduct(store: string, p: ShopProduct): Promise<void> {
  const db = getServiceClient()
  const now = new Date().toISOString()
  const { data } = await db.from("feed_snapshot").select("store,product_id,status,title,price_sig,image,status_changed_at").eq("store", store).eq("product_id", String(p.id)).maybeSingle()
  const d = diffProduct(store, (data as Snap | null) || undefined, p, now, false)
  if (isGoogleStore(store)) await logOutside(store, d.found, now)
  const { error } = await db.from("feed_snapshot").upsert({ ...d.cur, checked_at: now }, { onConflict: "store,product_id" })
  if (error) throw new Error(`feed_snapshot: ${error.message}`)
}

export async function watchStore(store: string): Promise<{ store: string; products: number; changes: number; seeded?: boolean }> {
  const db = getServiceClient()
  const [products, before] = await Promise.all([
    allProducts(store),
    selectAll<Snap>(db, "feed_snapshot", "store,product_id,status,title,price_sig,image,status_changed_at", (q) => q.eq("store", store), "product_id"),
  ])
  // Shopify sometimes answers with no (or far fewer) products. Then don't read it as "everything was
  // deleted" (that once logged 300 drafts for C&C): skip this run and keep the last snapshot.
  if (before.length >= 20 && products.length < before.length * 0.5) {
    throw new Error(`Shopify returned only ${products.length} of ${before.length} products; check skipped, try again next run`)
  }
  const prev = new Map(before.map((r) => [r.product_id, r]))
  const now = new Date().toISOString()
  const seeded = before.length === 0 // first run: only remember, nothing to compare with
  const found: Found[] = []
  const rows: Snap[] = []
  const seen = new Set<string>()

  for (const p of products) {
    seen.add(String(p.id))
    const d = diffProduct(store, prev.get(String(p.id)), p, now, seeded)
    rows.push(d.cur)
    found.push(...d.found)
  }
  // Deleted products that were live left the feed too
  const gone = before.filter((r) => !seen.has(r.product_id))
  for (const r of gone) if (!isOff(r.status) && !seeded) found.push({ product_id: r.product_id, title: r.title || r.product_id, kind: "draft", old_value: "active", new_value: "deleted" })

  // Catch-up (see WATCH_START): products last updated today before the check started
  if (isGoogleStore(store)) {
    const from = amsterdamMidnightUtc(amsterdamDay())
    if (from < WATCH_START) {
      const early = products.filter((p) => {
        const u = p.updated_at ? new Date(p.updated_at).toISOString() : ""
        return u && u >= from && u < WATCH_START && !found.some((f) => f.product_id === String(p.id))
      })
      // More than 30% of the store touched at once = an app's bulk sync, not real feed changes
      if (early.length <= products.length * 0.3) {
        for (const p of early) {
          const u = new Date(p.updated_at!).toISOString()
          found.push({ product_id: String(p.id), title: p.title, kind: isOff(p.status) ? "draft" : "price", old_value: null, new_value: `changed in Shopify ${u.slice(11, 16)} UTC (before the hourly check started)` })
        }
      }
    }
  }

  // Log what the dashboard didn't already log (its own changes from the last 36 hours are skipped)
  const changes = isGoogleStore(store) ? await logOutside(store, found, now) : 0

  // Only new or changed products are written (Supabase disk IO, 11 Dec 2026: rewriting every product every
  // check was ~700k writes). The check time itself goes in sync_status ("feed-watch").
  const same = (a: Snap, b: Snap | undefined) => !!b && a.status === b.status && a.title === b.title && a.price_sig === b.price_sig && a.image === b.image && a.status_changed_at === b.status_changed_at
  const changed = rows.filter((r) => !same(r, prev.get(r.product_id)))
  for (let i = 0; i < changed.length; i += 500) {
    const { error } = await db.from("feed_snapshot").upsert(changed.slice(i, i + 500).map((r) => ({ ...r, checked_at: now })), { onConflict: "store,product_id" })
    if (error) throw new Error(`feed_snapshot: ${error.message}`)
  }
  await db.from("sync_status").upsert({ key: "feed-watch", ran_at: now, ok: true, result: { store, changed: changed.length } }, { onConflict: "key" })
  if (gone.length) await db.from("feed_snapshot").delete().eq("store", store).in("product_id", gone.map((r) => r.product_id))
  return { store, products: products.length, changes, ...(seeded ? { seeded: true } : {}) }
}

// Removes today's mass "deleted" rows caused by an empty Shopify answer (before the guard above existed):
// more than 20 products "deleted" from one store on one day is a failed read, not real deletions.
async function cleanFalseDeletes() {
  const db = getServiceClient()
  const { data } = await db.from("feed_changes").select("id,store").eq("planned_for", amsterdamDay()).eq("created_by", OUTSIDE_BY).eq("new_value", "deleted")
  const per: Record<string, number[]> = {}
  for (const r of (data || []) as { id: number; store: string }[]) (per[r.store] = per[r.store] || []).push(r.id)
  for (const ids of Object.values(per)) {
    if (ids.length <= 20) continue
    for (let i = 0; i < ids.length; i += 200) await db.from("feed_changes").delete().in("id", ids.slice(i, i + 200))
  }
}

export async function watchAllStores() {
  await cleanFalseDeletes().catch(() => undefined)
  return Promise.all(Object.keys(SHOPIFY_STORES).map((s) => watchStore(s).catch((e) => ({ store: s, error: e instanceof Error ? e.message : String(e) }))))
}

// Last check time (newest checked_at)
export async function lastWatch(): Promise<string | null> {
  const { data: st } = await getServiceClient().from("sync_status").select("ran_at").eq("key", "feed-watch").maybeSingle()
  if (st?.ran_at) return String(st.ran_at)
  const { data } = await getServiceClient().from("feed_snapshot").select("checked_at").order("checked_at", { ascending: false }).limit(1)
  return (data?.[0] as { checked_at?: string } | undefined)?.checked_at || null
}

// Shopify status per product, key "store|productId" (from the last check)
export async function productStatusMap(): Promise<Record<string, { status: string; since: string | null }>> {
  const rows = await selectAll<{ store: string; product_id: string; status: string; status_changed_at: string | null }>(
    getServiceClient(), "feed_snapshot", "store,product_id,status,status_changed_at", undefined, "product_id",
  )
  const out: Record<string, { status: string; since: string | null }> = {}
  for (const r of rows) out[`${r.store}|${r.product_id}`] = { status: r.status, since: r.status_changed_at }
  return out
}
