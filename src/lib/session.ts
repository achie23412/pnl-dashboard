// Signed login session: "<role>.<expires ms>.<HMAC-SHA256 of role.expires>" in the httpOnly
// pnl_session cookie. Only the server knows the secret, so a made-up or edited cookie fails the
// check in middleware. Uses Web Crypto so the same code runs in middleware (Edge) and API routes.
// The role's own password is part of the signing key: a new password in Vercel (+ redeploy) ends every login made with
// the old one (audit, 22 Dec 2026: a browser stayed logged in for up to 30 days after the password was changed).
// owner = DASHBOARD_USER, coach = COACH_USER, cs = CS_USER (customer service: only the pages in
// src/lib/cs-access.ts), supplier = SUPPLIER_USER (USAdrop: only src/lib/supplier-access.ts)
export type Role = "owner" | "coach" | "cs" | "supplier"
const ROLES: readonly string[] = ["owner", "coach", "cs", "supplier"]
export const SESSION_COOKIE = "pnl_session"
export const SESSION_DAYS = 30

// ROLE_SECRET (a long random string in Vercel) signs sessions; DASHBOARD_PASS is the fallback so
// nobody gets locked out before it is set. With neither, every session is rejected.
function secret(): string | null {
  return process.env.ROLE_SECRET || process.env.DASHBOARD_PASS || null
}

// The password each role logs in with (the login route uses this too, so the two can't differ). Written out one by one:
// middleware only gets the environment variables that are named in the code.
export function rolePassword(role: Role): string | undefined {
  if (role === "owner") return process.env.DASHBOARD_PASS
  if (role === "coach") return process.env.COACH_PASS || process.env.coach || undefined
  if (role === "cs") return process.env.CS_PASS
  return process.env.SUPPLIER_PASS
}

// No password set for a role = nobody can log in with it, but the background jobs still make their own owner session
function signingKey(role: Role): string | null {
  const s = secret()
  return s ? JSON.stringify([s, role, rolePassword(role) || ""]) : null
}

const enc = new TextEncoder()
async function hmac(data: string, key: string): Promise<string> {
  const k = await crypto.subtle.importKey("raw", enc.encode(key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"])
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", k, enc.encode(data)))
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("")
}

// Same length and every character compared, so the time taken doesn't leak the signature
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

export async function createSession(role: Role): Promise<string> {
  const key = signingKey(role)
  if (!key) throw new Error("ROLE_SECRET or DASHBOARD_PASS must be set")
  const expires = Date.now() + SESSION_DAYS * 86400000
  return `${role}.${expires}.${await hmac(`${role}.${expires}`, key)}`
}

// The role of a valid, unexpired session; null for anything else
export async function verifySession(value: string | undefined | null): Promise<Role | null> {
  if (!value) return null
  const parts = value.split(".")
  if (parts.length !== 3) return null
  const [role, expires, sig] = parts
  if (!ROLES.includes(role)) return null
  if (!/^\d+$/.test(expires) || Number(expires) < Date.now()) return null
  const key = signingKey(role as Role)
  if (!key) return null
  return sameString(sig, await hmac(`${role}.${expires}`, key)) ? (role as Role) : null
}
