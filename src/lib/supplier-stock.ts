// Supplier says a colour (or one variant) is out of stock → turned off in our store (server only).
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
// item is gone as soon as Shopify reads it sold out.
// Since 24 Dec 2026 (owner: "make it a automation") stock-auto.ts turns these off by itself, in every 15-minute case run.
// What it can't do itself (said more than 14 days ago, no feed room today, Shopify keeps selling it) stays on Product
// Actions with the reason. This file only reads.
import { getServiceClient } from "./supabase"
import { gql } from "./variant-images"
import { shopOrder } from "./case-sources"
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { SUPPLIER_NAME, type Case, type Supplier } from "./slack-cases"
import { parseWords, orderNumbersIn } from "./slack-words"
import { ISSUE_STORES, type Decision, type FixState } from "./supplier-issues"
import { scopeOf, lineFor, colourOf, normTitle, namedGone, backInStock } from "./supplier-stock-words"
import { hasSwitched, loadUsadropSwitch } from "./usadrop-switch"
import { groupOf, isOnReason, leftOver, MAX_AGE_DAYS, WHOLE, titlesIn, usedUp, type Moment, type StockData } from "./stock-auto-rules"
import { caseMoments, loadStockState, offsOf, stockCases, switchRows, type SwitchRow } from "./stock-memory"

export type StockItem = {
  store: string; product_id: string; title: string
  scope: "colour" | "variant"; option: string | null; value: string // value = the colour, or the variant title
  variants: string[] // still on sale in Shopify, these go offline
  all: boolean // nothing else of the product is on sale
  said: string; source: string; at: string
  other_store?: string // the same product in another store (the supplier's answer was about that store's order)
  variant_ids: string[]; supplier: Supplier
  auto?: string // Product Actions: goes off by itself, or why it didn't
}
// variant_id: the variant on the order. Sizes can be renumbered after it ("AU 5" is another size now)
export type Said = { store: string; product_id: string; variant: string; variant_id?: string; words: string; source: string; at: string; supplier?: Supplier }
type V = { id: string; title: string; availableForSale: boolean; selectedOptions: { name: string; value: string }[] }
export type P = { id: string; title: string; handle?: string; status: string; variants: { nodes: V[] } }

const DAYS = 60
const Q = `query($id: ID!) { product(id: $id) { id title handle status variants(first: 250) { nodes { id title availableForSale selectedOptions { name value } } } } }`
const short = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)
const day = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })

export async function readProduct(store: string, id: string): Promise<P | null> {
  const d = await gql(store, Q, { id: `gid://shopify/Product/${id}` })
  return (d?.product as P) || null
}

// When the supplier last said it's out of stock. null = their newest word is that it's back. fallback: no such line.
// ("read again (…" is our own second look at an old line, not a new message)
export function saidAt(lines: { at: string; text: string }[], fallback: string): string | null {
  const own = lines.filter((l) => !/^read again \(/i.test(l.text)).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  let out: string | null = null, back: string | null = null
  for (const l of own) {
    const w = parseWords(l.text)
    if (backInStock(l.text)) back = l.at
    else if (w.problem === "out of stock" || w.size_missing) out = l.at
  }
  const at = out || fallback
  return back && Date.parse(back) >= Date.parse(at) ? null : at
}

async function fromIssues(): Promise<Said[]> {
  // By the day of the issue 60 days back: an older issue can have a new "out of stock" message (its own time decides)
  const { data, error } = await getServiceClient().from("supplier_issues").select("id,store,product_id,variant,order_number,details,messages,created_at,supplier,decision,product_fixes")
    .eq("problem", "Out of stock").gte("created_at", new Date(Date.now() - DAYS * 86400000).toISOString()).limit(500)
  if (error) throw new Error(`USAdrop Issues: ${error.message}`)
  type Row = { id: number; store: string; product_id: string | null; variant: string | null; order_number: string | null; decision: Decision | null; product_fixes: Record<string, FixState> | null; details: string | null; messages: { by: string; text: string; at?: string }[] | null; created_at: string; supplier: string }
  return ((data || []) as Row[]).filter((r) => r.product_id && r.variant).flatMap((r) => {
    // Keano decided it himself: "Disapprove" on "take it offline", or an alternative the supplier ships for this product
    const own = r.product_fixes?.pause
    if (own?.status === "rejected" || (r.decision === "approved" && !/\d/.test(r.order_number || ""))) return []
    // He took only these variants offline: exactly those, also in the other stores
    const only = !!own?.applied && own.scope === "variants"
    const at = saidAt((r.messages || []).filter((m) => m.by === r.supplier && m.at).map((m) => ({ at: m.at!, text: m.text })), r.created_at)
    // Several variants on one issue ("Blue / S, Blue / M"): each one; "all" = the whole product (the issue form asks for it)
    const all = /^\s*all(?:\s+variants?)?\s*$/i.test(r.variant || "")
    const list = all ? [""] : (r.variant || "").split(/\s*[,，;]\s*/).filter(Boolean)
    return at === null ? [] : list.map((variant) => ({
      store: r.store, product_id: String(r.product_id), variant,
      // Only the supplier's own words decide the scope (Keano's replies on the issue don't)
      words: all ? "the whole product is out of stock" : only ? "" : [r.details || "", ...(r.messages || []).filter((m) => m.by !== "Keano").map((m) => m.text)].join(" "),
      source: `USAdrop issue #${r.id}${list.length > 1 ? ` (${variant})` : ""}`, at,
      ...((Object.keys(SUPPLIER_NAME) as Supplier[]).filter((x) => SUPPLIER_NAME[x] === r.supplier).map((supplier) => ({ supplier }))[0] || {}),
    }))
  })
}

async function fromCases(since: string, errors: string[], skip: (store: string, source: string, at: string) => boolean): Promise<Said[]> {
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
  const fromOrder = async (store: string, num: string, text: string, words: string, at: string | null, supplier: Supplier) => {
    if (seen.has(`${store}|${num}`) || STOPPED_STORES[store]) return
    seen.add(`${store}|${num}`)
    if (!at || at < since || skip(store, `order ${num}`, at)) return
    try {
      const o = await shopOrder(store, num)
      const line = lineFor((o?.line_items || []).filter((l) => l.product_id), text)
      if (line?.variant_title) out.push({ store, product_id: String(line.product_id), variant: line.variant_title, ...(line.variant_id ? { variant_id: String(line.variant_id) } : {}), words, source: `order ${num}`, at, supplier })
    } catch (e) { errors.push(`${store} order ${num}: ${e instanceof Error ? e.message : String(e)}`) }
  }
  // 1. Order cases the supplier answered "out of stock" / "size not available". One order can have two cases (not shipped
  // and no quote): the supplier's lines of both count together, their own words before the case's Problem line
  const orders = new Map<string, Case[]>()
  for (const c of all) {
    if (!/stock|size not available/i.test(field(c, "Problem")) || !c.store || !c.order_number) continue
    const k = `${c.store}|${digits(c.order_number)}|${c.supplier}`
    orders.set(k, [...(orders.get(k) || []), c])
  }
  for (const cs of Array.from(orders.values())) {
    const c = cs[0], lines = cs.flatMap(linesOf).sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
    const text = cs.map((x) => `${field(x, "Product")} ${field(x, "Items without a quote")}`).join(" ")
    const opened = cs.map((x) => x.opened_at).sort((a, b) => Date.parse(a) - Date.parse(b))[0]
    await fromOrder(c.store!, digits(c.order_number), text, lines.map((l) => l.text).join(" ") || field(c, "Problem"), saidAt(lines, opened), c.supplier)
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
        const at = saidAt(lines, l.at)
        if (stores.length === 1) await fromOrder(stores[0], n, l.text, words, at && at > l.at ? at : at && l.at, c.supplier)
      }
    }
  }
  return out
}

// The ordered variant has another name now, and its old name belongs to another one (shoe sizes renumbered since the
// order): "AU 5" can be either, so one variant is never switched on that name. Its colour is still sure.
const movedOn = (p: P, s: Said) => {
  const v = s.variant_id ? p.variants.nodes.find((x) => x.id.split("/").pop() === s.variant_id) : undefined
  return !!v && normTitle(v.title) !== normTitle(s.variant) && p.variants.nodes.some((x) => normTitle(x.title) === normTitle(s.variant))
}
// What to take offline on one product, from one supplier answer. null = nothing (sold out already, draft, no match)
export function itemFor(p: P, store: string, s: Said, other?: string): StockItem | null {
  if (p.status !== "ACTIVE") return null
  const vs = p.variants.nodes
  const ordered = (!other && s.variant_id ? vs.find((v) => v.id.split("/").pop() === s.variant_id) : undefined) || vs.find((v) => normTitle(v.title) === normTitle(s.variant))
  const scope = scopeOf(s.words), moved = !other && movedOn(p, s)
  let pick: V[], option: string | null = null, value: string
  const hasColour = vs.some((v) => colourOf(v.selectedOptions))
  // The colour or size the supplier names itself comes first ("gray is out of stock, only black and brown are available"
  // on an order of the grey one = grey in every size). A size is one variant: in the ordered colour, or the only colour.
  const names = Array.from(new Set(vs.flatMap((v) => v.selectedOptions.map((o) => o.name))))
  const named = namedGone(s.words, names.map((name) => ({ name, values: vs.flatMap((v) => v.selectedOptions.filter((o) => o.name === name).map((o) => o.value)) })))
  if (scope === "whole") {
    value = WHOLE
    pick = vs
  } else if (named?.colour) {
    option = named.option
    value = named.value
    pick = vs.filter((v) => v.selectedOptions.some((o) => o.name === named.option && o.value === named.value))
  } else if (named) {
    const col = ordered ? colourOf(ordered.selectedOptions)?.value : undefined
    pick = vs.filter((v) => v.selectedOptions.some((o) => o.name === named.option && o.value === named.value) && (!col || colourOf(v.selectedOptions)?.value === col))
    if (pick.length !== 1 || moved) return null
    value = pick[0].title
  } else if (scope === "colour" && !hasColour) {
    // No colour option: the product comes in one colour only, so that colour gone = every size
    value = WHOLE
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
    if (!ordered || moved) return null
    value = ordered.title
    pick = [ordered]
  }
  const onSale = pick.filter((v) => v.availableForSale)
  if (!onSale.length) return null
  const allOnSale = vs.filter((v) => v.availableForSale)
  return {
    store, product_id: p.id.split("/").pop() || p.id, title: p.title, scope: scope === "whole" ? "colour" : named ? (named.colour ? "colour" : "variant") : scope, option, value,
    variants: onSale.map((v) => v.title), variant_ids: onSale.map((v) => v.id), all: onSale.length === allOnSale.length, supplier: s.supplier || "usadrop",
    said: short(s.words.replace(/<@[A-Z0-9]+>/g, "").replace(/\s+/g, " ").trim()), source: `${s.source}, ${day(s.at)}`, at: s.at,
    ...(other ? { other_store: other } : {}),
  }
}

// The same product (exact same title) in another store: Shopify's own search, then the exact title checked. Live ones, and
// whether there is a draft (nothing changes there, but it can go live with the colour that is out of stock)
const TWINS = `query($q: String!) { products(first: 20, query: $q) { nodes { id title status } } }`
async function twinsIn(store: string, title: string): Promise<{ live: string[]; draft: boolean }> {
  const d = await gql(store, TWINS, { q: `title:"${title.replace(/["\\]/g, " ")}"` })
  const same = ((d?.products?.nodes || []) as { id: string; title: string; status: string }[]).filter((x) => normTitle(x.title) === normTitle(title))
  return { live: same.filter((x) => x.status === "ACTIVE").map((x) => x.id.split("/").pop() || x.id), draft: same.some((x) => x.status === "DRAFT") }
}

// One supplier message and what it still has to change in our stores. settled = nothing: those variants are all off
// already, or were turned off or on again after it was said (then an old message never turns them off again)
export type Statement = { key: string; items: StockItem[]; settled: boolean }
const allOn = (p: P): P => ({ ...p, variants: { nodes: p.variants.nodes.map((v) => ({ ...v, availableForSale: true })) } })

export async function readStatements(days: number): Promise<{ items: StockItem[]; settled: string[]; errors: string[] }> {
  const errors: string[] = []
  const since = new Date(Date.now() - days * 86400000).toISOString()
  // Not readable = no list at all: without them a colour that went on again could be turned off a second time
  const [sw, state, cases, rows] = await Promise.all([loadUsadropSwitch(), loadStockState(), stockCases(), switchRows()])
  const moments = caseMoments(cases)
  // Our own "back in stock" changes are on their case, with the time the supplier said it
  const byHand = rows.on.filter((r) => !isOnReason(r.reason))
  const supplierOf = (store: string): Supplier => (hasSwitched(sw, store) ? "usadrop" : "shipgoods")
  const keyOf = (store: string, source: string, at: string) => `${store}|${source}|${new Date(at).toISOString()}`
  const done = (store: string, source: string, at: string) => !!state.done[keyOf(store, source, at)]
  const failed = (e: unknown) => { errors.push(String(e instanceof Error ? e.message : e)); return [] as Said[] }
  const said = [
    ...(await fromIssues().catch(failed)),
    ...(await fromCases(since, errors, done).catch(failed)),
    ...(await import("./slack-products").then((m) => m.saidInSlack(since)).catch(failed)),
    // Only the store's supplier of today: what the old supplier can't ship doesn't matter any more
  ].map((s) => ({ ...s, at: new Date(s.at).toISOString(), supplier: s.supplier || supplierOf(s.store) }))
    .filter((s) => s.at >= since && SHOPIFY_STORES[s.store] && !STOPPED_STORES[s.store] && s.supplier === supplierOf(s.store) && !done(s.store, s.source, s.at))
  // Each product read once per run; 4 at a time (Product Actions waits for this list)
  const reads = new Map<string, Promise<P | null>>()
  const read = (store: string, id: string) => {
    if (!reads.has(`${store}|${id}`)) reads.set(`${store}|${id}`, readProduct(store, id))
    return reads.get(`${store}|${id}`)!
  }
  const fresh = (p: P, it: StockItem | null): StockItem | null => {
    if (!it) return null
    const titles = p.variants.nodes.map((v) => v.title)
    const of = (rs: SwitchRow[]): Moment[] => rs.filter((r) => r.store === it.store && r.product_id === it.product_id).map((r) => ({ store: r.store, product_id: r.product_id, at: r.applied_at, titles: titlesIn(r.new_value, titles) }))
    // Keano put (part of) it back on sale after the message: his choice, so the message changes nothing here any more
    return usedUp(it, of(byHand)) ? null : leftOver(it, [...moments, ...of(rows.off)])
  }
  // The supplier said it's back after this message: also what is a draft in another store now may be sold again
  const backSince = (s: (typeof said)[number], it: StockItem) => cases.some((c) => (c.data as unknown as StockData).group === groupOf(s.supplier, it.title, it.value)
    && [(c.data as unknown as StockData).back_at, ...offsOf(c).map((o) => o.on_said_at || o.on_at)].some((t) => t && Date.parse(t) >= Date.parse(s.at)))
  // Their older "it's back" still waits for room in the feed: this newer message is needed after that
  const backWaits = (s: (typeof said)[number], p: P) => cases.some((c) => {
    const back = (c.data as unknown as StockData).back_at
    return !!back && Date.parse(back) < Date.parse(s.at) && offsOf(c).some((o) => o.store === s.store && `gid://shopify/Product/${o.product_id}` === p.id)
  })
  const one = async (s: (typeof said)[number]): Promise<Statement> => {
    const key = keyOf(s.store, s.source, s.at)
    try {
      const p = await read(s.store, s.product_id)
      if (!p) return { key, items: [], settled: true } // deleted in Shopify
      const items = [fresh(p, itemFor(p, s.store, s))]
      const would = itemFor(allOn(p), s.store, s), moved = movedOn(p, s)
      let later = backWaits(s, p)
      // The same product live in the other stores of this supplier (one supplier item): same title, exactly
      for (const other of ISSUE_STORES as readonly string[]) {
        if (other === s.store || STOPPED_STORES[other] || !SHOPIFY_STORES[other] || supplierOf(other) !== s.supplier) continue
        const twins = await twinsIn(other, p.title)
        for (const twin of twins.live) {
          const q = await read(other, twin)
          const it = q && itemFor(q, other, s, s.store)
          if (q && it && !(moved && it.scope === "variant") && !backSince(s, it)) items.push(fresh(q, it))
        }
        if (twins.draft && would && !backSince(s, would)) later = true
      }
      const left = items.filter((x): x is StockItem => !!x)
      // A draft, or a colour or size that isn't clear, can still need it later: read again next time
      return { key, items: left, settled: !left.length && !!would && !later }
    } catch (e) { errors.push(`${s.store} ${s.source}: ${e instanceof Error ? e.message : String(e)}`); return { key, items: [], settled: false } }
  }
  const sorted = said.sort((a, b) => b.at.localeCompare(a.at))
  const found: Statement[] = []
  for (let i = 0; i < sorted.length; i += 4) found.push(...(await Promise.all(sorted.slice(i, i + 4).map(one))))
  // Newest answer first wins for the same colour of the same product
  const items = new Map<string, StockItem>()
  for (const it of found.flatMap((f) => f.items)) if (!items.has(itemKey(it))) items.set(itemKey(it), it)
  // One item per product: a whole colour (or the whole product) covers a single variant of it
  const list = Array.from(items.values())
  const covered = (it: StockItem) => it.scope === "variant" && list.some((o) => o !== it && o.store === it.store && o.product_id === it.product_id && o.scope === "colour" && it.variants.every((v) => o.variants.includes(v)))
  return { items: list.filter((it) => !covered(it)), settled: found.filter((f) => f.settled).map((f) => f.key), errors }
}
export const itemKey = (it: Pick<StockItem, "store" | "product_id" | "value">) => `${it.store}|${it.product_id}|${it.value}`

let cache: { at: number; stamp: string | null; body: { items: StockItem[]; errors: string[] } } | null = null

// For Product Actions: what is still on sale, with why it is (it goes by itself in the next case run, or it can't)
export async function supplierStock(fresh = false): Promise<{ items: StockItem[]; errors: string[] }> {
  const stamp = await import("./slack-products").then((m) => m.slackStamp()).catch(() => null)
  if (!fresh && cache && cache.stamp === stamp && Date.now() - cache.at < 10 * 60_000) return cache.body
  const [{ items, errors }, state] = await Promise.all([readStatements(DAYS), loadStockState()])
  const old = new Date(Date.now() - MAX_AGE_DAYS * 86400000).toISOString()
  const auto = (it: StockItem) => it.at < old ? `The supplier said it more than ${MAX_AGE_DAYS} days ago, so it doesn't go by itself: approve it if it's still out of stock.`
    : state.failed[itemKey(it)] ? `It couldn't go by itself yet: ${state.failed[itemKey(it)].why}`
    : "It turns off by itself within about 15 minutes. You don't have to do anything."
  const body = { items: items.map((it) => ({ ...it, auto: auto(it) })), errors }
  cache = { at: Date.now(), stamp, body }
  return body
}
