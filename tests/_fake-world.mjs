// Test helper (not a test): loads the real server code in Node, with the "@/..." imports, and answers its requests from
// memory: a small fake of the database (Supabase's REST API) plus whatever a test gives for the other hosts. Nothing
// leaves the computer: a host without an answer gets a 500.
import { registerHooks } from "node:module"
import { existsSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"
import path from "node:path"

const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src")
const asFile = (p) => [p, `${p}.ts`, `${p}.tsx`, path.join(p, "index.ts")].find((x) => /\.[cm]?[jt]sx?$/.test(x) && existsSync(x))
const js = (code) => `data:text/javascript,${encodeURIComponent(code)}`
// next/cache and next/headers only work inside Next. The cache keeps an answer by key and never keeps an error, and inside
// another cached read the saved answer is never used, like Next's.
const STUBS = {
  "next/cache": js(`import { AsyncLocalStorage } from "node:async_hooks"; const inside = new AsyncLocalStorage();
    export const store = (globalThis.__cache ||= new Map());
    export const unstable_cache = (fn, key) => async (...a) => { const k = [...key, ...a].join("|"); if (inside.getStore() || !store.has(k)) store.set(k, structuredClone(await inside.run(true, () => fn(...a)))); return structuredClone(store.get(k)) };
    export const revalidateTag = () => {}; export const revalidatePath = () => {}`),
  "next/headers": js(`export const cookies = async () => ({ get: (n) => (globalThis.__cookies?.[n] ? { value: globalThis.__cookies[n] } : undefined), set() {}, delete() {} })`),
}
registerHooks({
  resolve(spec, ctx, next) {
    if (STUBS[spec]) return { url: STUBS[spec], shortCircuit: true }
    if (spec === "next/server") return next("next/server.js", ctx)
    const own = ctx.parentURL?.startsWith("file:") && fileURLToPath(ctx.parentURL).startsWith(SRC)
    const file = spec.startsWith("@/") ? asFile(path.join(SRC, spec.slice(2))) : own && spec.startsWith(".") ? asFile(path.resolve(path.dirname(fileURLToPath(ctx.parentURL)), spec)) : null
    return file ? next(pathToFileURL(file).href, ctx) : next(spec, ctx)
  },
})
export const load = (p) => import(pathToFileURL(path.join(SRC, p)).href)

const json = (body, status = 200) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
export { json }

// tables: { name: rows }. fail(table, method) returns an error text to refuse that call. log keeps every write.
export function fakeWorld({ tables = {}, keys = {}, hosts = {}, fail = () => null }) {
  const log = []
  let nextId = 1000
  const matches = (q) => {
    const tests = []
    for (const [col, v] of q) {
      if (["select", "order", "limit", "offset", "on_conflict", "columns"].includes(col)) continue
      const without = v.match(/^not\.ilike\.%(.*)%$/) // .not(col, "ilike", "%text%"): an empty column never passes, like Postgres
      if (without) { tests.push((r) => r[col] != null && !String(r[col]).toLowerCase().includes(without[1].toLowerCase())); continue }
      if (v.startsWith("not.like.")) { const start = v.slice(9).replace(/[%*]$/, ""); tests.push((r) => r[col] != null && !String(r[col]).startsWith(start)); continue }
      if (v === "not.is.null") { tests.push((r) => r[col] != null); continue }
      const [, op, arg] = v.match(/^(eq|gte|gt|lte|lt|in|is|neq|like)\.(.*)$/s) || []
      if (!op) throw new Error(`fake database: filter ${col}=${v}`)
      const list = op === "in" ? [...arg.slice(1, -1).matchAll(/"([^"]*)"|([^,]+)/g)].map((m) => m[1] ?? m[2]) : null
      const cmp = (x) => (typeof x === "number" ? x - Number(arg) : String(x) < arg ? -1 : String(x) > arg ? 1 : 0)
      tests.push((r) => op === "in" ? list.includes(String(r[col])) : op === "like" ? String(r[col]).startsWith(arg.replace(/[%*]$/, "")) : op === "is" ? r[col] == null : op === "eq" ? cmp(r[col]) === 0 : op === "neq" ? cmp(r[col]) !== 0
        : op === "gte" ? cmp(r[col]) >= 0 : op === "gt" ? cmp(r[col]) > 0 : op === "lte" ? cmp(r[col]) <= 0 : cmp(r[col]) < 0)
    }
    return (r) => tests.every((t) => t(r))
  }
  const database = async (url, method, headers, body) => {
    const table = url.pathname.split("/").pop()
    const rows = (tables[table] ||= [])
    const refused = fail(table, method)
    if (refused) return json({ message: refused, code: "XX000" }, 500)
    const hit = matches(url.searchParams)
    const one = (headers.get("accept") || "").includes("vnd.pgrst.object")
    const answer = (out) => one ? (out.length === 1 ? json(out[0]) : json({ code: "PGRST116", message: "no single row", details: `The result contains ${out.length} rows` }, 406)) : json(out)
    if (method === "GET") {
      let out = rows.filter(hit)
      const order = url.searchParams.get("order")?.split(",")[0].split(".")
      if (order) out = [...out].sort((a, b) => (a[order[0]] < b[order[0]] ? -1 : a[order[0]] > b[order[0]] ? 1 : 0) * (order[1] === "desc" ? -1 : 1))
      const at = Number(url.searchParams.get("offset")) || 0
      return answer(out.slice(at, at + Math.min(1000, Number(url.searchParams.get("limit")) || 1000)))
    }
    if (method === "DELETE") {
      const gone = rows.filter(hit)
      tables[table] = rows.filter((r) => !gone.includes(r))
      log.push({ table, method, rows: gone })
      return json(null, 204)
    }
    if (method === "PATCH") {
      const changed = rows.filter(hit)
      for (const r of changed) Object.assign(r, body)
      return (headers.get("prefer") || "").includes("return=representation") ? answer(changed) : json(null, 204)
    }
    const list = Array.isArray(body) ? body : [body]
    const on = (url.searchParams.get("on_conflict") || (keys[table] || []).join(",")).split(",").filter(Boolean)
    const same = (a) => on.length && rows.find((r) => on.every((c) => r[c] === a[c]))
    if (!(headers.get("prefer") || "").includes("resolution=") && list.some(same)) return json({ code: "23505", message: "duplicate key" }, 409)
    const saved = list.map((r) => { const old = same(r); if (old) return Object.assign(old, r); const n = { id: nextId++, ...r }; rows.push(n); return n })
    log.push({ table, method, rows: list })
    return (headers.get("prefer") || "").includes("return=representation") ? answer(saved) : json(null, 201)
  }
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url ?? String(input))
    const method = (init.method || "GET").toUpperCase()
    const text = init.body == null ? "" : String(init.body)
    const body = text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text
    if (url.hostname === "db.test") return database(url, method, new Headers(init.headers), body)
    const host = Object.keys(hosts).find((h) => url.hostname === h || url.hostname.endsWith(`.${h}`))
    return host ? hosts[host](url, body, init) : json({ error: `no fake for ${url.hostname}` }, 500)
  }
  return { tables, log }
}

export function testEnv(extra = {}) {
  for (const k of ["META_ACCESS_TOKEN", "TIKTOK_ACCESS_TOKEN", "SHIPGOODS_TOKEN", "USE_WINDSOR_REVENUE", "GOOGLE_ADS_ACCOUNTS", "GOOGLE_ADS_REFRESH_TOKEN"]) delete process.env[k]
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://db.test", NEXT_PUBLIC_SUPABASE_ANON_KEY: "x", SUPABASE_SERVICE_KEY: "x", CRON_SECRET: "test-cron", WINDSOR_API_KEY: "x",
    ...Object.fromEntries(["LUMEGLASSES", "BLINKY", "WALSH_FARLEY", "CARTER_COLLINS", "SUSAN_ALLEN", "HELEN_DOWNEY"].map((s) => [`SHOPIFY_TOKEN_${s}`, "x"])), ...extra,
  })
}

export const DOMAIN = { LUMEGLASSES: "xq9pn7-dw", Blinky: "ghvi5a-s0", "Walsh & Farley": "qqs4yc-x4", "Carter & Collins": "96bchi-7v", "Susan & Allen": "k8zygw-y0", "Helen Downey": "0cy1u0-zh" }
const money = (n) => ({ shopMoney: { amount: String(n) } })
export const order = (id, at, paid, refunds = []) => ({
  legacyResourceId: String(id), createdAt: at, test: false, cancelledAt: null, displayFinancialStatus: "PAID", totalPriceSet: money(paid), totalReceivedSet: money(paid),
  refunds: refunds.map((r) => ({ legacyResourceId: String(r.id), createdAt: r.at, totalRefundedSet: money(r.amount), transactions: { nodes: [] } })),
})
// stores: { name: pages of orders | "down" | "hangs" }. Every other question a store gets is answered with nothing.
export const fakeShopify = (stores, seen = []) => (url, body) => {
  const name = Object.keys(DOMAIN).find((s) => url.hostname.startsWith(DOMAIN[s]))
  seen.push(name)
  const pages = stores[name] ?? [[]]
  if (pages === "down") return json({ errors: "Unavailable Shop" }, 402)
  if (pages === "hangs") return new Promise(() => {})
  if (/ianaTimezone/.test(body.query)) return json({ data: { shop: { ianaTimezone: "UTC" } } })
  if (!/totalReceivedSet/.test(body.query)) return json({ errors: [{ message: "not in this test" }] })
  const at = Number(body.variables.after) || 0
  const nodes = typeof pages === "function" ? pages(at) : pages[at]
  return json({ data: { orders: { nodes, pageInfo: { hasNextPage: typeof pages === "function" || at + 1 < pages.length, endCursor: String(at + 1) } } } })
}
