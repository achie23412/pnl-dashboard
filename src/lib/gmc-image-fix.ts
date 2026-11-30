// GMC "promotional overlay" auto-fix: Claude looks at the flagged photo and says whether the
// overlay can be cropped off (supplier code, promo text, badge or border at the edge, clear of
// the product). Brand watermarks and anything over the product are NOT cropped: those need a
// new photo. The crop itself happens in the browser; the result goes through replace-image.
import Anthropic from "@anthropic-ai/sdk"

const MODEL = "claude-opus-5-5"

export interface OverlayVerdict {
  fixable: boolean
  overlay: string // what Claude saw, e.g. "supplier code bottom-right"
  kind: "supplier_code" | "promo_text" | "badge" | "border" | "brand_watermark" | "other" | "none"
  reason: string
  crop: { x0: number; y0: number; x1: number; y1: number } | null // part of the photo to KEEP, 0–1
}

const SYSTEM = `You check product photos that Google Merchant Center disapproved for "promotional overlay on image".
Find every overlay: text, codes, logos, watermarks, badges, stickers, borders, frames.
Decide if ONE rectangular crop removes ALL overlays while keeping the whole product (garment/shoes/item) fully visible and the photo still looking like a normal product photo.

Cropping is allowed only for: supplier/listing codes or shop IDs, promotional text ("sale", "free shipping", prices), badges/stickers, borders/frames.
Never crop when:
- the overlay is a brand name or brand logo watermark (another company's), or
- the overlay is repeated/tiled across the photo, or sits on top of the product, or
- removing it would cut off part of the product or leave less than 70% of the photo.
In those cases fixable=false.

Answer with JSON only, no prose:
{"overlay": "<what and where, short>", "kind": "supplier_code|promo_text|badge|border|brand_watermark|other|none", "fixable": true|false, "reason": "<one short sentence>", "crop": {"x0":0-1,"y0":0-1,"x1":0-1,"y1":0-1} or null}
crop is the rectangle to KEEP, as fractions of width/height (x0,y0 top-left; x1,y1 bottom-right). Leave a small margin so no part of the overlay remains.`

type Media = "image/jpeg" | "image/png" | "image/webp" | "image/gif"

export async function analyseOverlay(src: string): Promise<OverlayVerdict> {
  const url = `${src}${src.includes("?") ? "&" : "?"}width=1200`
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`Couldn't load the photo (${res.status})`)
  const type = (res.headers.get("content-type") || "image/jpeg").split(";")[0]
  const media = (["image/jpeg", "image/png", "image/webp", "image/gif"].indexOf(type) >= 0 ? type : "image/jpeg") as Media
  return analyseOverlayData(Buffer.from(await res.arrayBuffer()).toString("base64"), media)
}

export async function analyseOverlayData(data: string, media: Media = "image/jpeg"): Promise<OverlayVerdict> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set in Vercel")
  const msg = await new Anthropic().messages.create({
    model: MODEL,
    max_tokens: 600,
    system: SYSTEM,
    messages: [{ role: "user", content: [
      { type: "image", source: { type: "base64", media_type: media, data } },
      { type: "text", text: "Google says: promotional overlay on image. Check this photo." },
    ] }],
  })
  const raw = msg.content.filter((b): b is Anthropic.TextBlock => b.type === "text").map((b) => b.text).join("")
  const json = raw.match(/\{[\s\S]*\}/)?.[0]
  if (!json) throw new Error("Claude didn't return a verdict")
  const v = JSON.parse(json) as Partial<OverlayVerdict>
  const kind = (v.kind || "other") as OverlayVerdict["kind"]
  let crop = v.crop && [v.crop.x0, v.crop.y0, v.crop.x1, v.crop.y1].every((n) => typeof n === "number" && n >= 0 && n <= 1) ? v.crop : null
  if (crop && (crop.x1 - crop.x0) * (crop.y1 - crop.y0) < 0.7) crop = null
  const allowed = kind === "supplier_code" || kind === "promo_text" || kind === "badge" || kind === "border"
  const fixable = !!v.fixable && allowed && !!crop
  return {
    fixable,
    overlay: String(v.overlay || ""),
    kind,
    reason: fixable ? String(v.reason || "") : kind === "brand_watermark"
      ? "It's another brand's watermark across the photo; that can't be cropped or removed. Upload a clean photo of your own instead."
      : String(v.reason || "The overlay can't be cropped off without cutting the product. Upload a clean photo instead."),
    crop: fixable ? crop : null,
  }
}

// ---- Generate photo (Google Gemini image model) ----
// Source = a photo the user owns (sample shot or supplier flat-lay), never a competitor's or
// brand's photo: a source with a brand watermark is refused before anything is generated.
const GEMINI_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-2.5-flash-image"

export async function generateProductPhoto(source: string, o: { title: string; colour: string | null }): Promise<{ data: string; mime: string }> {
  const key = process.env.GEMINI_API_KEY
  if (!key) throw new Error("GEMINI_API_KEY is not set in Vercel (Settings → Environment Variables), then redeploy")
  const prompt = [
    `Professional e-commerce product photo for Google Shopping of exactly the garment in the reference photo: "${o.title}".`,
    o.colour ? `The garment colour must be ${o.colour}.` : "Keep the garment colour exactly as in the reference photo.",
    "Keep the garment's cut, fabric, details and proportions identical to the reference. Worn by an adult model, full outfit visible, natural pose,",
    "plain light grey or white studio background, soft even lighting, sharp focus, portrait 4:5.",
    "No text, no letters, no logos, no watermarks, no badges, no borders, no frames, no props covering the garment.",
  ].join(" ")
  const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ parts: [{ inline_data: { mime_type: "image/jpeg", data: source } }, { text: prompt }] }],
      generationConfig: { responseModalities: ["IMAGE"] },
    }),
    signal: AbortSignal.timeout(45000),
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(`Gemini ${res.status}: ${String(j?.error?.message || "request failed").slice(0, 200)}`)
  type Part = { inlineData?: { data?: string; mimeType?: string }; inline_data?: { data?: string; mime_type?: string } }
  const parts: Part[] = j?.candidates?.[0]?.content?.parts || []
  const p = parts.find((x) => x.inlineData?.data || x.inline_data?.data)
  if (!p) throw new Error(`Gemini returned no image${j?.candidates?.[0]?.finishReason ? ` (${j.candidates[0].finishReason})` : ""}`)
  return { data: (p.inlineData?.data || p.inline_data?.data) as string, mime: p.inlineData?.mimeType || p.inline_data?.mime_type || "image/png" }
}
