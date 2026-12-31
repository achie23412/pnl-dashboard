// USAdrop "Size" issues → our size chart becomes the supplier's chart, automatically (owner, 14 Dec 2026: "when
// supplier gives us an accurate size chart we change ours to the exact size chart the supplier gives us … do this
// automatically"). Runs in the 15-minute cases run (case-run.ts).
//   1. A Size issue with a new photo from USAdrop, in either photo box → Claude reads the SUPPLIER's chart from it (numbers
//      copied, never estimated; our own chart in the same screenshot is ignored).
//   2. Their sizes are matched to ours (issue-chart.ts). Every size we sell has one row and the numbers run up → the chart
//      goes on the product by itself. On an order, a photo in the "Alternative" box can be about another item: that one
//      never goes on by itself. Anything else → "Fixes for our products" on USAdrop Issues shows the chart with the
//      match filled in, and Keano approves it there (owner, 30 Dec 2026).
//   3. The chart is written to the product (metaobject, or the product metafield where the store's size_chart type
//      belongs to another app; see size-chart.ts) and the issue says so; USAdrop ships by the size mapping in it. An issue
//      in which we asked for the chart is then done and closes, unless the chart misses a size we sell: USAdrop is asked
//      for it there.
// Read once per photo: the reading is kept on the issue (CHART_READ), and a message from the dashboard starting "Size
// chart" marks the photos before it as done too ("saved" ones as well). Issues without an order that were closed in the
// last week are looked at as well: one was closed before its chart was on the product.
import Anthropic from "@anthropic-ai/sdk"
import { askSonnet } from "./claude-limit"
import { getServiceClient } from "./supabase"
import { gql } from "./variant-images"
import { SIZE, SIZE_CHART_MODEL, useMetafield, validate, writeSupplierChart } from "./size-chart"
import { CHART_READ, chartPhotos, cmOnly, isSure, letterOrNone, listed, matchSizes, pickRows, readNote, rowName, type ChartRead, type Read } from "./issue-chart"
import type { FixState, IssueMessage, IssuePhoto, IssueStatus, SupplierIssue } from "./supplier-issues"

const BUCKET = "supplier-issues"
const BY = "Dashboard"
const MARK = "Size chart"

const PROMPT = `You read a clothing or shoe supplier's size chart from a screenshot.
The screenshot can also show the shop's own size chart (usually with the product title, an IN/CM switch, or body measurements like Chest/Waist/Hips). Ignore the shop's chart. Read only the supplier's chart (often marked "supplier", with factory labels like "170/M" or "M(170)", garment measurements like Shoulder/Bust/Length/Sleeve, or for shoes a table with US / UK / EU sizes and the foot length).

Return JSON only:
{"found": true, "columns": ["Shoulder", "Chest", "Length", "Sleeve"], "rows": [["170/M", "47", "113", "73", "60.7"]]}
or {"found": false}

Rules:
- Copy every number exactly as written. Never estimate or invent. If you cannot tell which chart is the supplier's, or cannot read it, return {"found": false}.
- Centimetres. A cell with both units ("102 / 40.16", CM / INCH): only the cm number. Two columns for the same measure, one in inches and one in cm: only the cm column. If the chart is only in inches, convert (x 2.54, one decimal).
- The first cell of each row is the supplier's size label exactly as written. Rows from smallest to largest, as in the chart. Every row you can see, also when the photo is cut off; never add a row that isn't in it.
- Columns: short English names, keeping what tells two columns apart (Shoulder, Chest, Waist, Hips, Length, Sleeve, Inseam, Thigh, Knee width, Hem width, Foot length, Cropped length, Full length). "Bust" on a garment chart = "Chest". Leave out the size column itself and weight/height advice.
- A shoe table with sizes of several countries: the first cell is the number in the table's first size column, and every country is also a column of its own, named exactly "US", "UK", "EU" or "AU", with only the number ("6.5"), before the measurements.
- Separate tables for men and women: read only the one for the product in the message.
- Every row has exactly one value per column.`

// Throws when Claude gives no whole answer (tried again next run); null = this photo shows no supplier chart
export async function readChart(client: Anthropic, url: string, title: string): Promise<Read | null> {
  const res = await askSonnet(client, {
    model: SIZE_CHART_MODEL,
    max_tokens: 8000, // a shoe table has 26 rows; 1,500 also had to hold the thinking and cut it off
    output_config: { effort: "low" },
    system: PROMPT,
    messages: [{ role: "user", content: [{ type: "image", source: { type: "url", url } }, { type: "text", text: `The product: ${title}\nRead the supplier's size chart.` }] }],
  } as unknown as Anthropic.MessageCreateParamsNonStreaming)
  if ((res.stop_reason as string) === "refusal") return null
  if (res.stop_reason === "max_tokens") throw new Error("the size chart was cut off while reading")
  const out = res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("")
  try {
    const j = JSON.parse(out.match(/\{[\s\S]*\}/)?.[0] || "null")
    if (!j?.found || !Array.isArray(j.columns) || !Array.isArray(j.rows)) return null
    const columns = j.columns.map((c: unknown) => String(c).trim()).filter(Boolean)
    const rows = (j.rows as unknown[]).filter((r): r is unknown[] => Array.isArray(r) && r.length === columns.length + 1).map((r) => r.map((c) => String(c).trim()))
    if (!columns.length || rows.length < 2 || rows.length !== j.rows.length) return null
    const read = cmOnly({ columns, rows })
    // Two rows with the same name: two tables read as one, nobody can tell which is which
    return new Set(rows.map((_, i) => rowName(read, i))).size === rows.length ? read : null
  } catch {
    return null
  }
}
export const reader = () => new Anthropic({ timeout: 40_000, maxRetries: 0 }) // the next run tries again

// The newest photo with a readable chart
export async function readPhotos(client: Anthropic, photos: IssuePhoto[], title: string): Promise<(Read & { photo: string }) | null> {
  for (const p of [...photos].reverse()) {
    const { data: s } = await getServiceClient().storage.from(BUCKET).createSignedUrl(p.path, 600)
    const read = s?.signedUrl ? await readChart(client, s.signedUrl, title) : null
    if (read) return { ...read, photo: p.path }
  }
  return null
}

// A message from the dashboard, the state of a fix and the status in one save. The issue is read again first: USAdrop or
// Keano may have written something while the chart was read.
export async function saveIssue(id: number, x: { text?: string; status?: IssueStatus; fixes?: (f: Record<string, FixState>) => void }) {
  const db = getServiceClient(), now = new Date().toISOString()
  const cur = await db.from("supplier_issues").select("messages,product_fixes,status").eq("id", id).maybeSingle()
  if (cur.error || !cur.data) throw new Error(cur.error?.message || "issue not found")
  const patch: Record<string, unknown> = {}
  if (x.text) patch.messages = [...((cur.data.messages as IssueMessage[]) || []), { by: BY, text: x.text, at: now }]
  if (x.fixes) { const f = { ...((cur.data.product_fixes as Record<string, FixState>) || {}) }; x.fixes(f); patch.product_fixes = f }
  if (x.status && cur.data.status !== "resolved") patch.status = x.status // a closed issue stays closed
  if (x.text || patch.status) patch.updated_at = now
  const { error } = await db.from("supplier_issues").update(patch).eq("id", id)
  if (error) throw new Error(error.message)
}

// We asked USAdrop for its size chart on this issue
const askedForChart = (it: SupplierIssue) => (it.messages || []).some((m) => m.by !== BY && m.by !== "USAdrop" && /size\s*(chart|table)/i.test(m.text))

// Write the matched chart on the product and say it on the issue. Used by the automatic copy and by Approve.
export async function putChart(it: SupplierIssue, p: { gid: string; handle: string; title: string }, read: Read, ours: string[], map: Record<string, string>): Promise<{ what: string; text: string; status?: IssueStatus; shown: boolean } | { error: string }> {
  const rows = pickRows(read, ours, map)
  const chart = validate({ found: true, columns: read.columns, rows }, ours)
  if (!chart || chart.rows.length !== rows.length || chart.columns.length !== read.columns.length) return { error: "the supplier's chart has values that aren't plain numbers" }
  const where = await writeSupplierChart(it.store, p.gid, p.handle, p.title, chart)
  // Saved in custom.supplier_size_chart on a store whose theme doesn't read it yet: the shop still shows the old
  // chart, so the message says only the mapping and Keano sees it as not shown yet (never claim what isn't live)
  const shown = where === "metaobject" || useMetafield(it.store)
  const same = chart.rows.every((r) => map[r[0]] === r[0] || (!!letterOrNone(r[0]) && letterOrNone(map[r[0]]) === letterOrNone(r[0]) && !/\d{3}/.test(map[r[0]]))) // XXL is our 2XL
  const ship = chart.rows.map((r) => `${r[0]} = ${map[r[0]]}`).join(", ")
  const none = ours.filter((o) => !map[o])
  const them = none.length > 1 ? "them" : "it"
  // With an order USAdrop's own question can still be open ("can we ship an S instead?"): the issue stays where it is and
  // USAdrop, who wrote what they don't have, isn't asked again
  const ask = none.length > 0 && !it.order_number
  const text = `${MARK} ${shown ? "updated to" : "saved from"} your chart (${chart.columns.join(", ")}, cm). ${same ? "The sizes are the same as ours." : `Ship by this size mapping from now on: ${ship}.`}${none.length ? ` We also sell ${listed(none)}, and your chart doesn't have ${them}.` : ""}${ask ? ` Please add a photo of the chart with ${them}, or write that you don't have ${them}.` : ""}`
  const what = `Supplier chart ${shown ? "on the store" : "saved on the product, not shown yet (theme access missing)"}: ${chart.rows.map((r) => r[0]).join(", ")}${none.length ? `; not in their chart: ${listed(none)}${ask ? " (USAdrop is asked)" : ""}` : ""}`
  const status: IssueStatus | undefined = ask ? "waiting_supplier" : it.order_number || !shown || !askedForChart(it) ? undefined : "resolved"
  return { what, text, status, shown }
}

const PER_RUN = 4
export async function syncIssueSizeCharts(until = Date.now() + 60_000): Promise<{ checked: number; updated: string[]; flagged: string[]; errors: string[] }> {
  const out = { checked: 0, updated: [] as string[], flagged: [] as string[], errors: [] as string[] }
  if (!process.env.ANTHROPIC_API_KEY) return { ...out, errors: ["ANTHROPIC_API_KEY is not set"] }
  const week = new Date(Date.now() - 7 * 86400000).toISOString()
  const { data, error } = await getServiceClient().from("supplier_issues").select("*").eq("problem", "Size").or(`status.neq.resolved,updated_at.gte.${week}`).limit(100)
  if (error) return { ...out, errors: [error.message] }
  const client = reader()
  for (const it of (data || []) as SupplierIssue[]) {
    const mine = (it.messages || []).filter((m) => m.by === BY && m.text.startsWith(MARK))
    const done = [readNote(it)?.at || "", ...mine.map((m) => m.at)].sort().pop()!
    // A "saved" message already went out since the last final one: not a second one
    const lastFinal = mine.filter((m) => !m.text.startsWith(`${MARK} saved`)).map((m) => m.at).sort().pop() || ""
    const savedBefore = mine.some((m) => m.text.startsWith(`${MARK} saved`) && m.at > lastFinal)
    const photos = chartPhotos(it).filter((p) => p.uploaded_at > done)
    if (!photos.length || !it.product_id || (it.status === "resolved" && it.order_number)) continue
    if (out.checked >= PER_RUN || Date.now() > until) break // the rest next run
    out.checked++
    const label = `#${it.id} ${it.product_name.slice(0, 60)}`
    try {
      const at = new Date().toISOString()
      const gid = `gid://shopify/Product/${it.product_id}`
      const d = await gql(it.store, `query($id: ID!) { product(id: $id) { handle title options { name values } } }`, { id: gid })
      const ours = d.product && (d.product.options as { name: string; values: string[] }[]).find((o) => SIZE.test(o.name.trim()))?.values
      if (!ours) { await saveIssue(it.id, { text: `${MARK} not changed: the product has no size option.`, status: "waiting_owner" }); out.flagged.push(label); continue }
      const read = await readPhotos(client, photos, d.product.title)
      if (!read) {
        // Photos of another item in the "Alternative" box are no size chart: nothing to say, unless a chart was asked for
        const say = askedForChart(it) || photos.some((p) => p.kind !== "alternative")
        await saveIssue(it.id, {
          fixes: (f) => { (f as Record<string, unknown>)[CHART_READ] = { at, photo: null, ours } satisfies ChartRead },
          ...(say ? { text: `${MARK} not changed: we can't read a size chart in your photos.${it.order_number ? "" : " Please add a photo of the whole chart, with every size."}`, ...(it.order_number ? {} : { status: "waiting_supplier" as const }) } : {}),
        })
        if (say) out.flagged.push(label)
        continue
      }
      const note: ChartRead = { at, photo: read.photo, ours, columns: read.columns, rows: read.rows }
      const m = matchSizes(read, ours, it.store, d.product.title)
      const before = it.product_fixes?.["size-chart"]?.status
      const ofOurs = !it.order_number || photos.find((p) => p.path === read.photo)?.kind !== "alternative"
      const r = ofOurs && isSure(read, m) && before !== "rejected" ? await putChart(it, { gid, handle: d.product.handle, title: d.product.title }, read, ours, m.map) : null
      if (r && !("error" in r)) {
        await saveIssue(it.id, {
          ...(r.shown || !savedBefore ? { text: r.text } : {}), status: r.status,
          fixes: (f) => { (f as Record<string, unknown>)[CHART_READ] = note; f["size-chart"] = { status: "approved", at, auto: true, mapping: m.map, applied: { at: new Date().toISOString(), what: r.what } } },
        })
        ;(r.shown ? out.updated : out.flagged).push(`${label}: ${r.what}`)
      } else {
        // Keano decides on the page: a new chart, so an earlier decision about the old one goes
        await saveIssue(it.id, { status: it.decision === "pending" ? "waiting_owner" : undefined, fixes: (f) => { (f as Record<string, unknown>)[CHART_READ] = note; delete f["size-chart"] } })
        out.flagged.push(label)
      }
    } catch (e) {
      out.errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300))
    }
  }
  return out
}
