// Images on a quote (owner, 14 Dec 2026: "same as the ShipGoods sheet, they can drop in images"): the supplier's photo of
// the real product and its size chart. Private "supplier-issues" bucket, folder quotes/.
// POST multipart { file, kind: "product" | "size_chart" } → { path } (saved on the quote with Save quote)
// GET ?path=… → 10-minute signed link
import { NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"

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
  if (role !== "owner" && role !== "supplier") return NextResponse.json({ error: "Only the owner or USAdrop can add images" }, { status: 403 })
  const form = await req.formData()
  const file = form.get("file")
  const kind = form.get("kind") === "size_chart" ? "size_chart" : "product"
  if (!(file instanceof File)) return NextResponse.json({ error: "Pick an image." }, { status: 400 })
  if (file.size > MAX) return NextResponse.json({ error: "Image is over 4 MB. Make it smaller and try again." }, { status: 400 })
  const bytes = Buffer.from(await file.arrayBuffer())
  const type = sniff(bytes)
  if (!type) return NextResponse.json({ error: "Only images (JPG, PNG, WEBP, GIF, HEIC)." }, { status: 400 })
  const path = `quotes/${kind}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${file.name.replace(/[^\w.-]+/g, "_").slice(-60)}`
  const up = await getServiceClient().storage.from(BUCKET).upload(path, bytes, { contentType: type })
  if (up.error) return NextResponse.json({ error: up.error.message }, { status: 500 })
  return NextResponse.json({ path })
}

export async function GET(req: Request) {
  const role = await getRole()
  if (role !== "owner" && role !== "supplier" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  const path = new URL(req.url).searchParams.get("path") || ""
  if (!/^quotes\/(product|size_chart)\/[\w.-]+$/.test(path)) return NextResponse.json({ error: "Bad path" }, { status: 400 })
  const { data, error } = await getServiceClient().storage.from(BUCKET).createSignedUrl(path, 600)
  if (error || !data) return NextResponse.json({ error: error?.message || "Not found" }, { status: 404 })
  return NextResponse.redirect(data.signedUrl)
}
