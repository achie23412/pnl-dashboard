// Higgsfield developer API (server only): new-angle product photos for bestseller duplicates (owner, 10 Dec 2026:
// "we can also make them with Higgsfield"; coach Kevin: new photos from different angles make the copy stronger).
// Model: Qwen Image 3 Edit (alibaba/qwen-image-3/edit) takes the product's own photos as references.
// Credentials: HF_CREDENTIALS = "<key id>:<key secret>" (or HF_API_KEY_ID + HF_API_KEY_SECRET), made in
// console.higgsfield.ai and set in Vercel. Not set, or no credits on the account → no photos are made (skipped quietly). Each photo costs Higgsfield credits
// (about 0.75 per image, quoted 10 Dec 2026); failed or NSFW-blocked jobs are not charged.
const BASE = "https://api.higgsfield.ai"
const MODEL = "alibaba/qwen-image-3/edit"

function credentials(): string | null {
  if (process.env.HF_CREDENTIALS) return process.env.HF_CREDENTIALS
  if (process.env.HF_API_KEY_ID && process.env.HF_API_KEY_SECRET) return `${process.env.HF_API_KEY_ID}:${process.env.HF_API_KEY_SECRET}`
  return null
}
export const higgsfieldConfigured = () => !!credentials()

// Same product, other angle. The photo must show the real item: nothing about the product itself may change
// (an ad or listing photo that shows a different item than the one shipped is misleading, and GMC rejects it).
const KEEP = "Use the exact same product as in the reference photos: identical colour, fabric, texture, pattern, stitching, buttons, zips, hardware, sole and fit. Do not change, add or remove any design detail. Clean e-commerce product photo, same plain light background and soft studio light as the references. No text, no logo, no watermark, no extra items, no person's face."
export const ANGLES = [
  { key: "side", label: "side view", prompt: `Show this product from the side, a three-quarter side angle. ${KEEP}` },
  { key: "back", label: "back view", prompt: `Show this product from the back. ${KEEP}` },
]

async function hf<T>(url: string, init?: { method?: string; body?: unknown; idem?: string }): Promise<T> {
  const cred = credentials()
  if (!cred) throw new Error("Higgsfield isn't connected (HF_CREDENTIALS in Vercel)")
  const res = await fetch(url, {
    method: init?.method || "GET",
    headers: { Authorization: `Key ${cred}`, "Content-Type": "application/json", Accept: "application/json", ...(init?.idem ? { "Idempotency-Key": init.idem } : {}) },
    body: init?.body ? JSON.stringify(init.body) : undefined,
    cache: "no-store",
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`Higgsfield ${res.status}: ${text.slice(0, 160)}`)
  return JSON.parse(text) as T
}

// Out of credits: Higgsfield refuses the job (payment required / insufficient balance). Remembered for 15 minutes,
// so the rest of a batch doesn't try again. Refused jobs cost nothing.
const NO_CREDITS = /\b402\b|insufficient|not enough|credit|balance|funds|payment required/i
export const isNoCredits = (msg: string) => NO_CREDITS.test(msg)
let noCreditsUntil = 0

type Status = { status: string; status_url?: string; request_id?: string; images?: { url: string }[]; error?: string | null }

// One new photo per angle, made at the same time; waits up to `waitMs` in total. Returns the photo URLs that finished
// (Higgsfield keeps them 7 days; Shopify copies them when they are added to the product).
export async function newAngles(refs: string[], waitMs = 120000): Promise<{ photos: { url: string; label: string }[]; errors: string[] }> {
  const images = refs.filter(Boolean).slice(0, 3)
  if (!images.length) return { photos: [], errors: ["no product photos to start from"] }
  if (Date.now() < noCreditsUntil) return { photos: [], errors: ["no Higgsfield credits"] }
  const deadline = Date.now() + waitMs
  const errors: string[] = []
  const one = async (a: (typeof ANGLES)[number]) => {
    const sub = await hf<Status>(`${BASE}/${MODEL}`, {
      method: "POST", idem: `${a.key}-${images[0].split("?")[0].slice(-60)}`,
      body: { prompt: a.prompt, image_urls: images, resolution: "1k", aspect_ratio: "3:4" },
    })
    const statusUrl = sub.status_url || (sub.request_id ? `${BASE}/requests/${sub.request_id}/status` : null)
    if (!statusUrl) throw new Error("no request id back")
    let wait = 2000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, wait + Math.random() * 500))
      wait = Math.min(10000, wait * 1.5)
      const s = await hf<Status>(statusUrl)
      if (s.status === "completed") {
        const url = s.images?.[0]?.url
        if (!url) throw new Error("finished without an image")
        return { url, label: a.label }
      }
      if (["failed", "nsfw", "canceled"].includes(s.status)) throw new Error(`${s.status}${s.error ? `: ${s.error}` : ""}`)
    }
    throw new Error("not ready in time (no photo added; nothing charged if it fails later)")
  }
  const out = await Promise.all(ANGLES.map((a) => one(a).catch((e) => {
    const msg = e instanceof Error ? e.message : String(e)
    if (isNoCredits(msg)) noCreditsUntil = Date.now() + 15 * 60000
    errors.push(`${a.label}: ${msg}`)
    return null
  })))
  return { photos: out.filter((x): x is { url: string; label: string } => !!x), errors }
}
