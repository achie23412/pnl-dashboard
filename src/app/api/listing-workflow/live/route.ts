// Put live as a server job (owner, 1 Jan 2027: "make it so i can leave this page"): see lib/live-run.ts.
//   GET                                     owner and coach: the runs to show, on every computer; one that stopped goes on
//   POST { store, currency, items }         owner: start
//   POST { store, close: true }             owner: take the result of a finished run off the page
//   PUT  ?store=                            the worker (CRON_SECRET only)
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { WORKFLOW_STORES } from "@/lib/listing-workflow"
import { STORE_CURRENCY } from "@/lib/currency"
import { storeLabel } from "@/lib/constants"
import { countRun, showRun, stalledRun, tooOld, type LiveItem, type LiveRun } from "@/lib/live-run"
import { kickLive, readRuns, resumeRuns, saveRun, workRun } from "@/lib/live-run-server"

export const maxDuration = 300
export const dynamic = "force-dynamic"

const MAX = 10 // the day's 10 per store (the publish step checks what is left of them)
const no = (error: string, status: number) => NextResponse.json({ error }, { status })
const said = (e: unknown) => (e instanceof Error ? e.message : String(e))

export async function GET(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return no("Not allowed", 403)
  try {
    let runs = await readRuns()
    if (process.env.CRON_SECRET && runs.some((r) => stalledRun(r, Date.now()))) { await resumeRuns(req.nextUrl.origin, runs); runs = await readRuns() }
    return NextResponse.json({ runs: runs.filter((r) => showRun(r, Date.now())) })
  } catch (e) { return no(said(e), 500) }
}

export async function POST(req: NextRequest) {
  if ((await getRole()) !== "owner") return no("Owner only", 403)
  if (!process.env.CRON_SECRET) return no("CRON_SECRET is not set in Vercel, so nothing can go live in the background", 500)
  const b = await req.json().catch(() => null) as { store?: string; items?: Partial<LiveItem>[]; close?: boolean } | null
  const store = String(b?.store || "")
  if (!(WORKFLOW_STORES as readonly string[]).includes(store)) return no("Unknown store", 400)
  try {
    const cur = (await readRuns(store))[0] || null
    if (b!.close) {
      if (cur?.finished) await saveRun({ ...cur, closed: true }, cur)
      return NextResponse.json({ ok: true })
    }
    if (cur && !cur.finished && !tooOld(cur, Date.now())) { const c = countRun(cur); return no(`${storeLabel(store)} is already going live (${c.ok + c.bad} of ${c.all} done). Wait until it's done.`, 409) }
    const seen = new Set<number>()
    const items = (Array.isArray(b!.items) ? b!.items : []).map((x): LiveItem => ({
      id: Number(x?.id), title: String(x?.title || "").slice(0, 200), img: typeof x?.img === "string" && /^https:\/\//.test(x.img) ? x.img.slice(0, 600) : undefined,
      price: Number.isFinite(x?.price) ? Number(x!.price) : null, again: x?.again === true || undefined, state: "waiting", tries: 0,
    })).filter((x) => Number.isInteger(x.id) && x.id > 0 && !seen.has(x.id) && !!seen.add(x.id)).slice(0, MAX)
    if (!items.length) return no("No products picked", 400)
    const now = new Date().toISOString()
    const run: LiveRun | null = await saveRun({ store, currency: STORE_CURRENCY[store] || "USD", items, finished: false, started_at: now, updated_at: now }, cur)
    if (!run) return no(`${storeLabel(store)} was just started on another screen.`, 409)
    await kickLive(req.nextUrl.origin, store)
    return NextResponse.json({ ok: true, run })
  } catch (e) { return no(`Nothing was put live: ${said(e)}. Try again.`, 500) }
}

export async function PUT(req: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return no("Not allowed", 401)
  try { return NextResponse.json({ ok: true, ...(await workRun(req.nextUrl.origin, req.nextUrl.searchParams.get("store") || "")) }) }
  catch (e) { return no(said(e), 500) }
}
