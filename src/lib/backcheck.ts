// The read-back that runs right after every single change (owner, 18 Dec 2026: "make this automatic when we change something back check
// it for all things we changed it should be accurate immediate"). Server only.
import { getServiceClient } from "./supabase"
import { shopify } from "./gmc-health"
import { snapshotProduct, type ShopProduct } from "./feed-watch"
import { checkChange, listingProblem, READ_BACK, type Change, type Live, type Verdict } from "./backcheck-rules"
export { checkChange, listingProblem, money, READ_BACK, type Change, type Live, type Verdict } from "./backcheck-rules"

type RestProduct = Omit<ShopProduct, "variants"> & { options?: { name: string; values?: string[] }[]; published_at?: string | null; body_html?: string | null; product_type?: string | null; variants?: { price: string; compare_at_price?: string | null }[] }
const toLive = (p: RestProduct): Live => ({
  id: String(p.id), title: p.title || "", status: String(p.status || "").toUpperCase(),
  onlineStoreUrl: p.published_at ? "online store" : null, descriptionHtml: p.body_html ?? null, productType: p.product_type ?? null,
  options: (p.options || []).map((o) => ({ name: o.name, values: o.values || [] })),
  variants: { nodes: (p.variants || []).map((v) => ({ price: v.price, compareAtPrice: v.compare_at_price ?? null })) },
})

// Right after a change: read the product back from the live store, check this one change and update the product's
// snapshot. Not in Shopify at all (still live after a draft, still a draft after going live, price or title not there)
// = the Google feed didn't change, so the row stops counting (status failed). In Shopify but not quite right (variants
// with different prices, not on the Online Store, leftover AI text) keeps counting, with the problem saved on the row.
// Shopify not readable: the row stays as it is and the back-check on Product Actions shows it.
export async function readBackChange(rowId: number | null, c: Change): Promise<Verdict | null> {
  if (!/^\d+$/.test(String(c.product_id))) return null
  let raw: RestProduct | null = null
  try {
    const j = await shopify<{ product?: RestProduct }>(c.store, `products/${c.product_id}.json?fields=id,status,title,updated_at,variants,image,options,published_at,body_html,product_type`)
    raw = j.product || null
  } catch (e) {
    if (!/Shopify 404/.test(e instanceof Error ? e.message : String(e))) return null
  }
  const live = raw ? toLive(raw) : null
  let v = checkChange(c, live)
  if (v.ok && live && live.status !== "DRAFT") {
    const bad = listingProblem(live)
    if (bad) v = { ok: false, problem: bad, live: v.live }
  }
  const db = getServiceClient()
  const at = new Date().toISOString()
  if (rowId != null && !v.ok) {
    await db.from("feed_changes").update(v.notThere ? { status: "failed", error: `${READ_BACK}${v.problem}` } : { error: `${READ_BACK}${v.problem}` }).eq("id", rowId).then(() => undefined, () => undefined)
  }
  if (raw) await snapshotProduct(c.store, raw as ShopProduct).catch(() => undefined)
  await db.from("sync_status").upsert({ key: "feed-readback", ran_at: at, ok: v.ok, result: { store: c.store, product_id: c.product_id, kind: c.kind, ok: v.ok, problem: v.problem, counted: !v.notThere } }, { onConflict: "key" }).then(() => undefined, () => undefined)
  return v
}
