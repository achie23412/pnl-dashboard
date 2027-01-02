// Test help (no test itself): loads the real server files from src/lib with a database in memory instead of Supabase, so
// a test can let one read fail. Nothing goes over the network: fetch throws. (audit, 22 Dec 2026)
import { registerHooks } from "node:module"
import { existsSync } from "node:fs"

const SRC = new URL("../src/", import.meta.url)
const state = (globalThis.__fakeApp ||= { db: null, fakes: {} })
const FAKE = {
  "@/lib/supabase": "export const getServiceClient = () => globalThis.__fakeApp.db; export const getPublicClient = getServiceClient",
  "next/cache": "export const unstable_cache = (f) => f; export const revalidateTag = () => {}; export const revalidatePath = () => {}",
  "next/server": "export class NextRequest extends Request { get nextUrl() { return new URL(this.url) } }; export const NextResponse = { json: (b, i) => Response.json(b, i) }",
}

// fake("@/lib/shipgoods", { fetchOrders: async () => [] }) before the import that uses it. Also works for a file that
// imports it as "./shipgoods". A key "default" is the file's default export (a class, e.g. the Claude SDK).
export function fake(name, exports) {
  state.fakes[name] = exports
  const at = `globalThis.__fakeApp.fakes[${JSON.stringify(name)}]`
  FAKE[name] = Object.keys(exports).map((k) => k === "default" ? `export default ${at}.default` : `export const ${k} = ${typeof exports[k] === "function" ? `(...a) => ${at}.${k}(...a)` : `${at}.${k}`}`).join("\n")
}

registerHooks({
  resolve(spec, ctx, next) {
    const name = spec.startsWith("./") && ctx.parentURL?.startsWith(SRC.href + "lib/") ? `@/lib/${spec.slice(2)}` : spec
    if (FAKE[name]) return { url: `fake:${encodeURIComponent(name)}`, shortCircuit: true }
    const inSrc = spec.startsWith("@/") ? new URL(spec.slice(2), SRC) : spec.startsWith("./") && ctx.parentURL?.startsWith(SRC.href) ? new URL(spec, ctx.parentURL) : null
    if (inSrc) for (const end of ["", ".ts", ".tsx", "/index.ts"]) if (/\.tsx?$/.test(inSrc.href + end) && existsSync(new URL(inSrc.href + end))) return { url: inSrc.href + end, shortCircuit: true }
    return next(spec, ctx)
  },
  load(url, ctx, next) {
    if (url.startsWith("fake:")) return { format: "module", source: FAKE[decodeURIComponent(url.slice(5))], shortCircuit: true }
    return next(url, ctx)
  },
})
globalThis.fetch = async (u) => { throw new Error(`no network in tests: ${u}`) }

// A small Supabase look-alike over { table: rows[] }. db.fail = (table, action) => error or null. db.log = every write.
// db.wait = milliseconds each call takes.
export function fakeDb(tables = {}) {
  const db = { tables, log: [], fail: () => null, from: (t) => query(db, t) }
  state.db = db
  return db
}

function query(db, table) {
  const q = { action: "select", filters: [], one: false, max: 1000, from: 0, values: null, opts: {}, orders: [] }
  const rows = () => (db.tables[table] ||= [])
  const run = async () => {
    if (db.wait) await new Promise((r) => setTimeout(r, db.wait))
    const failed = db.fail(table, q.action)
    if (failed) return { data: null, error: typeof failed === "string" ? { message: failed } : failed }
    const hit = rows().filter((r) => q.filters.every((f) => f(r)))
    if (q.action === "select") {
      for (const c of [...q.orders].reverse()) hit.sort((a, b) => (a[c] < b[c] ? -1 : a[c] > b[c] ? 1 : 0))
      const page = hit.slice(q.from, q.from + Math.min(1000, q.max))
      return { data: structuredClone(q.one ? page[0] ?? null : page), error: null }
    }
    // db.defaults = { slack_cases: () => ({ id: 1, … }) }: the columns the database fills in by itself on an insert
    const fill = q.action === "insert" && db.defaults?.[table]
    if (fill) q.values = Array.isArray(q.values) ? q.values.map((v) => ({ ...fill(), ...v })) : { ...fill(), ...q.values }
    db.log.push({ table, action: q.action, values: structuredClone(q.values), rows: structuredClone(hit), opts: q.opts })
    if (q.action === "delete") db.tables[table] = rows().filter((r) => !hit.includes(r))
    if (q.action === "update") for (const r of hit) Object.assign(r, structuredClone(q.values))
    if (q.action === "insert" || q.action === "upsert") {
      const keys = (q.opts.onConflict || "").split(",").filter(Boolean)
      for (const v of [].concat(structuredClone(q.values))) {
        const old = q.action === "upsert" && keys.length ? rows().find((r) => keys.every((k) => String(r[k]) === String(v[k]))) : null
        if (!old) rows().push(v)
        else if (!q.opts.ignoreDuplicates) Object.assign(old, v)
      }
    }
    return { data: structuredClone(q.action === "update" ? hit : q.values), error: null }
  }
  const api = {
    select: () => api, order: (c) => { q.orders.push(c); return api },
    limit: (n) => { q.max = n; return api }, range: (a, b) => { q.from = a; q.max = b - a + 1; return api },
    eq: (c, v) => { q.filters.push((r) => r[c] === v); return api }, neq: (c, v) => { q.filters.push((r) => r[c] !== v); return api },
    in: (c, v) => { q.filters.push((r) => v.includes(r[c])); return api }, is: (c, v) => { q.filters.push((r) => (r[c] ?? null) === v); return api },
    gt: (c, v) => { q.filters.push((r) => r[c] > v); return api }, gte: (c, v) => { q.filters.push((r) => r[c] >= v); return api },
    lt: (c, v) => { q.filters.push((r) => r[c] < v); return api }, lte: (c, v) => { q.filters.push((r) => r[c] <= v); return api },
    filter: (c, op, v) => { // .filter("title", "in", '("a","b")') only
      if (op !== "in") throw new Error(`fakeDb.filter can't do ${op}`)
      const list = Array.from(v.matchAll(/"((?:[^"\\]|\\.)*)"/g)).map((x) => x[1].replace(/\\(.)/g, "$1"))
      q.filters.push((r) => list.includes(r[c])); return api
    },
    like: (c, v) => { q.filters.push((r) => String(r[c] ?? "").startsWith(v.replace(/%$/, ""))); return api }, // "abc%" only
    or: (s) => { // "closed_at.is.null,closed_at.gte.2026-12-01T00:00:00Z"
      const parts = s.split(",").map((x) => x.match(/^([^.]+)\.(is|eq|gte|neq)\.(.*)$/)).map((x) => { if (!x) throw new Error(`fakeDb.or can't read: ${s}`); return x })
      q.filters.push((r) => parts.some(([, c, op, v]) => (op === "is" ? (r[c] ?? null) === null : op === "eq" ? String(r[c]) === v : op === "neq" ? r[c] != null && String(r[c]) !== v : r[c] != null && r[c] >= v)))
      return api
    },
    not: (c, op, v) => { q.filters.push((r) => (op === "is" ? (r[c] ?? null) !== v : true)); return api },
    maybeSingle: () => { q.one = true; return api }, single: () => { q.one = true; return api },
    insert: (v) => { q.action = "insert"; q.values = v; return api }, update: (v) => { q.action = "update"; q.values = v; return api },
    upsert: (v, o = {}) => { q.action = "upsert"; q.values = v; q.opts = o; return api }, delete: () => { q.action = "delete"; return api },
    then: (ok, bad) => run().then(ok, bad),
  }
  return api
}
