// How the owner drafts (lib/draft-pattern.ts). GET: the limits in use and the last check; ?learn=1 checks them now.
// POST { use, limits }: the owner's answer on other limits. Nothing here changes a product.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { answerPattern, learnPattern, readPattern } from "@/lib/draft-pattern-server"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  try {
    return NextResponse.json(req.nextUrl.searchParams.get("learn") ? await learnPattern() : await readPattern())
  } catch (e) {
    return NextResponse.json({ error: errText(e) }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = (await req.json().catch(() => null)) as { use?: unknown; limits?: Record<string, unknown> } | null
  const l = b?.limits
  const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v)
  if (typeof b?.use !== "boolean" || !l || !num(l.roas7) || !num(l.roas14) || !num(l.spend14) || !num(l.spend30)) return NextResponse.json({ error: "Say yes or no to the limits shown" }, { status: 400 })
  try {
    return NextResponse.json(await answerPattern(b.use, { roas7: l.roas7, roas14: l.roas14, spend14: l.spend14, spend30: l.spend30 }))
  } catch (e) {
    return NextResponse.json({ error: errText(e) }, { status: 409 })
  }
}
