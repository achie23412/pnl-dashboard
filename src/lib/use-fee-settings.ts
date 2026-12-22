"use client"
import { useCallback, useEffect, useRef, useState } from "react"
import { db } from "@/lib/db-client"
import { toFeeSettings, type FeeSettings } from "@/lib/fee-settings"
import { useLiveReload } from "@/lib/live"

// Pages: media buyer fee settings per store ({} until loaded or when none are set = no fee)
export const useFeeSettings = (): FeeSettings => useFeeSettingsRead().feeSettings

// The same, plus feeNotLoaded: the read failed and there is no earlier good value, so the page counts 0% and says so.
// A later failed read keeps the last good value; the live reload reads again (audit, 22 Dec 2026)
export function useFeeSettingsRead(): { feeSettings: FeeSettings; feeNotLoaded: boolean } {
  const [s, setS] = useState<{ feeSettings: FeeSettings; feeNotLoaded: boolean }>({ feeSettings: {}, feeNotLoaded: false })
  const good = useRef(false)
  const read = useCallback(async () => {
    const { data, error } = await db.from("store_settings").select("store,media_buyer_fee_pct,media_buyer_fee_from")
    if (error) { if (!good.current) setS((x) => ({ ...x, feeNotLoaded: true })); return }
    good.current = true
    setS({ feeSettings: toFeeSettings(data as never), feeNotLoaded: false })
  }, [])
  useEffect(() => { read() }, [read])
  // The 3-minute round only when it is still missing: the setting hardly ever changes
  useLiveReload((reason) => (reason === "tick" && good.current ? undefined : read()))
  return s
}
