import { NextRequest, NextResponse } from "next/server"
import { SESSION_COOKIE, verifySession } from "@/lib/session"
import { CS_HOME, csCanOpen } from "@/lib/cs-access"
import { SUPPLIER_HOME, supplierCanOpen } from "@/lib/supplier-access"

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl
  const cronSecret = process.env.CRON_SECRET

  // Cron and competitor sync check CRON_SECRET themselves; without the secret set they stay closed
  const cronRoute = pathname.startsWith("/api/cron") || pathname === "/api/competitors/sync"
  if (cronRoute && !cronSecret) return NextResponse.json({ error: "CRON_SECRET is not set" }, { status: 401 })

  // login/me must work before logging in
  if (
    cronRoute ||
    // Slack's event calls: the route checks Slack's signature (SLACK_SIGNING_SECRET) itself
    (pathname === "/api/slack/events" && req.method === "POST") ||
    (pathname === "/api/slack/interact" && req.method === "POST") || // Slack buttons; checked with SLACK_SIGNING_SECRET
    pathname.startsWith("/api/auth") ||
    pathname === "/login" ||
    pathname.startsWith("/_next") ||
    pathname.startsWith("/favicon")
  ) {
    return NextResponse.next()
  }

  // Vercel cron passes Authorization: Bearer <CRON_SECRET> — let cron-triggered API calls through
  if (cronSecret && pathname.startsWith("/api/") && req.headers.get("authorization") === `Bearer ${cronSecret}`) {
    return NextResponse.next()
  }

  // The Supabase scheduler (supabase/live-sync-schedule.sql) calls the fast sync with its own key;
  // the route compares that key with the one in app_secrets, so only that exact call gets through.
  if ((pathname === "/api/live-sync" || pathname === "/api/cases/run") && req.method === "POST" && req.headers.get("authorization")?.startsWith("Bearer ")) {
    return NextResponse.next()
  }

  // The Timeproof sync Chrome extension sends Timeproof pages with its own key; the route checks it
  if (pathname === "/api/timeproof/sync" && req.method === "POST" && req.headers.get("authorization")?.startsWith("Bearer ")) {
    return NextResponse.next()
  }

  // The session must carry a valid signature and not be expired; the cookie existing isn't enough
  const role = await verifySession(req.cookies.get(SESSION_COOKIE)?.value)
  if (!role) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not logged in" }, { status: 401 })
    return NextResponse.redirect(new URL("/login", req.url))
  }

  // Customer service only gets the CS pages and the API routes behind them
  if (role === "cs" && !csCanOpen(pathname)) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not available for the customer service login" }, { status: 403 })
    return NextResponse.redirect(new URL(CS_HOME, req.url))
  }

  // The supplier (USAdrop) only gets the USAdrop Issues page and its API
  if (role === "supplier" && !supplierCanOpen(pathname)) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: "Not available for the supplier login" }, { status: 403 })
    return NextResponse.redirect(new URL(SUPPLIER_HOME, req.url))
  }

  // The coach login only reads: no changes to stores, prices or data. /api/db sends reads as POST,
  // so that route checks the operation itself. /api/refresh-now (the sidebar's "Refresh now" button)
  // only re-runs the data refresh and checks Owner/Coach and a 2-minute limit itself. /api/live-sync
  // (the sidebar's fast sync) only reads Shopify/Google Ads/GMC into the dashboard, with its own limits.
  const coachPostOk = pathname === "/api/db" || pathname === "/api/refresh-now" || pathname === "/api/live-sync"
  if (role === "coach" && pathname.startsWith("/api/") && req.method !== "GET" && req.method !== "HEAD" && !coachPostOk) {
    return NextResponse.json({ error: "The coach login can only view" }, { status: 403 })
  }

  return NextResponse.next()
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
}
