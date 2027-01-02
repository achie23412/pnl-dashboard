// Lets a test run the real server code ("@/..." imports) with a fake database and fake Shopify: nothing leaves this
// computer. stub(module, names) replaces a module; each name then calls app[name], which the test fills in.
// Import this first, then `await load("src/...")`.
import { createRequire, registerHooks } from "node:module"
import { existsSync, readFileSync } from "node:fs"
import { fileURLToPath, pathToFileURL } from "node:url"

const ROOT = process.env.APP_ROOT ? pathToFileURL(`${process.env.APP_ROOT}/`).href : new URL("../../", import.meta.url).href
export const app = (globalThis.__app = {})
const stubs = new Map()
export const stub = (name, names) => stubs.set(name, names)
const file = (base) => [".ts", ".tsx", "/index.ts"].map((x) => base + x).find((u) => existsSync(fileURLToPath(u)))

registerHooks({
  resolve(spec, ctx, next) {
    const base = spec.startsWith("@/") ? `${ROOT}src/${spec.slice(2)}` : spec.startsWith("./") || spec.startsWith("../") ? new URL(spec, ctx.parentURL).href : null
    const name = base?.startsWith(`${ROOT}src/`) ? `@/${base.slice(ROOT.length + 4)}` : spec
    if (stubs.has(name)) return { url: `stub:${name}`, shortCircuit: true }
    const hit = base && !/\.m?[jt]sx?$/.test(base) ? file(base) : null
    return next(hit || (/^next\/\w+$/.test(spec) ? `${spec}.js` : spec), ctx)
  },
  load(url, ctx, next) {
    // A page component (.tsx): Node can't read JSX itself
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const ts = createRequire(import.meta.url)("typescript")
      const { outputText } = ts.transpileModule(readFileSync(fileURLToPath(url), "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022", jsx: "react-jsx" } })
      return { format: "module", shortCircuit: true, source: outputText }
    }
    if (!url.startsWith("stub:")) return next(url, ctx)
    return { format: "module", shortCircuit: true, source: stubs.get(url.slice(5)).map((n) => `export ${n === "default" ? "default" : `const ${n} =`} (...a) => globalThis.__app[${JSON.stringify(n)}](...a)`).join("\n") }
  },
})
export const load = (path) => import(`${ROOT}${path}`)

// ---- A small in-memory database with supabase-js's own habits: at most 1,000 rows per read, { error } instead of a throw
// "col", "col->>key", "col->key->>0": a path into a json column; ->> gives text, as the real database does
const get = (row, col) => { const v = col.split(/->>?/).reduce((x, k) => x?.[k], row) ?? null; return col.includes("->>") && v !== null ? String(v) : v }
class Query {
  constructor(db, table) { Object.assign(this, { db, table, tests: [], sort: [], max: 1000, from: 0, op: "select", back: false }) }
  select(cols = "*") { if (this.op === "select") this.cols = cols; else this.back = true; return this }
  update(p) { this.op = "update"; this.patch = p; return this }
  insert(r) { this.op = "insert"; this.rows = [r].flat(); return this }
  upsert(r, o = {}) { this.op = "upsert"; this.rows = [r].flat(); this.key = (o.onConflict || "id").split(","); return this }
  delete() { this.op = "delete"; return this }
  where(f) { this.tests.push(f); return this }
  eq(c, v) { return this.where((r) => get(r, c) === v) }
  neq(c, v) { return this.where((r) => get(r, c) !== v) }
  is(c, v) { return this.where((r) => get(r, c) === v) }
  like(c, v) { return this.where((r) => String(get(r, c)).startsWith(v.replace(/%$/, ""))) } // only "text%"
  in(c, l) { return this.where((r) => l.includes(get(r, c))) }
  gt(c, v) { return this.where((r) => get(r, c) > v) }
  gte(c, v) { return this.where((r) => get(r, c) !== null && get(r, c) >= v) }
  lt(c, v) { return this.where((r) => get(r, c) !== null && get(r, c) < v) }
  lte(c, v) { return this.where((r) => get(r, c) !== null && get(r, c) <= v) }
  not(c, op, v) { return this.where((r) => (op === "is" ? get(r, c) !== v : true)) }
  order(c, o = {}) { this.sort.push([c, o.ascending === false ? -1 : 1]); return this }
  limit(n) { this.max = Math.min(1000, n); return this }
  range(a, b) { this.from = a; this.max = Math.min(1000, b - a + 1); return this }
  single() { this.one = true; return this }
  maybeSingle() { this.one = this.maybe = true; return this } // no row = null, not an error
  run() {
    const bad = this.db.fail?.(this)
    if (bad) return { data: null, error: { message: bad } }
    const all = (this.db.tables[this.table] ||= [])
    const hit = () => all.filter((r) => this.tests.every((t) => t(r)))
    let out
    if (this.op === "insert") { let id = Math.max(0, ...all.map((x) => x.id || 0)); out = this.rows.map((r) => ({ id: ++id, ...r })); all.push(...out) }
    else if (this.op === "upsert") {
      out = this.rows.map((r) => { const old = all.find((x) => this.key.every((k) => x[k] === r[k])); if (old) return Object.assign(old, r); all.push({ ...r }); return r })
    } else if (this.op === "update") { out = hit(); for (const r of out) Object.assign(r, this.patch) }
    else if (this.op === "delete") { out = hit(); this.db.tables[this.table] = all.filter((r) => !out.includes(r)) }
    else {
      out = hit()
      for (const [c, d] of this.sort.slice().reverse()) out = out.slice().sort((a, b) => (get(a, c) > get(b, c) ? 1 : get(a, c) < get(b, c) ? -1 : 0) * d)
      out = out.slice(this.from, this.from + this.max)
    }
    out = structuredClone(out)
    for (const m of String(this.cols || "").matchAll(/(\w+):(\w+(?:->>?\w+)+)/g)) for (const r of out) r[m[1]] = get(r, m[2])
    return this.one ? { data: out[0] ?? null, error: out[0] || this.maybe ? null : { message: "no row" } } : { data: out, count: out.length, error: null }
  }
  then(ok, no) { return Promise.resolve().then(() => this.run()).then(ok, no) }
}
export const fakeDb = (tables, fail) => ({ tables, fail, from(t) { return new Query(this, t) } })
