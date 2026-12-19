// A competitor's size numbers in our store's own country (shoe-size.ts), with the proof read from the source: its size
// charts and its currency are only fetched when the sizes themselves don't say the country ("6" instead of "UK 6").
import { numberSizes, type NumberPlan } from "@/lib/shoe-size"
import { chartSources } from "@/lib/size-chart"
import { sourceCurrency } from "@/lib/product-quotes"

export type SizePlan = NumberPlan | { unsure: string; option: string } | null
export async function sourceSizePlan(store: string, titles: string[], options: { name: string; values: string[] }[] | undefined, src: { url?: string | null; currency?: string | null; about?: string }): Promise<SizePlan> {
  const quick = numberSizes(store, titles, options, { about: src.about })
  if (!quick || !("unsure" in quick) || !src.url) return quick
  const [currency, page] = await Promise.all([src.currency || sourceCurrency(src.url), chartSources(src.url)])
  return numberSizes(store, titles, options, { currency, tables: page.tables, about: src.about })
}
