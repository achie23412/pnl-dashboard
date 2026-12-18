// Size chart notes that name one unit (owner, 18 Dec 2026: the W&F penny loafers chart said "Foot length in
// centimetres" while its IN / CM switch showed inches). The note under a chart (size_chart metaobject field "advice",
// rich text) stays the same in both views, so it must not name a unit. Only those sentences change; the sizes and
// measurements are never touched. Helen Downey's charts (product metafield) have no note.
import { gql } from "@/lib/variant-images"
import { chartType, useMetafield } from "@/lib/size-chart"

const UNIT = "(?:centimetres|centimeters|cm|inches)"
// "Foot length in centimetres, with UK sizes." → "Foot length in CM or IN (switch above), with UK sizes."
// (?!…or IN): a note already rewritten is left as it is
const NAMED = new RegExp(`\\b(Foot length|Measurements|All measurements|Garment measurements|Body measurements)\\s+(?:are\\s+)?(?:shown\\s+|given\\s+)?in\\s+${UNIT}\\b(?!\\s+or\\s+IN)`, "gi")
// "laid flat and measured, in cm." → "laid flat and measured."
const TRAILING = new RegExp(`,\\s*in\\s+${UNIT}\\b(?!\\s+or\\s+IN)`, "gi")

export function neutralNote(text: string): string {
  return text.replace(NAMED, "$1 in CM or IN (switch above)").replace(TRAILING, "")
}

type RichNode = { type?: string; value?: string; children?: RichNode[] }
const mapText = (n: RichNode, f: (s: string) => string): RichNode => ({ ...n, ...(typeof n.value === "string" ? { value: f(n.value) } : {}), ...(n.children ? { children: n.children.map((c) => mapText(c, f)) } : {}) })
const plain = (n: RichNode): string => (typeof n.value === "string" ? n.value : "") + (n.children || []).map(plain).join(n.type === "root" ? "\n" : "")

export type NoteFix = { id: string; handle: string; title: string; from: string; to: string }

export async function chartNotesToFix(store: string): Promise<NoteFix[]> {
  if (useMetafield(store)) return []
  const out: NoteFix[] = []
  for (let after: string | null = null, i = 0; i < 20; i++) {
    const d: { metaobjects: { nodes: { id: string; handle: string; title: { value: string } | null; advice: { value: string } | null }[]; pageInfo: { hasNextPage: boolean; endCursor: string } } } = await gql(store,
      `query($t: String!, $a: String) { metaobjects(type: $t, first: 250, after: $a) { nodes { id handle title: field(key: "title") { value } advice: field(key: "advice") { value } } pageInfo { hasNextPage endCursor } } }`,
      { t: chartType(store), a: after })
    for (const n of d.metaobjects.nodes) {
      if (!n.advice?.value) continue
      let doc: RichNode
      try { doc = JSON.parse(n.advice.value) } catch { continue }
      const from = plain(doc).trim()
      const to = plain(mapText(doc, neutralNote)).trim()
      if (from !== to) out.push({ id: n.id, handle: n.handle, title: n.title?.value || n.handle, from, to })
    }
    if (!d.metaobjects.pageInfo.hasNextPage) break
    after = d.metaobjects.pageInfo.endCursor
  }
  return out
}

// Rewrites the notes of these charts (metaobject ids), then reads each back
export async function fixChartNotes(store: string, ids: string[]): Promise<{ id: string; ok: boolean; note?: string; error?: string }[]> {
  const res: { id: string; ok: boolean; note?: string; error?: string }[] = []
  for (const id of ids) {
    try {
      const cur: { metaobject: { advice: { value: string } | null } | null } = await gql(store, `query($id: ID!) { metaobject(id: $id) { advice: field(key: "advice") { value } } }`, { id })
      if (!cur.metaobject?.advice?.value) { res.push({ id, ok: false, error: "no note" }); continue }
      const doc = mapText(JSON.parse(cur.metaobject.advice.value), neutralNote)
      const u: { metaobjectUpdate: { userErrors: { message: string }[] } } = await gql(store, `mutation($id: ID!, $m: MetaobjectUpdateInput!) { metaobjectUpdate(id: $id, metaobject: $m) { userErrors { message } } }`, { id, m: { fields: [{ key: "advice", value: JSON.stringify(doc) }] } })
      if (u.metaobjectUpdate.userErrors?.length) { res.push({ id, ok: false, error: u.metaobjectUpdate.userErrors.map((e) => e.message).join("; ") }); continue }
      const back: { metaobject: { advice: { value: string } | null } | null } = await gql(store, `query($id: ID!) { metaobject(id: $id) { advice: field(key: "advice") { value } } }`, { id })
      const note = back.metaobject?.advice?.value ? plain(JSON.parse(back.metaobject.advice.value)).trim() : ""
      res.push({ id, ok: !!note && note === neutralNote(note), note })
    } catch (e) {
      res.push({ id, ok: false, error: e instanceof Error ? e.message : String(e) })
    }
  }
  return res
}
