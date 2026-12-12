// Minimal .xlsx reader (server only, no dependency): the first sheet as rows of strings.
// An .xlsx file is a zip; we read its central directory, inflate the two XML parts we need
// (shared strings + first worksheet) and pull the cell values out. Numbers stay as written
// (dates are Excel serial numbers: see excelDate).
import { inflateRawSync } from "zlib"

function unzip(buf: Buffer): Map<string, Buffer> {
  const out = new Map<string, Buffer>()
  // End of central directory: signature 0x06054b50, within the last 64 KB
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error("Not an .xlsx file (no zip directory found)")
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32)
    const local = buf.readUInt32LE(p + 42)
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen)
    const lName = buf.readUInt16LE(local + 26), lExtra = buf.readUInt16LE(local + 28)
    const start = local + 30 + lName + lExtra
    const data = buf.subarray(start, start + csize)
    if (method === 0) out.set(name, data)
    else if (method === 8) out.set(name, inflateRawSync(data))
    p += 46 + nameLen + extraLen + commentLen
  }
  return out
}

const decode = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d))).replace(/&amp;/g, "&")
const textOf = (xml: string) => Array.from(xml.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((m) => decode(m[1])).join("")
const colIndex = (ref: string) => {
  const letters = ref.replace(/\d+/g, "")
  let n = 0
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64)
  return n - 1
}

export function readXlsx(buf: Buffer): string[][] {
  const files = unzip(buf)
  const shared: string[] = []
  const ss = files.get("xl/sharedStrings.xml")
  if (ss) for (const m of Array.from(ss.toString("utf8").matchAll(/<si>([\s\S]*?)<\/si>/g))) shared.push(textOf(m[1]))
  const sheetName = Array.from(files.keys()).filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/.test(k)).sort()[0]
  if (!sheetName) throw new Error("No worksheet in this file")
  const xml = files.get(sheetName)!.toString("utf8")
  const rows: string[][] = []
  for (const r of Array.from(xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g))) {
    const row: string[] = []
    for (const c of Array.from(r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g))) {
      const attrs = c[1], body = c[2] || ""
      const ref = (attrs.match(/r="([A-Z]+\d+)"/) || [])[1]
      const type = (attrs.match(/t="(\w+)"/) || [])[1]
      const v = (body.match(/<v>([\s\S]*?)<\/v>/) || [])[1]
      const val = type === "s" ? shared[Number(v)] ?? "" : type === "inlineStr" ? textOf(body) : v != null ? decode(v) : ""
      const i = ref ? colIndex(ref) : row.length
      while (row.length < i) row.push("")
      row[i] = val
    }
    rows.push(row)
  }
  return rows
}

// Excel serial date (1900 system) → YYYY-MM-DD; also accepts a written date
export function excelDate(v: string | undefined): string | null {
  if (!v) return null
  const n = Number(v)
  if (Number.isFinite(n) && n > 20000 && n < 80000) return new Date(Math.round((n - 25569) * 86400000)).toISOString().slice(0, 10)
  const t = Date.parse(v)
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null
}
