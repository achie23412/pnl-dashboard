// "Connect TikTok Ads" (Owner only): sends the Owner to TikTok to give the dashboard read access
// to the TikTok ad accounts. The dashboard only reads reports.
import { NextRequest, NextResponse } from "next/server"
import { randomBytes } from "crypto"
import { getRole } from "@/lib/auth-role"
import { tiktokAppConfigured } from "@/lib/tiktok-direct"

export const dynamic = "force-dynamic"

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Only the Owner can do this" }, { status: 403 })
  if (!tiktokAppConfigured()) return NextResponse.json({ error: "Add TIKTOK_APP_ID and TIKTOK_APP_SECRET in Vercel first" }, { status: 400 })
  const state = randomBytes(16).toString("hex")
  const url = new URL("https://business-api.tiktok.com/portal/auth")
  url.searchParams.set("app_id", process.env.TIKTOK_APP_ID!.trim())
  url.searchParams.set("state", state)
  url.searchParams.set("redirect_uri", new URL("/api/tiktok/callback", req.url).toString())
  const res = NextResponse.redirect(url.toString())
  res.cookies.set("tiktok_oauth_state", state, { httpOnly: true, secure: true, sameSite: "lax", path: "/api/tiktok", maxAge: 600 })
  return res
}
