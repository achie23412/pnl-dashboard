import { NextRequest, NextResponse } from "next/server"
import { SESSION_COOKIE } from "@/lib/session"
import { ROLE_COOKIE } from "@/lib/auth-role"

// Log out: remove the session cookie and go back to the login page.
// POST only, so a link or prefetch can't log someone out by accident.
export async function POST(req: NextRequest) {
  const res = NextResponse.redirect(new URL("/login", req.url), 303)
  res.cookies.set(SESSION_COOKIE, "", { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge: 0 })
  res.cookies.set(ROLE_COOKIE, "", { path: "/", maxAge: 0 })
  return res
}
