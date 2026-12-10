// OpenAI image model (the one behind ChatGPT images), server only: backup for the bestseller duplicates' new-angle
// photos when Higgsfield has no credits or isn't connected (owner, 10 Dec 2026: "if we have no Higgsfield credits make
// the AI images through ChatGPT"). Uses the Images edit endpoint with the product's own photos as references.
// Key: OPENAI_API_KEY (platform.openai.com → API keys), set in Vercel by the owner. Optional OPENAI_IMAGE_MODEL
// (default gpt-image-1). Not set → skipped quietly. Each photo is billed by OpenAI (medium quality, a few cents each).
import { ANGLES } from "@/lib/higgsfield"

const MODEL = () => process.env.OPENAI_IMAGE_MODEL || "gpt-image-1"
export const openaiImagesConfigured = () => !!process.env.OPENAI_API_KEY

async function refBlob(url: string): Promise<Blob> {
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20000) })
  if (!res.ok) throw new Error(`product photo HTTP ${res.status}`)
  const type = (res.headers.get("content-type") || "image/png").split(";")[0]
  // The edit endpoint takes png, jpeg or webp
  return new Blob([await res.arrayBuffer()], { type: /png|jpe?g|webp/.test(type) ? type : "image/png" })
}

// One photo per angle (side, back), made at the same time. Returns base64 images: Shopify takes them as an attachment.
export async function newAnglesOpenAI(refs: string[]): Promise<{ photos: { attachment: string; label: string }[]; errors: string[] }> {
  const key = process.env.OPENAI_API_KEY
  if (!key) return { photos: [], errors: ["OpenAI isn't connected (OPENAI_API_KEY in Vercel)"] }
  const urls = refs.filter(Boolean).slice(0, 3)
  if (!urls.length) return { photos: [], errors: ["no product photos to start from"] }
  const errors: string[] = []
  let blobs: Blob[]
  try {
    blobs = await Promise.all(urls.map(refBlob))
  } catch (e) {
    return { photos: [], errors: [`reading the product photos failed: ${e instanceof Error ? e.message : String(e)}`] }
  }
  const one = async (a: (typeof ANGLES)[number]) => {
    const form = new FormData()
    form.append("model", MODEL())
    form.append("prompt", a.prompt)
    form.append("size", "1024x1536") // portrait, like the store's product photos
    form.append("quality", "medium")
    form.append("n", "1")
    blobs.forEach((b, i) => form.append("image[]", b, `ref-${i}.${b.type.split("/")[1] || "png"}`))
    const res = await fetch("https://api.openai.com/v1/images/edits", {
      method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form, cache: "no-store", signal: AbortSignal.timeout(180000),
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = text.slice(0, 160)
      try { msg = (JSON.parse(text) as { error?: { message?: string } }).error?.message || msg } catch {}
      throw new Error(`OpenAI ${res.status}: ${msg}`)
    }
    const b64 = (JSON.parse(text) as { data?: { b64_json?: string }[] }).data?.[0]?.b64_json
    if (!b64) throw new Error("finished without an image")
    return { attachment: b64, label: a.label }
  }
  const out = await Promise.all(ANGLES.map((a) => one(a).catch((e) => { errors.push(`${a.label}: ${e instanceof Error ? e.message : String(e)}`); return null })))
  return { photos: out.filter((x): x is { attachment: string; label: string } => !!x), errors }
}
