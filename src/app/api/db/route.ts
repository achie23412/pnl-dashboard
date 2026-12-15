// Database access for pages, through the logged-in server instead of the public Supabase key.
// Only the tables and actions below are allowed; middleware already requires a valid session.
import { NextRequest, NextResponse } from "next/server"
import { getServiceClient } from "@/lib/supabase"
import { getRole } from "@/lib/auth-role"
import { CS_DB_TABLES } from "@/lib/cs-access"

export const dynamic = "force-dynamic"

type Op = "select" | "insert" | "update" | "delete"
const ALLOWED: Record<string, Op[]> = {
  daily_revenue: ["select"],
  daily_spend: ["select"],
  daily_cogs: ["select"],
  daily_sessions: ["select"],
  store_settings: ["select"],
  refunds: ["select"],
  refresh_log: ["select"],
  research: ["select", "insert"],
  competitors: ["select", "insert", "update", "delete"],
  meta_brands: ["select", "insert", "update", "delete"],
  product_tests: ["select", "insert", "update", "delete"],
  product_confirmations: ["select", "insert", "update", "delete"],
}
const FILTERS = ["eq", "gte", "lte", "in"] as const
type Filter = [(typeof FILTERS)[number], string, unknown]
const COLUMN = /^[a-z_][a-z0-9_]*$/
// "*" or plain column names with commas: no "other_table(*)" embeds, which would read other tables
// with the service key, and no casts or aliases
const COLUMNS = /^(\*|[a-z_][a-z0-9_]*(\s*,\s*[a-z_][a-z0-9_]*)*)$/

type Body = {
  table: string
  op: Op
  columns?: string
  filters?: Filter[]
  order?: { column: string; ascending?: boolean; nullsFirst?: boolean }[]
  limit?: number
  values?: Record<string, unknown> | Record<string, unknown>[]
}

export async function POST(req: NextRequest) {
  const b = (await req.json().catch(() => null)) as Body | null
  if (!b || !ALLOWED[b.table]?.includes(b.op)) return NextResponse.json({ data: null, error: { message: "Not allowed" } }, { status: 403 })
  // The customer service login only reads the tables its pages need (no revenue, spend or COGS)
  const role = await getRole()
  if (role === "cs" && (b.op !== "select" || !CS_DB_TABLES.includes(b.table))) {
    return NextResponse.json({ data: null, error: { message: "Not allowed" } }, { status: 403 })
  }
  // The coach login only reads
  if (role === "coach" && b.op !== "select") {
    return NextResponse.json({ data: null, error: { message: "The coach login can only view" } }, { status: 403 })
  }
  const columns = typeof b.columns === "string" && b.columns.trim() ? b.columns.trim() : "*"
  if (b.op === "select" && !COLUMNS.test(columns)) {
    return NextResponse.json({ data: null, error: { message: "Bad columns" } }, { status: 400 })
  }
  const filters = b.filters || []
  if (!filters.every((f) => Array.isArray(f) && FILTERS.includes(f[0]) && COLUMN.test(String(f[1])))) {
    return NextResponse.json({ data: null, error: { message: "Bad filter" } }, { status: 400 })
  }
  // Never change or delete a whole table by accident
  if ((b.op === "update" || b.op === "delete") && !filters.some((f) => f[0] === "eq")) {
    return NextResponse.json({ data: null, error: { message: "update/delete needs an eq filter" } }, { status: 400 })
  }

  const table = () => getServiceClient().from(b.table)
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const withFilters = (q: any) => {
    for (const [op, col, val] of filters) q = op === "in" ? q.in(col, Array.isArray(val) ? val : [val]) : q[op](col, val)
    return q
  }
  const send = (data: unknown, error: { message: string; code?: string } | null) =>
    NextResponse.json({ data: data ?? null, error: error ? { message: error.message, code: error.code } : null }, { status: error ? 500 : 200 })

  if (b.op !== "select") {
    const t = table()
    const q = withFilters(b.op === "insert" ? t.insert(b.values ?? {}) : b.op === "update" ? t.update(b.values ?? {}) : t.delete())
    const { data, error } = await q
    return send(data, error)
  }

  // Supabase sends at most 1000 rows per request, so read in pages of 1000 until the limit.
  // Pages need a fixed order, so the table's unique columns are added after the asked order.
  const limit = Math.min(Number(b.limit) || MAX_ROWS, MAX_ROWS)
  const order = (b.order || []).filter((o) => COLUMN.test(o.column))
  const read = async (tieBreak: string[]) => {
    const rows: unknown[] = []
    const asked = new Set(order.map((o) => o.column))
    for (let from = 0; from < limit; from += PAGE) {
      let q = withFilters(table().select(columns))
      for (const o of order) q = q.order(o.column, { ascending: o.ascending ?? true, nullsFirst: o.nullsFirst })
      for (const c of tieBreak) if (!asked.has(c)) q = q.order(c, { ascending: true })
      const { data, error } = await q.range(from, Math.min(from + PAGE, limit) - 1)
      if (error) return { rows, error }
      rows.push(...(data || []))
      if (!data || data.length < Math.min(PAGE, limit - from)) break
    }
    return { rows, error: null }
  }
  let res = await read(UNIQUE_KEY[b.table] || ["id"])
  // A table without an id column: read again without the extra order
  if (res.error?.code === "42703" && !UNIQUE_KEY[b.table]) res = await read([])
  return send(res.error ? null : res.rows, res.error)
}

const PAGE = 1000
const MAX_ROWS = 20000
// Unique columns per table (see supabase/*.sql); tables not listed are ordered by id
const UNIQUE_KEY: Record<string, string[]> = {
  daily_revenue: ["date", "store"],
  daily_spend: ["date", "channel", "account"],
  daily_cogs: ["date", "store"],
  daily_sessions: ["date", "store"],
  store_settings: ["store"],
  competitors: ["domain"],
  meta_brands: ["domain"],
}
