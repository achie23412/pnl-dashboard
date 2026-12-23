// Supplier says a colour (or one variant) is out of stock → Product Actions "Take <colour> offline" (server only).
// Owner, 21 Dec 2026, on USAdrop's Slack thread about the Retro Stripe Puffer Jacket ("this color is out of stock",
// "This color needs to be taken down"): "learn from our slack channels also this color blue should then be drafted and
// be put in product actions".
// Sources:
//  - USAdrop Issues marked "Out of stock" (the issue has the Shopify product and the variant)
//  - order cases (Not shipped / No quote) whose supplier answer in Slack was read as out of stock: the product and the
//    variant come from that Shopify order's line
//  - every other supplier message, read by the Refresh button on Product Actions (slack-products.ts)
// Exact matches only (supplier-stock-words.ts): a line, product or variant that can't be matched exactly is left out.
// The same product (same title) live in another store gets the item too. Only what Shopify still sells is listed, so an
// item is gone as soon as Shopify reads it sold out. Nothing changes until Keano clicks Approve and apply.
import { getServiceClient } from "./supabase"
import { gql } from "./variant-images"
import { shopOrder } from "./case-sources"
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { SUPPLIER_NAME, type Case } from "./slack-cases"
import { parseWords, orderNumbersIn } from "./slack-words"
import { ISSUE_STORES } from "./supplier-issues"
import { scopeOf, lineFor, colourOf, normTitle, namedGone } from "./supplier-stock-words"

export type StockItem = {
  store: string; product_id: string; title: string
  scope: "colour" | "variant"; option: string | null; value: string // value = the colour, or the variant title
  variants: string[] // still on sale in Shopify, these go offline
  all: boolean // every variant still on sale = the whole product goes to draft
  said: string; source: string; at: string
  other_store?: string // the same product in another store (the supplier's answer was about that store's order)
}
export type Said = { store: string; product_id: string; variant: string; words: string; source: string; at: string }
type V = { id: string; title: string; availableForSale: boolean; selectedOptions: { name: string; value: string }[] }
export type P = { id: string; title: string; status: string; variants: { nodes: V[] } }

const DAYS = 60
const Q = `query($id: ID!) { product(id: $id) { id title status variants(first: 250) { nodes { id title availableForSale selectedOptions { name value } } } } }`
const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })

export async function readProduct(store: string, id: string): Promise<P | null> {
  const d = await gql(store, Q, { id: `gid://shopify/Product/${id}` })
  return (d?.product as P) || null
}

async function fromIssues(since: string): Promise<Said[]> {
  const { data, error } = await getServiceClient().from("supplier_issues").select("id,store,product_id,variant,details,messages,created_at,supplier")
    .eq("problem", "Out of stock").gte("created_at", since).limit(500)
  if (error) throw new Error(`USAdrop Issues: ${error.message}`)
  type Row = { id: number; store: string; product_id: string | null; variant: string | null; details: string | null; messages: { by: string; text: string }[] | null; created_at: string; supplier: string }
  return ((data || []) as Row[]).filter((r) => r.product_id && r.variant).map((r) => ({
    store: r.store, product_id: String(r.product_id), variant: String(r.variant),
    // Only the supplier's own words decide the scope (Keano's replies on the issue don't)
    words: [r.details || "", ...(r.messages || []).filter((m) => m.by !== "Keano").map((m) => m.text)].join(" "),
    source: `USAdrop issue #${r.id}`, at: r.created_at,
  }))
}

async function fromCases(since: string, errors: string[]): Promise<Said[]> {
  const db = getServiceClient()
  const { data, error } = await db.from("slack_cases").select("*").in("kind", ["not_shipped", "order_quote"]).or(`closed_at.is.null,closed_at.gte.${since}`).limit(1000)
  if (error) throw new Error(`Supplier cases: ${error.message}`)
  const all = (data || []) as Case[]
  const digits = (s: string | null) => String(s || "").replace(/\D/g, "")
  const field = (c: Case, k: string) => c.fields.find((x) => x.k === k)?.v || ""
  // The supplier's own lines: thread replies, and posts in the chat outside the thread ("USAdrop in Slack (not in the
  // thread): …", which may be saved without the author). Our team's lines never decide the scope.
  const linesOf = (c: Case) => {
    const own = `${SUPPLIER_NAME[c.supplier]} in Slack (not in the thread): `
    return (c.history || []).filter((h) => h.by === SUPPLIER_NAME[c.supplier] || h.text.startsWith(own)).map((h) => ({ at: h.at, text: h.text.replace(own, "") }))
  }
  const out: Said[] = []
  const seen = new Set<string>()
  const fromOrder = async (store: string, num: string, text: string, words: string, at: string) => {
    if (seen.has(`${store}|${num}`) || STOPPED_STORES[store]) return
    seen.add(`${store}|${num}`)
    try {
      const o = await shopOrder(store, num)
      const line = lineFor((o?.line_items || []).filter((l) => l.product_id), text)
      if (line?.variant_title) out.push({ store, product_id: String(line.product_id), variant: line.variant_title, words, source: `order ${num}`, at })
    } catch (e) { errors.push(`${store} order ${num}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // 1. Order cases the supplier answered "out of stock" / "size not available"
  for (const c of all) {
    if (!/stock|size not available/i.test(field(c, "Problem")) || !c.store || !c.order_number) continue
    const words = linesOf(c).map((l) => l.text).join(" ")
    await fromOrder(c.store, digits(c.order_number), `${field(c, "Product")} ${field(c, "Items without a quote")}`, words || field(c, "Problem"), c.opened_at)
  }
  // 2. A supplier post that names more orders ("#51080 #1086 + product + link", USAdrop 17 Dec 2026, with "this color is
  // out of stock" / "This color needs to be taken down" as replies in its thread): the supplier's words on the case count
  // for every order the post names, in the one store that has that order with this supplier (more than one store = left
  // out). The order line must be the only one, or its title must be in the supplier's own text.
  for (const c of all) {
    const lines = linesOf(c)
    const words = lines.map((l) => l.text).join(" ")
    if (!/stock|size not available/i.test(field(c, "Problem")) && !lines.some((l) => parseWords(l.text).problem === "out of stock")) continue
    for (const l of lines) {
      for (const n of orderNumbersIn(l.text)) {
        if (n === digits(c.order_number)) continue
        const stores = Array.from(new Set(all.filter((x) => x.supplier === c.supplier && digits(x.order_number) === n).map((x) => x.store).filter((x): x is string => !!x)))
        if (stores.length === 1) await fromOrder(stores[0], n, l.text, words, l.at)
      }
    }
  }
  return out
}

// What to take offline on one product, from one supplier answer. null = nothing (sold out already, draft, no match)
export function itemFor(p: P, store: string, s: Said, other?: string): StockItem | null {
  if (p.status !== "ACTIVE") return null
  const vs = p.variants.nodes
  const ordered = vs.find((v) => normTitle(v.title) === normTitle(s.variant))
  const scope = scopeOf(s.words)
  let pick: V[], option: string | null = null, value: string
  const hasColour = vs.some((v) => colourOf(v.selectedOptions))
  // The colour or size the supplier names itself comes first ("gray is out of stock, only black and brown are available"
  // on an order of the grey one = grey in every size). A size is one variant: in the ordered colour, or the only colour.
  const names = Array.from(new Set(vs.flatMap((v) => v.selectedOptions.map((o) => o.name))))
  const named = namedGone(s.words, names.map((name) => ({ name, values: vs.flatMap((v) => v.selectedOptions.filter((o) => o.name === name).map((o) => o.value)) })))
  if (named?.colour) {
    option = named.option
    value = named.value
    pick = vs.filter((v) => v.selectedOptions.some((o) => o.name === named.option && o.value === named.value))
  } else if (named) {
    const col = ordered ? colourOf(ordered.selectedOptions)?.value : undefined
    pick = vs.filter((v) => v.selectedOptions.some((o) => o.name === named.option && o.value === named.value) && (!col || colourOf(v.selectedOptions)?.value === col))
    if (pick.length !== 1) return null
    value = pick[0].title
  } else if (scope === "colour" && !hasColour) {
    // No colour option: the product comes in one colour only, so that colour gone = the whole product (draft)
    value = "whole product"
    pick = vs
  } else if (scope === "colour") {
    // The colour of the variant the supplier answered about (same title in another store: its own variant of that name)
    // Sizes renamed since the order: the colour part of the ordered variant ("Blue / XL" → Blue), only when the product has
    // exactly that colour
    const part = s.variant.split(" / ")[0].trim().toLowerCase()
    const same = vs.flatMap((v) => v.selectedOptions).find((o) => /^colou?rs?$/i.test(o.name.trim()) && o.value.trim().toLowerCase() === part)
    const col = ordered ? colourOf(ordered.selectedOptions) : same ? { option: same.name, value: same.value } : null
    if (!col) return null
    option = col.option
    value = col.value
    pick = vs.filter((v) => v.selectedOptions.some((o) => o.name === col.option && o.value === col.value))
  } else {
    if (!ordered) return null
    value = ordered.title
    pick = [ordered]
  }
  const onSale = pick.filter((v) => v.availableForSale)
  if (!onSale.length) return null
  const allOnSale = vs.filter((v) => v.availableForSale)
  return {
    store, product_id: p.id.split("/").pop() || p.id, title: p.title, scope: named ? (named.colour ? "colour" : "variant") : scope, option, value,
    variants: onSale.map((v) => v.title), all: onSale.length === allOnSale.length,
    said: short(s.words.replace(/<@[A-Z0-9]+>/g, "").replace(/\s+/g, " ").trim()), source: `${s.source}, ${day(s.at)}`, at: s.at,
    ...(other ? { other_store: other } : {}),
  }
}

// The same product (exact same title) live in another store: Shopify's own search, then the exact title checked
const TWINS = `query($q: String!) { products(first: 10, query: $q) { nodes { id title } } }`
async function twinsIn(store: string, title: string): Promise<string[]> {
  const d = await gql(store, TWINS, { q: `title:"${title.replace(/["\\]/g, " ")}" AND status:active` })
  return ((d?.products?.nodes || []) as { id: string; title: string }[]).filter((x) => normTitle(x.title) === normTitle(title)).map((x) => x.id.split("/").pop() || x.id)
}

let cache: { at: number; stamp: string | null; body: { items: StockItem[]; errors: string[] } } | null = null

export async function supplierStock(fresh = false): Promise<{ items: StockItem[]; errors: string[] }> {
  const stamp = await import("./slack-products").then((m) => m.slackStamp()).catch(() => null)
  if (!fresh && cache && cache.stamp === stamp && Date.now() - cache.at < 10 * 60_000) return cache.body
  const errors: string[] = []
  const since = new Date(Date.now() - DAYS * 86400000).toISOString()
  const said = [
    ...(await fromIssues(since).catch((e) => { errors.push(String(e instanceof Error ? e.message : e)); return [] as Said[] })),
    ...(await fromCases(since, errors).catch((e) => { errors.push(String(e instanceof Error ? e.message : e)); return [] as Said[] })),
    ...(await import("./slack-products").then((m) => m.saidInSlack(since)).catch((e) => { errors.push(String(e instanceof Error ? e.message : e)); return [] as Said[] })),
  ].filter((s) => SHOPIFY_STORES[s.store] && !STOPPED_STORES[s.store])
  // Each product read once per run; 4 at a time (Product Actions waits for this list)
  const reads = new Map<string, Promise<P | null>>()
  const read = (store: string, id: string) => {
    if (!reads.has(`${store}|${id}`)) reads.set(`${store}|${id}`, readProduct(store, id))
    return reads.get(`${store}|${id}`)!
  }
  const one = async (s: Said): Promise<(StockItem | null)[]> => {
    try {
      const p = await read(s.store, s.product_id)
      if (!p) return []
      const out = [itemFor(p, s.store, s)]
      // The same product live in the other stores (one supplier item): same title, exactly
      for (const other of ISSUE_STORES as readonly string[]) {
        if (other === s.store || STOPPED_STORES[other] || !SHOPIFY_STORES[other]) continue
        for (const twin of await twinsIn(other, p.title)) {
          const q = await read(other, twin)
          if (q) out.push(itemFor(q, other, s, s.store))
        }
      }
      return out
    } catch (e) { errors.push(`${s.store} ${s.source}: ${e instanceof Error ? e.message : String(e)}`); return [] }
  }
  const sorted = said.sort((a, b) => b.at.localeCompare(a.at))
  const found: (StockItem | null)[][] = []
  for (let i = 0; i < sorted.length; i += 4) found.push(...(await Promise.all(sorted.slice(i, i + 4).map(one))))
  // Newest answer first wins for the same colour of the same product
  const items = new Map<string, StockItem>()
  for (const it of found.flat()) if (it && !items.has(`${it.store}|${it.product_id}|${it.value}`)) items.set(`${it.store}|${it.product_id}|${it.value}`, it)
  // One item per product: a whole colour (or the whole product) covers a single variant of it
  const list = Array.from(items.values())
  const covered = (it: StockItem) => it.scope === "variant" && list.some((o) => o !== it && o.store === it.store && o.product_id === it.product_id && o.scope === "colour" && it.variants.every((v) => o.variants.includes(v)))
  const body = { items: list.filter((it) => !covered(it)), errors }
  cache = { at: Date.now(), stamp, body }
  return body
}
