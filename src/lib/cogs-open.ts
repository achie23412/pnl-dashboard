// The Google products above 32% COGS that nothing is fixing. One function for the to-do, the red number in the menu and
// Supplier Costs, so the three always say the same (owner, 2 Jan 2027: "go fix all": "97 products COGS above 32%" on the
// to-do list were 83 on a Price Ladder, 13 not live and 1 that really needed work). Pure, tests/cogs-open.test.mjs.
import { cogsHighProducts, cogsHighTodos, type CogsHighProduct, type IssueInput } from "@/lib/issue-todos"
import { sameProduct, type Who } from "@/lib/product-match"

type Product = NonNullable<IssueInput["supplier"]>["products"][number]
type Ladder = { store: string; product_name: string; product_id?: string | null; status: string; is_last?: boolean }
type Suggestion = { store: string; product_name: string; product_ids?: (string | number)[]; current_price?: number; suggested_price?: number }

// What counts as "being fixed": a Price Ladder with a step still to come, or a price change in Product Actions (ready to
// approve, or waiting its 7 days)
export const ladderRuns = (l: Ladder) => l.status === "active" && !l.is_last
export const changeRuns = (s: Suggestion) => s.suggested_price !== s.current_price
export const ladderWho = (l: Ladder): Who => ({ store: l.store, name: l.product_name, ids: l.product_id ? [String(l.product_id)] : [] })
export const changeWho = (s: Suggestion): Who => ({ store: s.store, name: s.product_name, ids: (s.product_ids || []).map(String) })
export const productWho = (p: CogsHighProduct): Who => ({ store: p.store, name: p.title, ids: Array.from(new Set(p.variants.flatMap((v) => v.product_ids || []))) })

// Every product something is fixing now. One of the two not read = null: nobody knows then what is being fixed, and "97
// products need work" would be as wrong as "none"
export function beingFixed(ladders: Ladder[] | null | undefined, changes: Suggestion[] | null | undefined): Who[] | null {
  return ladders && changes ? [...ladders.filter(ladderRuns).map(ladderWho), ...changes.filter(changeRuns).map(changeWho)] : null
}

// The to-dos: above 32% at the live price, and nothing is fixing it
export function cogsToFix(products: Product[], fixing: Who[]) {
  const open = new Set(cogsHighProducts(products)
    .filter((p) => p.variants.some((v) => v.price_now_live) && !fixing.some((f) => sameProduct(f, productWho(p))))
    .map((p) => p.key))
  return cogsHighTodos(products).filter((t) => open.has(t.key))
}

// The menu asks for its number on every page and can't wait for the ladders (5 s) and the price changes. The to-do list
// saves here what it counted with, after every read; older than a day = not known
export const FIXING_KEY = "cogs-being-fixed"
export function savedFixing(row: { ran_at?: string | null; result?: unknown } | null, now = Date.now()): Who[] | null {
  const fixing = (row?.result as { fixing?: Who[] } | null)?.fixing
  return Array.isArray(fixing) && now - Date.parse(String(row!.ran_at)) < 86400_000 ? fixing : null
}
