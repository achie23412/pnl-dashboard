// Image search on 1688 through AlphaShop (server only). Only the product photo goes there, nothing about us or the store.
// Taobao gave an error there on 25 Dec 2026 and Weidian isn't in it, so 1688 only. Prices are in yuan, per item, without
// shipping to us.
import type { Offer } from "./cheaper-rules"

const BASE = "https://overseaplugin.1688.com"
async function post<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(20_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version: "0.1.2", terminalId: "product-check", source: "product-check", ...body }),
  })
  if (!res.ok) throw new Error(`AlphaShop answered ${res.status}`)
  return (await res.json()) as T
}

// A photo, small enough to send: Shopify and 1688 both give a smaller copy by its address
export async function photoData(url: string): Promise<{ media: string; data: string }> {
  const u = /alicdn\.com/.test(url) ? url.replace(/\.(jpe?g|png|webp)$/i, ".$1_460x460.jpg") : `${url}${url.includes("?") ? "&" : "?"}width=480&format=jpg`
  const res = await fetch(u, { cache: "no-store", signal: AbortSignal.timeout(10_000) })
  if (!res.ok) throw new Error(`a photo couldn't be loaded (${res.status})`)
  const buf = Buffer.from(await res.arrayBuffer())
  // What it really is, not what the address says: Claude refuses a photo with the wrong type
  const media = buf[0] === 0xff && buf[1] === 0xd8 ? "image/jpeg" : buf[0] === 0x89 && buf[1] === 0x50 ? "image/png" : buf.toString("latin1", 8, 12) === "WEBP" ? "image/webp" : null
  if (!media) throw new Error("a photo has an unknown type")
  return { media, data: buf.toString("base64") }
}

type Row = { itemId?: string | number; imageUrl?: string; oriItemPrice?: string; oriCurrencyCode?: string; salesNum?: number | string | null; aiAttentions?: string[] | null; providerInfo?: { providerTags?: { tagName?: string }[] | null } | null }
export async function searchPhoto(jpegBase64: string): Promise<Offer[]> {
  const up = (await post<{ result?: { imageUrl?: string; currentRegion?: string } }>("/image/uploadV2", { imageBase64: `data:image/jpeg;base64,${jpegBase64}`, regionRecognition: true })).result
  if (!up?.imageUrl) throw new Error("AlphaShop didn't take the photo")
  const r = await post<{ success?: boolean; msg?: string; data?: Row[] }>("/alpha/imageSearch", { language: "en_US", currency: "USD", imageUrl: up.imageUrl, imageRegion: up.currentRegion || "", platform: "1688", beginPage: 1, pageSize: 20 })
  if (!r.success) throw new Error(`AlphaShop: ${r.msg || "no answer"}`)
  return (r.data || []).flatMap((x) => {
    const cny = Number(x.oriItemPrice)
    return /^\d+$/.test(String(x.itemId)) && x.imageUrl && x.oriCurrencyCode === "CNY" && cny > 0 ? [{
      id: String(x.itemId), cny, image: x.imageUrl,
      sold: x.salesNum == null || !Number.isFinite(Number(x.salesNum)) ? null : Number(x.salesNum), // sold in the past year
      notes: (x.aiAttentions || []).map(String), tags: (x.providerInfo?.providerTags || []).flatMap((t) => (t.tagName ? [t.tagName] : [])),
    }] : []
  })
}
