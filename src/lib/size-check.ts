// The hourly size check (owner, 19 Dec 2026: "why did we do this wrong, make it so this never goes wrong again"). Every
// live product of the Google stores is compared with the product it was copied from, whoever or whatever made the change:
//   - a shoe number of another country (AU 5 that is really UK 5)  → "Wrong shoe sizes" on Product Actions, ready to apply
//   - a size the source doesn't sell                               → "Remove …" under Optional (one source, can't be undone)
//   - a number nothing proves, or a new shoe without a saved link  → "Check shoe sizes", by hand
// Nothing is changed in Shopify here. The result is one row: sync_status "size-check".
import { getServiceClient } from "@/lib/supabase"
import { GOOGLE_STORES, fetchStore, type RawProduct } from "@/lib/store-products"
import { checkSource, productSources, type ProductSource } from "@/lib/source-sizes"
import { checkNumbers, isShoe, sizeValues, type SizeCheck, type SizeOptions } from "@/lib/shoe-size"
import { letterSize } from "@/lib/size-format"
import { SIZES_RIGHT, type SizeTodo } from "@/lib/size-todo"

const KEY = "size-check"
const SINCE = "2026-12-19" // a shoe made after this without a saved competitor link is asked about; older ones are only counted
const AGAIN = 30 * 86_400_000
const RULES = 4 // raise it when shoe-size.ts changes what it decides: every remembered answer is worked out again
type Proof = { sig: string; at: number; check: SizeCheck }
export type SizeCheckResult = {
  at: string
  stores: Record<string, { products: number; numbered: number; right: number; no_link: number; unread: number; found: number; error?: string }>
  found: Record<string, { title: string; todo: SizeTodo }> // "store|product id"
  proof: Record<string, Proof> // answers that needed the source's page, so it isn't read every hour
}

async function load(): Promise<SizeCheckResult | null> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KEY).maybeSingle()
  if (error) throw new Error(error.message)
  return (data?.result as SizeCheckResult) || null
}
export const foundSizes = async (): Promise<SizeCheckResult["found"]> => (await load().catch(() => null))?.found || {}
// Only while the live sizes are the ones that were checked, so it closes by itself
export function foundTodo(found: SizeCheckResult["found"], store: string, id: string | number, options: SizeOptions | undefined): SizeTodo | null {
  const t = found[`${store}|${id}`]?.todo
  const now = sizeValues(options)
  return t && now.length === t.from.length && now.every((x, i) => x === t.from[i]) ? t : null
}

const host = (u: string) => { try { return new URL(u).hostname.replace(/^www\./, "") } catch { return "the competitor" } }

// Letter sizes here that the source never had
export function extraSizes(live: string[], source: string[]): string[] {
  const ours = live.map(letterSize), theirs = new Set(source.map(letterSize))
  if (!source.length || ours.some((x) => !x) || theirs.has(null)) return []
  const extra = live.filter((_, i) => !theirs.has(ours[i]))
  return live.length - extra.length >= 2 ? extra : []
}

function todoFor(store: string, p: RawProduct, src: ProductSource | null, c: SizeCheck | null): SizeTodo | null {
  const from = sizeValues(p.options)
  const clothes = !isShoe(p.title) && !isShoe(src?.title || "")
  if (c?.v === "wrong") return {
    kind: "numbers", from, to: c.to, map: c.map, optional: c.foreign, clothes,
    why: c.foreign ? `The sizes name another country (${from[0]}). Same shoe sizes, shown as ${c.to[0].slice(0, 2)}.`
      : `${src ? `${host(src.url)}, where this product was copied from, sells ${sizeValues(src.options)[0]} to ${sizeValues(src.options).slice(-1)[0]}` : "The source's sizes are another country's"} (${c.via}). ${from[0]} here is really ${c.to[0]}.`,
  }
  if (SIZES_RIGHT[`${store}|${p.id}`]) return null
  if (c?.v === "unsure") return { kind: "ask", from, optional: true, clothes, why: `${c.why}${src ? ` (${host(src.url)})` : ""}.` }
  const tags = ([] as string[]).concat(p.tags || []).join(",")
  if (c?.v === "unproven" && !src && (p.created_at || "") > SINCE && !/bestseller-duplicate/.test(tags))
    return { kind: "ask", from, optional: true, why: "Made outside the dashboard, so there is no competitor link to check these numbers with." }
  const remove = src ? extraSizes(from, sizeValues(src.options)) : []
  if (remove.length) return { kind: "remove", remove, from, to: from.filter((x) => !remove.includes(x)), stores: 1, optional: true, why: `${host(src!.url)}, where this product was copied from, doesn't have ${remove.join(" or ")}. Only tick it if you're sure.` }
  return null
}

export async function runSizeCheck(budgetMs = 200_000): Promise<SizeCheckResult> {
  const start = Date.now()
  const before = await load()
  const out: SizeCheckResult = { at: new Date().toISOString(), stores: {}, found: {}, proof: {} }
  await Promise.all(Object.entries(GOOGLE_STORES).map(async ([store, domain]) => {
    const { products, error } = await fetchStore(store, domain)
    const s = (out.stores[store] = { products: products.length, numbered: 0, right: 0, no_link: 0, unread: 0, found: 0, ...(error ? { error } : {}) })
    const keep = (k: string) => { if (before?.found[k]) out.found[k] = before.found[k]; if (before?.proof[k]) out.proof[k] = before.proof[k] }
    // The store or the saved links couldn't be read: what was found before stays
    if (error) { for (const k of Object.keys(before?.found || {})) if (k.startsWith(`${store}|`)) keep(k); return }
    const sources = await productSources(store, products.map((p) => String(p.id)))
    const one = async (p: RawProduct) => {
      const k = `${store}|${p.id}`
      const live = sizeValues(p.options)
      if (!live.length) return
      const src = sources.get(String(p.id)) || null
      const sig = `${RULES}|${live.join(",")}|${src?.url || ""}|${sizeValues(src?.options).join(",")}`
      const old = before?.proof[k]
      let c: SizeCheck | null
      if (old && old.sig === sig && Date.now() - old.at < AGAIN) { c = old.check; out.proof[k] = old }
      else {
        if (Date.now() - start > budgetMs) { keep(k); return } // the rest next hour
        const full = await checkSource(store, [p.title, src?.title || ""], p.options, src)
        c = full
        // A page that didn't open is tried again next hour; until then it isn't an answer
        // (a shop that was down for a minute would otherwise count as "nobody knows" for 30 days, 19 Dec 2026)
        if (full && "failed" in full && full.failed) { s.unread++; keep(k); if (out.found[k]) { s.numbered++; s.found++; return } c = checkNumbers(store, [p.title, src?.title || ""], p.options, null) }
        else if (c && src && c.v !== "unproven") out.proof[k] = { sig, at: Date.now(), check: c }
      }
      if (c) { s.numbered++; if (c.v === "ok") s.right++; if (!src && [p.title].some(isShoe)) s.no_link++ }
      const todo = todoFor(store, p, src, c)
      if (todo) { out.found[k] = { title: p.title, todo }; s.found++ }
    }
    const queue = [...products]
    await Promise.all(Array.from({ length: 4 }, async () => { for (let p = queue.shift(); p; p = queue.shift()) await one(p) }))
  }))
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KEY, ran_at: out.at, ok: !Object.values(out.stores).some((s) => s.error), result: out }, { onConflict: "key" })
  if (error) throw new Error(`The size check couldn't be saved: ${error.message}`)
  return out
}
