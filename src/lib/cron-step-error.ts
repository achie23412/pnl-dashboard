// Did one step of a scheduled run fail? (audit, 20 Dec 2026) Several jobs catch each step's error and answer HTTP 200
// with it one level down, so the run was saved as OK and no to-do came: gmc's { watch, sync, queue }, warm's syncs and
// its warmed[] pages, refund-check's { imported, pnl, link }, qc-check's { slack }. Looked at, one level down:
// - a step that is { error: "…" }                              → "<step>: <error>"
// - a list of per-store / per-page results with { error: "…" } → "<step> <store or url>: <error>"
//   (items with their own ok flag are item results the job reports on purpose, e.g. a listing that can't get its
//   Shopify draft yet or a coach image already sent today: not a failed run)
// - warm's warmed[] page that answered HTTP 400 or higher         → "warmed <url>: HTTP <status>"
// Anything else (counts, "skipped", "paused", lists of error strings, a status word) is not a failure here.
// `own`: steps with their own Automations line (coach-report's "unusual"), left to that line.
type Obj = Record<string, unknown>
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x)
const errorOf = (x: unknown): string | null => (isObj(x) && typeof x.error === "string" && x.error.trim() ? x.error : null)

export function stepError(body: unknown, own: string[] = []): string | null {
  if (!isObj(body)) return null
  for (const [step, value] of Object.entries(body)) {
    if (step === "error" || own.includes(step)) continue
    const e = errorOf(value)
    if (e) return `${step}: ${e}`
    if (!Array.isArray(value)) continue
    for (const item of value) {
      if (!isObj(item)) continue
      const name = [item.store, item.url].find((x): x is string => typeof x === "string" && !!x)
      const where = name ? `${step} ${name}` : step
      const ie = "ok" in item ? null : errorOf(item)
      // warm only stops WAITING for a slow page after 40 s; the page itself keeps running and fills its cache, so a
      // timeout there is no failure (else warm would raise a to-do most hours)
      if (ie && !(step === "warmed" && /timeout|timed out|aborted/i.test(ie))) return `${where}: ${ie}`
      if (step === "warmed" && typeof item.status === "number" && item.status >= 400) return `${where}: HTTP ${item.status}`
    }
  }
  return null
}
