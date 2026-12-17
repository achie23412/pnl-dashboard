// Minimal .xlsx / .csv reader (browser or Node 18+, no dependency): the first sheet as rows of text. Made for the
// supplier's "import the filled-in file" on Ready for Quotation (Becky-USAdrop, 17 Dec 2026: "fill in the prices in the
// exported file and then import it directly back into the dashboard, eliminating the need for manual, line-by-line
// entry"). The partner of xlsx-write.ts. An .xlsx is a zip; Excel compresses its parts with deflate, which the
// built-in DecompressionStream reads. Old binary .xls files aren't read (save as .xlsx or .csv).

export type SheetRows = { row: number; cells: string[] }[]

const u16 = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8)
const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

// name → file bytes, for the parts we ask for
async function unzip(buf: Uint8Array, want: (name: string) => boolean): Promise<Map<string, Uint8Array>> {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (u32(buf, i) === 0x06054b50) { eocd = i; break }
  if (eocd < 0) throw new Error("This isn't an .xlsx file (save it as Excel Workbook .xlsx or as .csv)")
  const count = u16(buf, eocd + 10)
  let p = u32(buf, eocd + 16)
  const out = new Map<string, Uint8Array>()
  const dec = new TextDecoder()
  for (let n = 0; n < count && u32(buf, p) === 0x02014b50; n++) {
    const method = u16(buf, p + 10), size = u32(buf, p + 20)
    const nameLen = u16(buf, p + 28), extraLen = u16(buf, p + 30), commentLen = u16(buf, p + 32)
    const local = u32(buf, p + 42)
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nameLen))
    p += 46 + nameLen + extraLen + commentLen
    if (!want(name)) continue
    const start = local + 30 + u16(buf, local + 26) + u16(buf, local + 28)
    const raw = buf.subarray(start, start + size)
    if (method === 0) out.set(name, raw)
    else if (method === 8) out.set(name, await inflate(raw))
    else throw new Error(`The file uses a zip method this page can't read (${method}); save it again as .xlsx or .csv`)
  }
  return out
}

const decode = (s: string) => s
  .replace(/_x([0-9A-Fa-f]{4})_/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
  .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&")
const attr = (tag: string, name: string) => tag.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`))?.[1] ?? null
// All <t> texts inside one string item (rich text has several runs; phonetic hints are left out)
const texts = (xml: string) => Array.from(xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "").matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map((m) => decode(m[1])).join("")
const colIndex = (ref: string) => { let n = 0; for (const ch of ref.replace(/\d+$/, "").toUpperCase()) n = n * 26 + (ch.charCodeAt(0) - 64); return n - 1 }

export async function readXlsx(buffer: ArrayBuffer): Promise<SheetRows> {
  const buf = new Uint8Array(buffer)
  const parts = await unzip(buf, (n) => n === "xl/workbook.xml" || n === "xl/_rels/workbook.xml.rels" || n === "xl/sharedStrings.xml" || n.startsWith("xl/worksheets/sheet"))
  const text = (n: string) => (parts.has(n) ? new TextDecoder().decode(parts.get(n)) : "")
  // The first sheet in the workbook's order (not always sheet1.xml)
  let sheetPath = ""
  const firstSheet = text("xl/workbook.xml").match(/<sheet\b[^>]*>/)?.[0]
  const rid = firstSheet ? attr(firstSheet, "r:id") : null
  if (rid) {
    for (const rel of Array.from(text("xl/_rels/workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g))) {
      if (attr(rel[0], "Id") !== rid) continue
      const t = attr(rel[0], "Target") || ""
      sheetPath = t.startsWith("/") ? t.slice(1) : `xl/${t.replace(/^\.\//, "")}`
    }
  }
  if (!parts.has(sheetPath)) sheetPath = Array.from(parts.keys()).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()[0] || ""
  if (!sheetPath) throw new Error("No sheet found in the file")
  const shared = Array.from(text("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)).map((m) => texts(m[1]))
  const rows: SheetRows = []
  let rowNo = 0
  for (const rm of Array.from(text(sheetPath).matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g))) {
    rowNo = Number(attr(rm[1], "r")) || rowNo + 1
    const cells: string[] = []
    let col = -1
    for (const cm of Array.from((rm[2] || "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g))) {
      const ref = attr(cm[1], "r")
      col = ref ? colIndex(ref) : col + 1
      const type = attr(cm[1], "t")
      const body = cm[2] || ""
      const v = body.match(/<v>([\s\S]*?)<\/v>/)?.[1]
      let value = ""
      if (type === "inlineStr") value = texts(body)
      else if (type === "s") value = v != null ? shared[Number(v)] ?? "" : ""
      else if (type === "b") value = v === "1" ? "TRUE" : v === "0" ? "FALSE" : ""
      else if (v != null) value = decode(v)
      // A link cell saved without its cached value (some apps): the link inside =HYPERLINK("…","…")
      if (!value) { const f = body.match(/<f>([\s\S]*?)<\/f>/)?.[1]; const m = f && decode(f).match(/^HYPERLINK\(\s*"([^"]+)"/i); if (m) value = m[1] }
      cells[col] = value.trim()
    }
    rows.push({ row: rowNo, cells: Array.from(cells, (c) => c ?? "") })
  }
  return rows
}

// CSV from Excel (";" in Dutch/European Excel, "," elsewhere), Google Sheets or Numbers; quoted cells may hold the
// separator, quotes and line breaks
export function readCsv(text: string): SheetRows {
  text = text.replace(/^﻿/, "")
  const first = text.split(/\r?\n/, 1)[0] || ""
  const sep = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ";" : (first.match(/\t/g) || []).length > (first.match(/,/g) || []).length ? "\t" : ","
  const rows: SheetRows = []
  let row: string[] = [], cell = "", q = false
  // Row numbers as the spreadsheet shows them: one per record, a line break inside a quoted cell stays in its row
  const end = () => { row.push(cell.trim()); rows.push({ row: rows.length + 1, cells: row }); row = []; cell = "" }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++ }
      else if (c === '"') q = false
      else cell += c
    } else if (c === '"') q = true
    else if (c === sep) { row.push(cell.trim()); cell = "" }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++
      end()
    } else cell += c
  }
  if (cell || row.length) end()
  return rows
}

export async function readSheetFile(file: File): Promise<SheetRows> {
  const name = file.name.toLowerCase()
  if (name.endsWith(".csv") || name.endsWith(".tsv") || name.endsWith(".txt")) return readCsv(await file.text())
  if (name.endsWith(".xls")) throw new Error("Old .xls files can't be read: in Excel, save it as Excel Workbook (.xlsx) or CSV")
  return readXlsx(await file.arrayBuffer())
}
