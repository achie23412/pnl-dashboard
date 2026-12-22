import { NextRequest, NextResponse } from "next/server"
import { cookies } from "next/headers"
import crypto from "crypto"
import { SESSION_COOKIE, SESSION_DAYS, createSession, rolePassword } from "@/lib/session"
import { ROLE_COOKIE } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"

// Max 5 wrong logins per IP address in 15 minutes (table from supabase/login-attempts.sql).
// If the table doesn't exist yet the limit is skipped, so nobody gets locked out by a missing table.
const MAX_FAILS = 5
const WINDOW_MS = 15 * 60 * 1000

function clientIp(req: NextRequest): string {
  return (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("x-real-ip") || "unknown"
}

async function recentFails(ip: string): Promise<number> {
  const since = new Date(Date.now() - WINDOW_MS).toISOString()
  const { count, error } = await getServiceClient().from("login_attempts").select("id", { count: "exact", head: true }).eq("ip", ip).gte("at", since)
  if (error) {
    console.error("login_attempts unavailable, limit skipped:", error.message)
    return 0
  }
  return count ?? 0
}

// Compare without leaking how many characters matched
function same(a: unknown, b: string | undefined): boolean {
  if (typeof a !== "string" || !b) return false
  const x = crypto.createHash("sha256").update(a).digest()
  const y = crypto.createHash("sha256").update(b).digest()
  return crypto.timingSafeEqual(x, y)
}

export async function POST(req: NextRequest) {
  const { username, password } = await req.json().catch(() => ({}))

  const ip = clientIp(req)
  if ((await recentFails(ip)) >= MAX_FAILS) {
    return NextResponse.json({ error: "Too many wrong logins. Try again in 15 minutes." }, { status: 429 })
  }

  // No built-in fallback logins: without DASHBOARD_USER/DASHBOARD_PASS in Vercel nobody can log in
  const ownerUser = process.env.DASHBOARD_USER
  const ownerPass = rolePassword("owner") // the session is signed with the same password (lib/session.ts)
  const coachUser = process.env.COACH_USER || (process.env.coach ? "coach" : undefined)
  const coachPass = rolePassword("coach")

  // Customer service: only the CS pages (src/lib/cs-access.ts). No login until both are set in Vercel.
  const csUser = process.env.CS_USER
  const csPass = rolePassword("cs")

  const isOwner = same(username, ownerUser) && same(password, ownerPass)
  const isCoach = !isOwner && same(username, coachUser) && same(password, coachPass)
  const isCs = !isOwner && !isCoach && same(username, csUser) && same(password, csPass)
  // Supplier (USAdrop): only the USAdrop Issues page (src/lib/supplier-access.ts). No login until both are set.
  const isSupplier = !isOwner && !isCoach && !isCs && same(username, process.env.SUPPLIER_USER) && same(password, rolePassword("supplier"))

  if (!isOwner && !isCoach && !isCs && !isSupplier) {
    // Count the failure and slow down password guessing
    const { error } = await getServiceClient().from("login_attempts").insert({ ip })
    if (error) console.error("login_attempts insert failed:", error.message)
    await new Promise((r) => setTimeout(r, 1000))
    return NextResponse.json({ error: "Invalid credentials" }, { status: 401 })
  }

  const role = isOwner ? "owner" : isCoach ? "coach" : isCs ? "cs" : "supplier"
  // A good login clears this IP's failures
  await getServiceClient().from("login_attempts").delete().eq("ip", ip)
  const cookieStore = await cookies()
  cookieStore.set(SESSION_COOKIE, await createSession(role), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * SESSION_DAYS,
  })
  // The role now lives in the signed session; remove the old separate role cookie
  cookieStore.delete(ROLE_COOKIE)

  return NextResponse.json({ ok: true, role })
}
