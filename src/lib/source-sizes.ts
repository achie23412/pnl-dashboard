// A competitor's size numbers in our store's own country (shoe-size.ts), with the proof read from the source: its size
// charts and its currency are only fetched when the sizes themselves don't say the country ("6" instead of "UK 6").
import { checkNumbers, numberSizes, type NumberPlan, type SizeCheck, type SizeOptions } from "@/lib/shoe-size"
import { chartSources } from "@/lib/size-chart"
import { sourceCurrency } from "@/lib/product-quotes"
import { getServiceClient } from "@/lib/supabase"

export type SizePlan = NumberPlan | { unsure: string; option: string } | null
export async function sourceSizePlan(store: string, titles: string[], options: SizeOptions | undefined, src: { url?: string | null; currency?: string | null; about?: string }): Promise<SizePlan> {
  const quick = numberSizes(store, titles, options, { about: src.about })
  if (!quick || !("unsure" in quick) || !src.url) return quick
  const [currency, page] = await Promise.all([src.currency || sourceCurrency(src.url), chartSources(src.url)])
  return numberSizes(store, titles, options, { currency, tables: page.tables, about: src.about })
}

// The product each of our products was copied from, as it was saved at the import (Product Launch, the Product Importer)
export type ProductSource = { url: string; title: string; about: string; currency: string | null; options: SizeOptions }
export async function productSources(store: string, pids: string[]): Promise<Map<string, ProductSource>> {
  const db = getServiceClient()
  const out = new Map<string, ProductSource>()
  type Saved = { title?: string; productType?: string; product_type?: string | null; tags?: string[]; currency?: string | null; options?: SizeOptions } | null
  const add = (pid: string | null, url: string | null, s: Saved) => {
    const id = String(pid || "").split("/").pop() || ""
    if (!id || !url || out.has(id)) return
    out.set(id, { url, title: s?.title || "", about: [s?.productType || s?.product_type || "", ...(Array.isArray(s?.tags) ? s!.tags : [])].join(" "), currency: s?.currency || null, options: s?.options || [] })
  }
  for (let i = 0; i < pids.length; i += 60) {
    const ids = pids.slice(i, i + 60).flatMap((p) => [p, `gid://shopify/Product/${p}`])
    const [l, m] = await Promise.all([
      db.from("listing_jobs").select("shopify_product_id,source_url,before").eq("store", store).in("shopify_product_id", ids),
      db.from("import_jobs").select("shopify_product_id,source_url,source_snapshot").eq("store", store).in("shopify_product_id", ids),
    ])
    if (l.error || m.error) throw new Error(`The saved competitor links couldn't be read: ${(l.error || m.error)!.message}`)
    for (const r of l.data || []) add(r.shopify_product_id, r.source_url, r.before as Saved)
    for (const r of m.data || []) add(r.shopify_product_id, r.source_url, r.source_snapshot as Saved)
  }
  return out
}

// checkNumbers with the proof fetched only when the saved sizes don't settle it. `failed`: the source's page or currency didn't
// come through, so "unsure" is not final
export async function checkSource(store: string, titles: string[], live: SizeOptions | undefined, src: ProductSource | null): Promise<(SizeCheck & { failed?: string }) | null> {
  // No sizes saved with the link: bare numbers (6, 7, 8) are still the source's own
  if (src && !src.options.length && numberSizes(store, titles, live, {}) && live) src = { ...src, options: live }
  const quick = checkNumbers(store, titles, live, src)
  if (quick?.v !== "unsure" || !src?.url || !src.options.length) return quick
  const [currency, page] = await Promise.all([src.currency || sourceCurrency(src.url), chartSources(src.url)])
  const full = checkNumbers(store, titles, live, { ...src, currency, tables: page.tables })
  const failed = page.failed || (currency ? "" : "the shop's currency couldn't be read")
  return full?.v === "unsure" && failed ? { ...full, failed } : full
}
