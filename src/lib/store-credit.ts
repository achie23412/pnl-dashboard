// A real discount code in the store for every store credit (owner, 28 Dec 2026: "make a actual code for a discount one
// time use and compatible with stack discount. and then the made code put it in the page"). The code takes a fixed amount
// off, works once, never expires (owner, 13 Dec 2026) and combines with the store's running bundle discount, not with
// other codes (owner, 28 Dec 2026: "not unlimited or combinable with some things").
import { randomInt } from "node:crypto"
import { gql } from "@/lib/variant-images"
import { getServiceClient } from "@/lib/supabase"
import { selectAll } from "@/lib/opportunity-db"
import { CODE_LETTERS, isOurCode } from "@/lib/cs-log"

const part = () => Array.from({ length: 4 }, () => CODE_LETTERS[randomInt(CODE_LETTERS.length)]).join("")
export const newCode = () => `CREDIT-${part()}-${part()}`

type Combines = { orderDiscounts: boolean; productDiscounts: boolean; shippingDiscounts?: boolean }
export type Running = { title: string; discountClasses: string[]; combinesWith: Combines }
export type Kind = "order" | "product"

// Two discounts only go together when BOTH allow the other's class. "Buy more, save more" (the Google stores) is an order
// discount in three steps. If those steps allowed order discounts they would also stack on each other (10 + 15 + 20%), so
// there the credit is a product code. Lumé's bundle app gives a product discount, so there it is an order code.
export function codeKind(running: Running[]): Kind {
  const fits = (["order", "product"] as Kind[]).find((k) => !notStacking(running, k).length)
  return fits || (running.some((d) => d.discountClasses.includes("ORDER")) ? "product" : "order")
}
// The running discounts that don't allow this code next to them: the customer would get one of the two
export const notStacking = (running: Running[], kind: Kind): string[] =>
  running
    .filter((d) => d.discountClasses.some((c) => c === "ORDER" || c === "PRODUCT"))
    .filter((d) => !(kind === "order" ? d.combinesWith.orderDiscounts : d.combinesWith.productDiscounts))
    .map((d) => d.title)

// Only the kinds of discount that run by themselves in this store, so a second credit code never goes on the same order. In
// the Google stores that is every order discount: a code of the store's own stays out only while its own "Product
// discounts" is off in Shopify. Free shipping always goes with it.
export const combinesFor = (running: Running[]): Required<Combines> => ({
  orderDiscounts: running.some((d) => d.discountClasses.includes("ORDER")),
  productDiscounts: running.some((d) => d.discountClasses.includes("PRODUCT")),
  shippingDiscounts: true,
})

// Shopify's own words for a missing permission are no use to customer service
export function plainError(store: string, e: unknown): Error {
  const m = e instanceof Error ? e.message : String(e)
  return /access denied|(read|write)_discounts/i.test(m)
    ? new Error(`The dashboard may not make discount codes in ${store} yet. The Owner adds the permissions read_discounts and write_discounts to the store's dashboard app in Shopify.`)
    : new Error(`Shopify (${store}): ${m}`)
}
const ask = (store: string, q: string, v: Record<string, unknown>) => gql(store, q, v).catch((e) => { throw plainError(store, e) })

const COMBINES = "combinesWith { orderDiscounts productDiscounts shippingDiscounts }"
async function runningDiscounts(store: string): Promise<Running[]> {
  const one = (t: string) => `... on ${t} { title status discountClasses ${COMBINES} }`
  const d = await ask(store, `{ discountNodes(first: 100, query: "method:automatic AND status:active") { nodes { discount {
    ${["DiscountAutomaticBasic", "DiscountAutomaticApp", "DiscountAutomaticBxgy"].map(one).join(" ")} } } } }`, {})
  // Free shipping comes back without a title: every code we make allows it
  return (d.discountNodes.nodes as { discount: Partial<Running> & { status?: string } }[])
    .map((n) => n.discount).filter((x) => x.title && x.status === "ACTIVE") as Running[]
}

// A product code needs its products: every product is in Men or in Women
async function allProducts(store: string): Promise<string[]> {
  const d = await ask(store, `{ collections(first: 250, query: "title:Men OR title:Women") { nodes { id title } } }`, {})
  const ids = ["Men", "Women"].map((t) => (d.collections.nodes as { id: string; title: string }[]).find((c) => c.title.trim() === t)?.id)
  if (ids.some((x) => !x)) throw new Error(`${store} has no collection "Men" or "Women" in Shopify, so the code would not work on every product.`)
  return ids as string[]
}

type Made = {
  id: string; status: string; usageLimit: number | null; asyncUsageCount: number; endsAt: string | null; discountClasses: string[]; combinesWith: Combines
  customerGets: { value: { amount?: { amount: string; currencyCode: string } } }
}
async function readCode(store: string, code: string): Promise<Made | null> {
  const d = await ask(store, `query($code: String!) { codeDiscountNodeByCode(code: $code) { id codeDiscount { ... on DiscountCodeBasic {
    status usageLimit asyncUsageCount endsAt discountClasses ${COMBINES} customerGets { value { ... on DiscountAmount { amount { amount currencyCode } } } } } } } }`, { code })
  const n = d.codeDiscountNodeByCode
  return n ? { id: n.id, ...n.codeDiscount } : null
}

// Makes the code and reads it back from Shopify: only a code that is live there with the right amount is given out.
// blocked = the running discounts it doesn't combine with yet
export async function makeCode(store: string, c: { amount: number; currency: string; order: string }): Promise<{ code: string; blocked: string[] }> {
  const running = await runningDiscounts(store)
  const kind = codeKind(running)
  const items = kind === "order" ? { all: true } : { collections: { add: await allProducts(store) } }
  const code = newCode()
  const combinesWith = combinesFor(running)
  const input = {
    title: `Store credit ${c.order}`, code,
    startsAt: new Date(Date.now() - 60_000).toISOString(), endsAt: null,
    usageLimit: 1, appliesOncePerCustomer: true, context: { all: "ALL" },
    customerGets: { items, value: { discountAmount: { amount: c.amount.toFixed(2), appliesOnEachItem: false } } },
    combinesWith,
  }
  // No answer doesn't mean no code: the read-back decides
  const failed = await ask(store, `mutation($d: DiscountCodeBasicInput!) { discountCodeBasicCreate(basicCodeDiscount: $d) { codeDiscountNode { id } userErrors { field message } } }`, { d: input })
    .then((d) => (d.discountCodeBasicCreate.userErrors as { message: string }[]).map((x) => x.message).join("; ") || null, (e: Error) => e.message)
  const made = await readCode(store, code).catch(() => { throw new Error(failed || `Could not check code ${code}. Look in Shopify → Discounts if it is there, and delete it before you try again.`) })
  if (!made) throw new Error(failed || `Shopify did not make the code. Nothing is saved: try again.`)
  const got = made.customerGets?.value?.amount
  const w = made.combinesWith
  const right = made.status === "ACTIVE" && made.usageLimit === 1 && !made.endsAt && Number(got?.amount) === c.amount && got?.currencyCode === c.currency
    && made.discountClasses.includes(kind.toUpperCase())
    && w.orderDiscounts === combinesWith.orderDiscounts && w.productDiscounts === combinesWith.productDiscounts && w.shippingDiscounts === true
  if (!right) {
    await setCode(store, code, false)
    throw new Error(`Shopify made code ${code} differently than asked, so it is switched off again. Nothing is saved.`)
  }
  return { code, blocked: notStacking(running, kind) }
}

// Switches one of our codes off (credit deleted or expired) or on again. A code that is gone in Shopify is off already.
export async function setCode(store: string, code: string, on: boolean): Promise<void> {
  const made = await readCode(store, code)
  if (!made) { if (on) throw new Error(`Code ${code} is no longer in Shopify.`); return }
  const name = on ? "discountCodeActivate" : "discountCodeDeactivate"
  const d = await ask(store, `mutation($id: ID!) { ${name}(id: $id) { codeDiscountNode { id } userErrors { message } } }`, { id: made.id })
  const errs = d[name].userErrors as { message: string }[]
  if (errs.length) throw new Error(`Shopify (${store}): ${errs.map((x) => x.message).join("; ")}`)
}

// Used at the checkout = "Used" on the page, by itself (every hour). A store that can't be read waits for the next run.
export async function checkUsedCredits(): Promise<{ checked: number; used: number; errors: string[] }> {
  const db = getServiceClient()
  const rows = (await selectAll<{ id: number; store: string; code: string | null }>(db, "cs_store_credits", "id,store,code", (q) => q.eq("status", "issued"), "id")).filter((r) => isOurCode(r.code))
  const out = { checked: 0, used: 0, errors: [] as string[] }
  for (const store of Array.from(new Set(rows.map((r) => r.store)))) {
    const mine = rows.filter((r) => r.store === store)
    for (let i = 0; i < mine.length; i += 25) {
      const some = mine.slice(i, i + 25)
      try {
        const d = await ask(store, `{ ${some.map((r, k) => `c${k}: codeDiscountNodeByCode(code: "${r.code}") { codeDiscount { ... on DiscountCodeBasic { asyncUsageCount } } }`).join(" ")} }`, {})
        const used = some.filter((_, k) => Number(d[`c${k}`]?.codeDiscount?.asyncUsageCount) > 0).map((r) => r.id)
        out.checked += some.length
        if (!used.length) continue
        const { error } = await db.from("cs_store_credits").update({ status: "used" }).in("id", used).eq("status", "issued")
        if (error) throw new Error(error.message)
        out.used += used.length
      } catch (e) {
        out.errors.push(e instanceof Error ? e.message : String(e))
      }
    }
  }
  return out
}
