// Google Ads connection status for Store Settings (Owner only): set up or not, and a live read of
// today's spend per account to prove it works. Read-only.
import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { REFRESH_TOKEN_KEY, googleAdsClientConfigured, googleAdsDirectConfigured, fetchGooglePerformanceDirect, type GoogleAccountFail } from "@/lib/google-ads-direct"

export const dynamic = "force-dynamic"

export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only the Owner can do this" }, { status: 403 })
  const client = googleAdsClientConfigured()
  const { data } = await getServiceClient().from("app_secrets").select("updated_at").eq("key", REFRESH_TOKEN_KEY).maybeSingle()
  const connected = await googleAdsDirectConfigured().catch(() => false)
  let test: { account: string; spend: number }[] | null = null
  let error: string | null = null
  if (connected) {
    const today = new Date().toISOString().slice(0, 10)
    const failed: GoogleAccountFail[] = []
    try {
      const rows = await fetchGooglePerformanceDirect(today, today, failed)
      test = rows.map((r) => ({ account: r.account_name, spend: Math.round(r.spend * 100) / 100 }))
      // An account Google refuses is named; the others are still shown (audit, 22 Dec 2026)
      if (failed.length) error = failed.map((f) => `${f.account}: ${f.error}`).join("; ")
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
  }
  return NextResponse.json({ client, connected, connected_at: data?.updated_at || null, test, error })
}
