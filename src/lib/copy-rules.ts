// What a bestseller copy (product-duplicate.ts) takes over from the original (31 Dec 2026). Pure, so the tests can load it.

// Sold out on purpose: stock is counted, selling stops at 0 and there is none. That is how a colour or size the supplier
// doesn't have is switched off (issue-fix-apply.ts, stock-auto.ts). The copy sells everything it has ("continue selling"),
// and those switches never reach it, so such a variant stays off the copy.
export type Stock = { inventory_policy?: string | null; inventory_management?: string | null; inventory_quantity?: number | null }
export const soldOut = (v: Stock) => !!v.inventory_management && v.inventory_policy === "deny" && (v.inventory_quantity ?? 0) <= 0

type Option = { name: string; values: string[] }
// keep = one yes or no per variant. names = what is left out: a colour or size that is gone altogether by its name, else
// the variant ("Red / S"). Option values no kept variant uses go too: Shopify would refuse or show an empty choice.
export function keepVariants<V extends { options: string[] }>(options: Option[], variants: V[], keep: boolean[]): { options: Option[]; variants: V[]; names: string[] } {
  const kept = variants.filter((_, i) => keep[i])
  const used = (at: number, value: string) => kept.some((v) => v.options[at] === value)
  const gone = options.map((o, at) => o.values.filter((x) => !used(at, x)))
  const rest = variants.filter((v, i) => !keep[i] && !v.options.some((x, at) => gone[at]?.includes(x)))
  return {
    options: options.map((o, at) => ({ ...o, values: o.values.filter((x) => used(at, x)) })),
    variants: kept,
    names: [...gone.flat(), ...rest.map((v) => v.options.join(" / "))],
  }
}
