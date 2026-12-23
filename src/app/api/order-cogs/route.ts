import { NextResponse } from "next/server"
import { unstable_cache } from "next/cache"
import { orderCogsChecked } from "@/lib/order-cogs"

export const dynamic = "force-dynamic"

export const maxDuration = 60

// Last good rows per query: a ShipGoods error (e.g. 429 rate limit) shows these instead of nothing
type Answer = Pick<Awaited<ReturnType<typeof orderCogsChecked>>, "rows" | "lines">
const lastGood = new Map<string, Answer>()

// An answer with a USAdrop read error: never saved (thrown out of the cache), still sent with its errors
class UsadropPartial extends Error {
  constructor(public result: Awaited<ReturnType<typeof orderCogsChecked>>) { super(result.usadrop_errors.join("; ")) }
}
const build = async (from: string, to: string, byDay: boolean) => {
  const r = await orderCogsChecked(from, to, byDay)
  if (r.usadrop_errors.length) throw new UsadropPartial(r)
  return { rows: r.rows, lines: r.lines } as Answer
}

// Building these takes 10-20 s (every order since a month before the range, quotes, invoices). Saved per range for
// 5 minutes and refreshed in the background after that; any COGS change (invoice, quote, USAdrop price, switch) clears
// it through the "product-catalog" tag, the same moment the product catalog is cleared. Errors are never saved, also
// not a USAdrop error (audit, 20 Dec 2026: one store's 429 kept every Google store's COGS at €0 for 5 minutes).
const cachedRows = unstable_cache(build, ["order-cogs-v2"], { revalidate: 300, tags: ["order-cogs", "product-catalog"] })

// GET ?date=YYYY-MM-DD, or ?from=&to= (max 31 days) → actual ShipGoods cost per store for the
// orders placed in those days (USD). &lines=1 → also every order behind those totals (Daily Report, click on COGS): saved
// together with the totals, so they always add up to them.
export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams
  const from = sp.get("from") || sp.get("date") || ""
  const to = sp.get("to") || from
  const ok = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d)
  if (!ok(from) || !ok(to) || to < from) return NextResponse.json({ error: "date=YYYY-MM-DD or from=&to= needed" }, { status: 400 })
  if ((Date.parse(to) - Date.parse(from)) / 86400000 > 31) return NextResponse.json({ error: "max 31 days", rows: [] }, { status: 400 })
  const key = `${from}|${to}|${sp.get("by") === "day" ? "day" : "range"}`
  const send = (a: Answer) => (sp.get("lines") ? { rows: a.rows, lines: a.lines } : { rows: a.rows })
  try {
    // &by=day → one row per store per day (with date)
    const answer = sp.get("fresh") ? await build(from, to, sp.get("by") === "day") : await cachedRows(from, to, sp.get("by") === "day")
    lastGood.set(key, answer)
    if (lastGood.size > 200) lastGood.delete(lastGood.keys().next().value as string)
    return NextResponse.json(send(answer))
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e)
    // usadrop_errors / usadrop_failed: the stores whose USAdrop COGS is missing or partial in these rows
    const ud = e instanceof UsadropPartial ? { usadrop_errors: e.result.usadrop_errors, usadrop_failed: e.result.usadrop_failed } : {}
    const old = lastGood.get(key)
    if (old) return NextResponse.json({ ...send(old), stale: true, error, ...ud }, { status: 200 })
    return NextResponse.json({ ...send(e instanceof UsadropPartial ? e.result : { rows: [], lines: [] }), error, ...ud }, { status: 200 })
  }
}
