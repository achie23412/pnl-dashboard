// TikTok connection status for Store Settings (Owner only), with a live read of today's spend. Read-only.
import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { TIKTOK_TOKEN_KEY, tiktokAppConfigured, tiktokDirectConfigured, tiktokAccounts, fetchTikTokPerformanceDirect } from "@/lib/tiktok-direct"

export const dynamic = "force-dynamic"

export async function GET() {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only the Owner can do this" }, { status: 403 })
  const client = tiktokAppConfigured()
  const { data } = await getServiceClient().from("app_secrets").select("updated_at").eq("key", TIKTOK_TOKEN_KEY).maybeSingle()
  const connected = await tiktokDirectConfigured().catch(() => false)
  let test: { account: string; spend: number }[] | null = null
  let accounts: string[] = []
  let error: string | null = null
  if (connected) {
    try {
      accounts = (await tiktokAccounts()).map((a) => a.name)
      const today = new Date().toISOString().slice(0, 10)
      test = (await fetchTikTokPerformanceDirect(today, today)).map((r) => ({ account: r.account_name, spend: Math.round(r.spend * 100) / 100 }))
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
  }
  return NextResponse.json({ client, connected, connected_at: data?.updated_at || null, accounts, test, error })
}
