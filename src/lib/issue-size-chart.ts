// USAdrop "Size" issues → our size chart becomes the supplier's chart, automatically (owner, 14 Dec 2026: "when
// supplier gives us an accurate size chart we change ours to the exact size chart the supplier gives us … do this
// automatically"). Runs in the 15-minute cases run (case-run.ts).
//   1. A Size issue with a new photo from USAdrop → Claude reads the SUPPLIER's chart from it (numbers copied, never
//      estimated; our own chart in the same screenshot is ignored).
//   2. Their sizes are matched to ours: same number of sizes → smallest to smallest; otherwise by the same label.
//      Anything else → nothing changes, the issue goes to Keano.
//   3. The chart is written to the product (metaobject, or the product metafield where the store's size_chart type
//      belongs to another app; see size-chart.ts) and the size mapping is posted on the issue so USAdrop ships by it.
// A message from the dashboard starting "Size chart" marks the photos before it as done (no repeats), "saved" ones too.
import Anthropic from "@anthropic-ai/sdk"
import { getServiceClient } from "./supabase"
import { gql } from "./variant-images"
import { SIZE, SIZE_CHART_MODEL, useMetafield, validate, writeSupplierChart, type Chart } from "./size-chart"
import type { IssueMessage, SupplierIssue } from "./supplier-issues"

const BUCKET = "supplier-issues"
const BY = "Dashboard"
const MARK = "Size chart"

const PROMPT = `You read a clothing supplier's size chart from a screenshot.
The screenshot can also show the shop's own size chart (usually with the product title, an IN/CM switch, or body measurements like Chest/Waist/Hips). Ignore the shop's chart. Read only the supplier's chart (often marked "supplier", with factory labels like "170/M" or "M(170)", garment measurements like Shoulder/Bust/Length/Sleeve).

Return JSON only:
{"found": true, "columns": ["Shoulder", "Chest", "Length", "Sleeve"], "rows": [["170/M", "47", "113", "73", "60.7"]]}
or {"found": false}

Rules:
- Copy every number exactly as written. Never estimate or invent. If you cannot tell which chart is the supplier's, or cannot read it, return {"found": false}.
- Centimetres. If the chart is only in inches, convert (x 2.54, one decimal).
- The first cell of each row is the supplier's size label exactly as written. Rows from smallest to largest, as in the chart.
- Columns: short English names (Shoulder, Chest, Waist, Hips, Length, Sleeve, Inseam, Thigh). "Bust" on a garment chart = "Chest". Leave out the size column itself and weight/height advice.
- Every row has exactly one value per column.`

export type Read = { columns: string[]; rows: string[][] }

export async function readChart(client: Anthropic, url: string): Promise<Read | null> {
  const res = await client.messages.create({
    model: SIZE_CHART_MODEL,
    max_tokens: 1500,
    system: PROMPT,
    messages: [{ role: "user", content: [{ type: "image", source: { type: "url", url } }, { type: "text", text: "Read the supplier's size chart." }] }],
  } as unknown as Anthropic.MessageCreateParamsNonStreaming)
  if ((res.stop_reason as string) === "refusal") return null
  const out = res.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("")
  try {
    const j = JSON.parse(out.match(/\{[\s\S]*\}/)?.[0] || "null")
    if (!j?.found || !Array.isArray(j.columns) || !Array.isArray(j.rows)) return null
    const columns = j.columns.map((c: unknown) => String(c).trim()).filter(Boolean)
    const rows = (j.rows as unknown[]).filter((r): r is unknown[] => Array.isArray(r) && r.length === columns.length + 1).map((r) => r.map((c) => String(c).trim()))
    return columns.length && rows.length >= 2 ? { columns, rows } : null
  } catch {
    return null
  }
}

// Our label for each supplier row (null = a size we don't sell), or null when the match isn't clear
export function mapSizes(sup: string[], ours: string[]): (string | null)[] | null {
  if (sup.length === ours.length) return ours.slice() // smallest to smallest
  const norm = (s: string) => s.trim().toUpperCase().replace(/^\d+\s*\/\s*/, "").replace(/\s*\(\d+\)$/, "").replace(/^XXL$/, "2XL").replace(/^XXXL$/, "3XL")
  const byLabel = sup.map((s) => ours.find((o) => o.trim().toUpperCase() === norm(s)) || null)
  return ours.every((o) => byLabel.includes(o)) ? byLabel : null
}

export async function addMessage(it: SupplierIssue, text: string, toOwner = false) {
  const msgs: IssueMessage[] = [...(it.messages || []), { by: BY, text, at: new Date().toISOString() }]
  const patch: Record<string, unknown> = { messages: msgs, updated_at: new Date().toISOString() }
  if (toOwner) patch.status = "waiting_owner"
  await getServiceClient().from("supplier_issues").update(patch).eq("id", it.id)
}

export async function syncIssueSizeCharts(): Promise<{ checked: number; updated: string[]; flagged: string[]; errors: string[] }> {
  const out = { checked: 0, updated: [] as string[], flagged: [] as string[], errors: [] as string[] }
  if (!process.env.ANTHROPIC_API_KEY) return { ...out, errors: ["ANTHROPIC_API_KEY is not set"] }
  const db = getServiceClient()
  const { data } = await db.from("supplier_issues").select("*").eq("problem", "Size").neq("status", "resolved").limit(50)
  const client = new Anthropic()
  for (const it of (data || []) as SupplierIssue[]) {
    // Done = the chart is on the store ("updated"), saved in the product field while the store can't show it ("saved"), or
    // nothing could change ("not changed"). Only USAdrop photos after that start a new read (audit, 20 Dec 2026: a
    // "saved" chart was read again by Claude and written to Shopify every 15 minutes, and a slightly different reading
    // could change the chart each time).
    const mine = (it.messages || []).filter((m) => m.by === BY && m.text.startsWith(MARK))
    const done = mine.map((m) => m.at).sort().pop() || ""
    // A "saved" message already went out since the last final one: not a second one (as before)
    const lastFinal = mine.filter((m) => !m.text.startsWith(`${MARK} saved`)).map((m) => m.at).sort().pop() || ""
    const savedBefore = mine.some((m) => m.text.startsWith(`${MARK} saved`) && m.at > lastFinal)
    const photos = (it.photos || []).filter((p) => p.by === "USAdrop" && p.kind !== "alternative" && p.kind !== "rejected" && p.uploaded_at > done)
    if (!photos.length || !it.product_id) continue
    out.checked++
    const label = `#${it.id} ${it.product_name.slice(0, 60)}`
    try {
      const gid = `gid://shopify/Product/${it.product_id}`
      const d = await gql(it.store, `query($id: ID!) { product(id: $id) { handle title options { name values } } }`, { id: gid })
      const sizeOpt = d.product && (d.product.options as { name: string; values: string[] }[]).find((o) => SIZE.test(o.name.trim()))
      if (!sizeOpt) { await addMessage(it, `${MARK} not changed: the product has no size option.`, true); out.flagged.push(label); continue }
      let read: Read | null = null
      for (const p of [...photos].reverse()) {
        const { data: s } = await db.storage.from(BUCKET).createSignedUrl(p.path, 600)
        if (s?.signedUrl) read = await readChart(client, s.signedUrl)
        if (read) break
      }
      if (!read) { await addMessage(it, `${MARK} not changed: no readable supplier size chart in the photos.`); out.flagged.push(label); continue }
      const ours = sizeOpt.values
      const map = mapSizes(read.rows.map((r) => r[0]), ours)
      if (!map) {
        await addMessage(it, `${MARK} not changed: the supplier's sizes (${read.rows.map((r) => r[0]).join(", ")}) don't line up with ours (${ours.join(", ")}). Keano decides.`, true)
        out.flagged.push(label); continue
      }
      const pairs = read.rows.map((r, i) => ({ ours: map[i], sup: r[0], values: r.slice(1) })).filter((x) => x.ours)
      const chart: Chart | null = validate({ found: true, columns: read.columns, rows: pairs.map((x) => [x.ours, ...x.values]) }, ours)
      if (!chart) { await addMessage(it, `${MARK} not changed: the supplier's chart has values that aren't plain numbers.`, true); out.flagged.push(label); continue }
      const where = await writeSupplierChart(it.store, gid, d.product.handle, d.product.title, chart)
      const ship = pairs.sort((a, b) => ours.indexOf(a.ours!) - ours.indexOf(b.ours!)).map((x) => `${x.ours} = ${x.sup}`).join(", ")
      // Saved in custom.supplier_size_chart on a store whose theme doesn't read it yet: the shop still shows the old
      // chart, so the message says only the mapping and Keano sees it as not shown yet (never claim what isn't live)
      const shown = where === "metaobject" || useMetafield(it.store)
      if (shown) await addMessage(it, `${MARK} updated to your chart (${chart.columns.join(", ")}, cm). Ship by this size mapping from now on: ${ship}.`)
      else if (!savedBefore) await addMessage(it, `${MARK} saved from your chart (${chart.columns.join(", ")}, cm). Ship by this size mapping from now on: ${ship}.`)
      ;(shown ? out.updated : out.flagged).push(`${label}: ${ship}${shown ? "" : " (saved, not shown on the store yet: theme access missing)"}`)
    } catch (e) {
      out.errors.push(`${label}: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300))
    }
  }
  return out
}
