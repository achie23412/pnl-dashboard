// 17TRACK (server only): the carrier's real scans for our tracking numbers. Owner, 13 Dec 2026: "use 17track" for
// stuck tracking, because Shopify's fulfillment events for these carriers are not real carrier scans.
// API v2.2: POST https://api.17track.net/track/v2.2/{register|gettrackinfo}, header "17token", JSON array bodies,
// max 40 numbers per call, max 3 calls per second. Registering a number uses 1 quota (once; 17TRACK then keeps
// tracking it by itself), so each number is registered only once: remembered in sync_status "17track-registered".
// Key: SEVENTEENTRACK_KEY in Vercel. Without it nothing is read and nothing is judged (never a guess).
import { getServiceClient } from "./supabase"

const BASE = "https://api.17track.net/track/v2.2"
const KV = "17track-registered"
const ALREADY = -18019901

export type CarrierTrack = {
  status: string // NotFound, InfoReceived, InTransit, Expired, AvailableForPickup, OutForDelivery, DeliveryFailure, Delivered, Exception
  sub_status: string | null
  last_event_at: string | null // the carrier's latest scan (ISO)
  last_event: string | null // its description
}

export const has17track = () => !!process.env.SEVENTEENTRACK_KEY

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function call<T>(path: string, body: unknown): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${BASE}/${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "17token": process.env.SEVENTEENTRACK_KEY || "" },
      body: JSON.stringify(body),
      cache: "no-store",
    })
    if (res.status === 429 && attempt < 4) { await sleep(1200 * (attempt + 1)); continue }
    const j = await res.json().catch(() => null) as { code?: number; data?: unknown; message?: string } | null
    if (!res.ok || !j) throw new Error(`17TRACK ${path}: HTTP ${res.status}`)
    if (j.code !== 0) throw new Error(`17TRACK ${path}: code ${j.code}${j.message ? ` ${j.message}` : ""}`)
    await sleep(400) // stay under 3 calls per second
    return j.data as T
  }
}

type Rejected = { number: string; error?: { code?: number; message?: string } }

async function loadRegistered(): Promise<Record<string, string>> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", KV).maybeSingle()
  return ((data?.result as { numbers?: Record<string, string> } | null)?.numbers || {})
}
async function saveRegistered(numbers: Record<string, string>) {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KV, ran_at: new Date().toISOString(), ok: true, result: { numbers } }, { onConflict: "key" })
  if (error) throw new Error(error.message)
}

// Carrier status per tracking number. register=true registers numbers not registered before (uses quota);
// register=false only reads numbers that are already registered (free to preview).
export async function carrierTracks(numbers: string[], register: boolean): Promise<{ tracks: Map<string, CarrierTrack>; errors: string[]; registered: number }> {
  const tracks = new Map<string, CarrierTrack>()
  const errors: string[] = []
  if (!has17track()) return { tracks, errors, registered: 0 }
  const uniq = Array.from(new Set(numbers.map((n) => n.trim()).filter((n) => /^[A-Za-z0-9-]{5,50}$/.test(n))))
  const reg = await loadRegistered()
  let registered = 0
  if (register) {
    const fresh = uniq.filter((n) => !reg[n])
    const now = new Date().toISOString()
    for (let i = 0; i < fresh.length; i += 40) {
      const batch = fresh.slice(i, i + 40)
      try {
        const d = await call<{ accepted?: { number: string }[]; rejected?: Rejected[] }>("register", batch.map((number) => ({ number })))
        for (const a of d.accepted || []) { reg[a.number] = now; registered++ }
        for (const r of d.rejected || []) {
          if (r.error?.code === ALREADY) reg[r.number] = now
          else errors.push(`17TRACK register ${r.number}: ${r.error?.message || r.error?.code}`)
        }
      } catch (e) {
        errors.push(e instanceof Error ? e.message : String(e))
        if (/-18019907|-18019908/.test(String(e))) break // daily limit / quota used up
      }
    }
    if (registered || fresh.length) await saveRegistered(reg).catch((e) => errors.push(String(e)))
  }
  const known = uniq.filter((n) => reg[n])
  for (let i = 0; i < known.length; i += 40) {
    const batch = known.slice(i, i + 40)
    try {
      type Acc = { number: string; track_info?: { latest_status?: { status?: string; sub_status?: string }; latest_event?: { time_utc?: string; time_iso?: string; description?: string } | null } }
      const d = await call<{ accepted?: Acc[]; rejected?: Rejected[] }>("gettrackinfo", batch.map((number) => ({ number })))
      for (const a of d.accepted || []) {
        const st = a.track_info?.latest_status?.status
        if (!st) continue
        const ev = a.track_info?.latest_event
        const at = ev?.time_utc || ev?.time_iso || null
        tracks.set(a.number, { status: st, sub_status: a.track_info?.latest_status?.sub_status || null, last_event_at: at && !isNaN(Date.parse(at)) ? new Date(at).toISOString() : null, last_event: ev?.description || null })
      }
    } catch (e) {
      errors.push(e instanceof Error ? e.message : String(e))
    }
  }
  return { tracks, errors, registered }
}

export async function quota17(): Promise<{ quota_total?: number; quota_used?: number; quota_remain?: number } | null> {
  if (!has17track()) return null
  return call("getquota", [])
}
