// Google sends the Owner back here after "Connect Google Ads". Swaps the one-time code for a refresh
// token and stores it server-side (app_secrets). The token never goes to the browser.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { REFRESH_TOKEN_KEY, forgetCachedRefreshToken } from "@/lib/google-ads-direct"

export const dynamic = "force-dynamic"

export async function GET(req: NextRequest) {
  const back = (status: string) => {
    const res = NextResponse.redirect(new URL(`/store-settings?google_ads=${status}`, req.url))
    res.cookies.set("gads_oauth_state", "", { path: "/api/google-ads", maxAge: 0 })
    return res
  }
  if ((await getRole()) !== "owner") return back("not_owner")
  const p = req.nextUrl.searchParams
  if (p.get("error")) return back("declined")
  const state = req.cookies.get("gads_oauth_state")?.value
  if (!state || state !== p.get("state") || !p.get("code")) return back("expired")

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code: p.get("code")!,
      client_id: (process.env.GOOGLE_ADS_CLIENT_ID || "").trim(),
      client_secret: (process.env.GOOGLE_ADS_CLIENT_SECRET || "").trim(),
      redirect_uri: new URL("/api/google-ads/callback", req.url).toString(),
    }),
    cache: "no-store",
  })
  const json = await res.json().catch(() => null)
  if (!res.ok || !json?.refresh_token) return back("failed")
  const { error } = await getServiceClient()
    .from("app_secrets")
    .upsert({ key: REFRESH_TOKEN_KEY, value: json.refresh_token, updated_at: new Date().toISOString() })
  if (error) return back("save_failed")
  forgetCachedRefreshToken()
  return back("connected")
}
