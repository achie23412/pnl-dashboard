import { getServiceClient } from "@/lib/supabase"
import { toFeeSettings, type FeeSettings } from "@/lib/fee-settings"

async function read(): Promise<FeeSettings> {
  for (let attempt = 0; ; attempt++) {
    const { data, error } = await getServiceClient().from("store_settings").select("store,media_buyer_fee_pct,media_buyer_fee_from")
    if (!error) return toFeeSettings(data)
    if (attempt) throw new Error(`Media buyer fee settings not read: ${error.message}`)
    await new Promise((r) => setTimeout(r, 500))
  }
}

// Server side: read the media buyer fee settings. Not readable (tried twice) = an error, never "no fee": that made the
// profit too high, also in the picture for Kevin and OAK (audit, 22 Dec 2026). A caller that starts this early and waits
// for it later still gets the error; the empty catch only stops Node from ending the request before that.
export function loadFeeSettings(): Promise<FeeSettings> {
  const p = read()
  p.catch(() => {})
  return p
}
