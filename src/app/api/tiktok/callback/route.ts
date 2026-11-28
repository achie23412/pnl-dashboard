// TikTok sends the Owner back here after "Connect TikTok Ads". Swaps the one-time auth code for a
// long-term access token and stores it server-side (app_secrets). The token never reaches the browser.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { TIKTOK_TOKEN_KEY, forgetTikTokToken } from "@/lib/tiktok-direct"

export const dynamic = "force-dynamic"

export async function GET(req: NextRequest) {
  const back = (status: string) => {
    const res = NextResponse.redirect(new URL(`/store-settings?tiktok=${status}`, req.url))
    res.cookies.set("tiktok_oauth_state", "", { path: "/api/tiktok", maxAge: 0 })
    return res
  }
  if ((await getRole()) !== "owner") return back("not_owner")
  const p = req.nextUrl.searchParams
  const code = p.get("auth_code") || p.get("code")
  const state = req.cookies.get("tiktok_oauth_state")?.value
  if (!code) return back("declined")
  if (!state || state !== p.get("state")) return back("expired")

  const res = await fetch("https://business-api.tiktok.com/open_api/v1.3/oauth2/access_token/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ app_id: (process.env.TIKTOK_APP_ID || "").trim(), secret: (process.env.TIKTOK_APP_SECRET || "").trim(), auth_code: code }),
    cache: "no-store",
  })
  const json = await res.json().catch(() => null)
  const token = json?.data?.access_token
  if (!res.ok || json?.code !== 0 || !token) return back("failed")
  const { error } = await getServiceClient().from("app_secrets").upsert({ key: TIKTOK_TOKEN_KEY, value: token, updated_at: new Date().toISOString() })
  if (error) return back("save_failed")
  forgetTikTokToken()
  return back("connected")
}
