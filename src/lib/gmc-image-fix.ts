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

export async function analyseOverlay(src: string): Promise<OverlayVerdict> {
  if (!process.env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set in Vercel")
  const url = `${src}${src.includes("?") ? "&" : "?"}width=1200`
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`Couldn't load the photo (${res.status})`)
  const type = (res.headers.get("content-type") || "image/jpeg").split(";")[0]
  const media = (["image/jpeg", "image/png", "image/webp", "image/gif"].indexOf(type) >= 0 ? type : "image/jpeg") as "image/jpeg" | "image/png" | "image/webp" | "image/gif"
  const data = Buffer.from(await res.arrayBuffer()).toString("base64")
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
