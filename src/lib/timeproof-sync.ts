// Key for the "Timeproof sync" Chrome extension (extension/timeproof-sync). It only lets the
// extension send Timeproof pages to /api/timeproof/sync, nothing else. Derived from CRON_SECRET,
// so there is nothing extra to store; changing CRON_SECRET changes this key too. Server only.
import { createHmac, timingSafeEqual } from "crypto"

export function timeproofSyncKey(): string | null {
  const secret = process.env.CRON_SECRET
  if (!secret) return null
  return "tps_" + createHmac("sha256", secret).update("timeproof-sync-v1").digest("base64url").slice(0, 40)
}

export function isTimeproofSyncKey(given: string | null | undefined): boolean {
  const key = timeproofSyncKey()
  if (!key || !given) return false
  const a = Buffer.from(given)
  const b = Buffer.from(key)
  return a.length === b.length && timingSafeEqual(a, b)
}
