// Size charts that read wrong (owner, 18 Dec 2026, W&F penny loafers): a note that names one unit ("Foot length in
// centimetres" under a chart switched to IN), and a column that repeats the size label (SIZE "UK 3.5 / EU 36" next to
// an EU column "36"). The rules are in chart-clean.ts. Sizes and measurements are never changed. Helen Downey's charts
// (product metafield) have no note.
import { gql } from "@/lib/variant-images"
import { chartType, useMetafield } from "@/lib/size-chart"
import { neutralNote, dropRepeatedColumns } from "@/lib/chart-clean"

type RichNode = { type?: string; value?: string; children?: RichNode[] }
const mapText = (n: RichNode, f: (s: string) => string): RichNode => ({ ...n, ...(typeof n.value === "string" ? { value: f(n.value) } : {}), ...(n.children ? { children: n.children.map((c) => mapText(c, f)) } : {}) })
const plain = (n: RichNode): string => (typeof n.value === "string" ? n.value : "") + (n.children || []).map(plain).join(n.type === "root" ? "\n" : "")

export type NoteFix = { id: string; handle: string; title: string; from: string; to: string; dropColumns: string[] }
const rowsOf = (v: string | undefined) => (v || "").split("\n").filter((l) => l.trim()).map((l) => l.split("|"))
const colsOf = (v: string | undefined): string[] => { try { const c = JSON.parse(v || "[]"); return Array.isArray(c) ? c : [] } catch { return [] } }

export async function chartNotesToFix(store: string): Promise<NoteFix[]> {
  if (useMetafield(store)) return []
  const out: NoteFix[] = []
  for (let after: string | null = null, i = 0; i < 20; i++) {
    const d: { metaobjects: { nodes: { id: string; handle: string; title: { value: string } | null; advice: { value: string } | null; columns: { value: string } | null; rows: { value: string } | null }[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await gql(store,
      `query($t: String!, $a: String) { metaobjects(type: $t, first: 250, after: $a) { nodes { id handle title: field(key: "title") { value } advice: field(key: "advice") { value } columns: field(key: "columns") { value } rows: field(key: "rows") { value } } pageInfo { hasNextPage endCursor } } }`,
      { t: chartType(store), a: after })
    for (const n of d.metaobjects.nodes) {
      let from = "", to = ""
      try { const doc: RichNode = JSON.parse(n.advice?.value || "null"); if (doc) { from = plain(doc).trim(); to = plain(mapText(doc, neutralNote)).trim() } } catch { /* no readable note */ }
      const { dropped } = dropRepeatedColumns(colsOf(n.columns?.value), rowsOf(n.rows?.value))
      if (from !== to || dropped.length) out.push({ id: n.id, handle: n.handle, title: n.title?.value || n.handle, from, to, dropColumns: dropped })
    }
    if (!d.metaobjects.pageInfo.hasNextPage) break
    after = d.metaobjects.pageInfo.endCursor
  }
  return out
}

// Rewrites these charts (metaobject ids): the note without a unit, repeated columns out; then reads each back
export async function fixChartNotes(store: string, ids: string[]): Promise<{ id: string; ok: boolean; note?: string; columns?: string[]; error?: string }[]> {
  type Mo = { metaobject: { advice: { value: string } | null; columns: { value: string } | null; rows: { value: string } | null } | null }
  const read = (id: string): Promise<Mo> => gql(store, `query($id: ID!) { metaobject(id: $id) { advice: field(key: "advice") { value } columns: field(key: "columns") { value } rows: field(key: "rows") { value } } }`, { id })
  const res: { id: string; ok: boolean; note?: string; columns?: string[]; error?: string }[] = []
  for (const id of ids) {
    try {
      const cur = (await read(id)).metaobject
      if (!cur) { res.push({ id, ok: false, error: "chart not found" }); continue }
      const fields: { key: string; value: string }[] = []
      if (cur.advice?.value) {
        const before = JSON.parse(cur.advice.value) as RichNode
        const after = mapText(before, neutralNote)
        if (plain(after) !== plain(before)) fields.push({ key: "advice", value: JSON.stringify(after) })
      }
      const c = dropRepeatedColumns(colsOf(cur.columns?.value), rowsOf(cur.rows?.value))
      if (c.dropped.length) fields.push({ key: "columns", value: JSON.stringify(c.columns) }, { key: "rows", value: c.rows.map((r) => r.join("|")).join("\n") })
      if (fields.length) {
        const u: { metaobjectUpdate: { userErrors: { message: string }[] } } = await gql(store, `mutation($id: ID!, $m: MetaobjectUpdateInput!) { metaobjectUpdate(id: $id, metaobject: $m) { userErrors { message } } }`, { id, m: { fields } })
        if (u.metaobjectUpdate.userErrors?.length) { res.push({ id, ok: false, error: u.metaobjectUpdate.userErrors.map((e) => e.message).join("; ") }); continue }
      }
      const back = (await read(id)).metaobject
      const note = back?.advice?.value ? plain(JSON.parse(back.advice.value)).trim() : ""
      const cols = colsOf(back?.columns?.value)
      const clean = note === neutralNote(note) && !dropRepeatedColumns(cols, rowsOf(back?.rows?.value)).dropped.length
      res.push({ id, ok: clean, note, columns: cols })
    } catch (e) {
      res.push({ id, ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return res
}
