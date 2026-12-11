// Photos for a USAdrop issue, in the private "supplier-issues" bucket (supabase/supplier-issues.sql).
// POST multipart { id, file } → adds to the issue · GET ?path=… → 10-minute signed link · DELETE ?id=…&path=…
import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { SETUP_HINT, type IssuePhoto, type PhotoKind } from "@/lib/supplier-issues"

export const dynamic = "force-dynamic"
const BUCKET = "supplier-issues"
const MAX = 4 * 1024 * 1024 // Vercel request limit is 4.5 MB

// The real file type from the first bytes; the type the browser sends can be anything
function sniff(b: Buffer): string | null {
  const a = (f: number, t: number) => b.subarray(f, t).toString("latin1")
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg"
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png"
  if (a(0, 6) === "GIF87a" || a(0, 6) === "GIF89a") return "image/gif"
  if (a(0, 4) === "RIFF" && a(8, 12) === "WEBP") return "image/webp"
  if (a(4, 8) === "ftyp" && /^(heic|heix|hevc|hevx|mif1|msf1)$/.test(a(8, 12))) return "image/heic"
  return null
}

export async function POST(req: Request) {
  const role = await getRole()
  if (role !== "owner" && role !== "supplier") return NextResponse.json({ error: "Only the owner or USAdrop can add photos" }, { status: 403 })
  const form = await req.formData()
  const id = Number(form.get("id"))
  const file = form.get("file")
  const kind: PhotoKind = form.get("kind") === "alternative" ? "alternative" : "problem"
  if (!id || !(file instanceof File)) return NextResponse.json({ error: "Pick a photo." }, { status: 400 })
  if (file.size > MAX) return NextResponse.json({ error: "Photo is over 4 MB. Make it smaller and try again." }, { status: 400 })
  const bytes = Buffer.from(await file.arrayBuffer())
  const type = sniff(bytes)
  if (!type) return NextResponse.json({ error: "Only photos (JPG, PNG, WEBP, GIF, HEIC)." }, { status: 400 })
  const db = getServiceClient()
  const path = `issues/${id}/${Date.now()}-${file.name.replace(/[^\w.-]+/g, "_").slice(-80)}`
  const up = await db.storage.from(BUCKET).upload(path, bytes, { contentType: type })
  if (up.error) return NextResponse.json({ error: `${up.error.message}. ${SETUP_HINT}` }, { status: 500 })
  const cur = await db.from("supplier_issues").select("photos").eq("id", id).single()
  if (cur.error) return NextResponse.json({ error: cur.error.message }, { status: 500 })
  const photos = ((cur.data?.photos || []) as IssuePhoto[]).concat({ path, name: file.name, by: role === "supplier" ? "USAdrop" : "Keano", uploaded_at: new Date().toISOString(), kind })
  const res = await db.from("supplier_issues").update({ photos, updated_at: new Date().toISOString() }).eq("id", id).select("*").single()
  if (res.error) return NextResponse.json({ error: res.error.message }, { status: 500 })
  return NextResponse.json({ issue: res.data })
}

export async function GET(req: Request) {
  const path = new URL(req.url).searchParams.get("path") || ""
  if (!/^issues\/\d+\//.test(path)) return NextResponse.json({ error: "Bad path" }, { status: 400 })
  const { data, error } = await getServiceClient().storage.from(BUCKET).createSignedUrl(path, 600)
  if (error || !data) return NextResponse.json({ error: error?.message || "Not found" }, { status: 404 })
  return NextResponse.redirect(data.signedUrl)
}

export async function DELETE(req: Request) {
  const role = await getRole()
  if (role !== "owner" && role !== "supplier") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  const sp = new URL(req.url).searchParams
  const id = Number(sp.get("id"))
  const path = sp.get("path") || ""
  if (!id || !path.startsWith(`issues/${id}/`)) return NextResponse.json({ error: "Bad request" }, { status: 400 })
  const db = getServiceClient()
  await db.storage.from(BUCKET).remove([path])
  const cur = await db.from("supplier_issues").select("photos").eq("id", id).single()
  const photos = ((cur.data?.photos || []) as IssuePhoto[]).filter((p) => p.path !== path)
  const res = await db.from("supplier_issues").update({ photos, updated_at: new Date().toISOString() }).eq("id", id).select("*").single()
  return NextResponse.json({ issue: res.data })
}
