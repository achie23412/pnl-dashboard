// e-Boekhouden for Real Results (Owner only, read-only towards e-Boekhouden).
// GET ?month=YYYY-MM → { configured, ledgers: [{ id, code, description, category, amount }], map }
// GET ?banks=1 → { banks: [{ code, description, amount }], lastBooked } booked balance today of every bank/cash ledger
// GET ?check=1 → first ledger and its raw balance answer (to verify the API format once the token is set)
// PUT { map } → saves which ledger fills which bill
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { ebConfigured, ebMonth, ebLedgers, ebBalance, ebBanks, ebReadMap, ebSaveMap } from "@/lib/eboekhouden"

export const dynamic = "force-dynamic"
export const maxDuration = 60

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/

export async function GET(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  if (!ebConfigured()) return NextResponse.json({ configured: false, ledgers: [], map: {} })
  const p = new URL(req.url).searchParams
  try {
    if (p.get("banks")) return NextResponse.json({ configured: true, ...(await ebBanks()) })
    if (p.get("check")) {
      const ledgers = await ebLedgers()
      const first = ledgers[0]
      const bal = first ? await ebBalance(first.id, "2026-11-01", "2026-11-30") : null
      return NextResponse.json({ configured: true, ledgerCount: ledgers.length, first, balanceRaw: bal?.raw ?? null, balanceRead: bal?.amount ?? null })
    }
    const month = p.get("month") || ""
    if (!MONTH.test(month)) return NextResponse.json({ error: "month=YYYY-MM needed" }, { status: 400 })
    const [ledgers, map] = await Promise.all([ebMonth(month), ebReadMap()])
    return NextResponse.json({ configured: true, ledgers, map })
  } catch (e) {
    return NextResponse.json({ configured: true, error: e instanceof Error ? e.message : String(e), ledgers: [], map: {} }, { status: 502 })
  }
}

export async function PUT(req: NextRequest) {
  if ((await getRole()) !== "owner") return NextResponse.json({ error: "Owner only" }, { status: 403 })
  const b = (await req.json().catch(() => ({}))) as { map?: Record<string, string> }
  const map = Object.fromEntries(Object.entries(b.map || {}).filter(([k, v]) => k && typeof v === "string" && v.trim()).map(([k, v]) => [k, v.trim()]))
  try {
    await ebSaveMap(map)
    return NextResponse.json({ ok: true, map })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
