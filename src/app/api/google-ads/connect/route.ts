// "Connect Google Ads" (Owner only): sends the Owner to Google's consent screen to give the dashboard
// read access to the Google Ads accounts. The dashboard only ever sends reporting queries.
import { NextRequest, NextResponse } from "next/server"
import { randomBytes } from "crypto"
import { getRole } from "@/lib/auth-role"
import { GOOGLE_ADS_SCOPE, googleAdsClientConfigured } from "@/lib/google-ads-direct"

export const dynamic = "force-dynamic"

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only the Owner can do this" }, { status: 403 })
  if (!googleAdsClientConfigured()) {
    return NextResponse.json({ error: "Add GOOGLE_ADS_CLIENT_ID and GOOGLE_ADS_CLIENT_SECRET in Vercel first" }, { status: 400 })
  }
  const state = randomBytes(16).toString("hex")
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth")
  url.searchParams.set("client_id", process.env.GOOGLE_ADS_CLIENT_ID!.trim())
  url.searchParams.set("redirect_uri", new URL("/api/google-ads/callback", req.url).toString())
  url.searchParams.set("response_type", "code")
  url.searchParams.set("scope", GOOGLE_ADS_SCOPE)
  url.searchParams.set("access_type", "offline") // gives a refresh token
  url.searchParams.set("prompt", "consent") // always return a refresh token, also when connecting again
  url.searchParams.set("state", state)
  const res = NextResponse.redirect(url.toString())
  res.cookies.set("gads_oauth_state", state, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/google-ads", maxAge: 600 })
  return res
}
