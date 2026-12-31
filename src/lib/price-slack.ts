// Price Deductions → Slack (server only). Every product that reaches 20 units in 30 days (tier 1), and
// again at 60 (tier 2), is posted in the supplier's #price-deductions channel, one message per product,
// in the format of the pinned post there. The supplier replies in the product's thread with
// "Old price | New price | Supplier | Valid from"; the sync reads that back into the Price Deductions
// page (status Agreed + the new price). No reply after 48 hours = one reminder in the thread.
// Follow-up lives in cs_product_flags with kind "price" (same row the page writes).
import { getServiceClient } from "./supabase"
import { SHOPIFY_STORES, STOPPED_STORES } from "./constants"
import { loadUsadropSwitch, hasSwitched } from "./usadrop-switch"
import { readStoredShipgoods } from "./shipgoods-store"
import { fetchOrderCostItems, mapStoreName } from "./shipgoods"
import { usadropProductUnits } from "./usadrop-cogs"
import { productInfo, NOT_A_PRODUCT } from "./qc-trigger"
import { slackThreadUrl } from "./qc-constants"
import { storeName } from "./slack-format"
import { openCase, patchCase, getCase, openCases, syncToSlack, withProductId, SUPPLIER_NAME, type Case, type Supplier as CaseSupplier } from "./slack-cases"
import { PRICE_TIERS, tierOf, type PriceData } from "./price-deductions"
import { saveAgreed, handleFromLink } from "./usadrop-agreed"
import { linkIfTooHigh } from "./links-1688"
import { LINK_FIELD } from "./cheaper-rules"

const MAX_POSTS = 2 // per run, so the supplier isn't flooded at once (the rest go next run)
const usd = (n: number) => `$${n.toFixed(2)}`
const now = () => new Date().toISOString()
const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

type Unit = { store: string; title: string; product_id: string; qty: number; cogs: number; estimated?: boolean }
type FlagRow = { store: string; product_title: string; status: string; note: string | null; data: PriceData | null }

// Units and cost per product (store + title, same key as the page), last 30 days. Reads the saved
// ShipGoods copy in Supabase (fast); falls back to the ShipGoods API when it doesn't cover the days.
// Plus the USAdrop orders of the Google stores (from Shopify; cost = USAdrop quote × qty, store
// average until the product has a quote). Orders ShipGoods billed anyway are only counted once.
// strict: an error when a source can't be read, for the weekly list (half the units would put the wrong products on it)
export async function priceUnits(strict = false): Promise<Unit[]> {
  const from = day(Date.now() - 30 * 86400000)
  const to = day(Date.now())
  type Line = { product_id?: string; title: string; quantity: number; product_cost: number }
  let orders: { store_name: string | null; items: Line[] }[] | null = await readStoredShipgoods(from, to).catch(() => null)
  if (!orders) orders = (await fetchOrderCostItems(from, to)).map((o) => ({ store_name: o.store_name, items: o.items }))
  const m = new Map<string, Unit>()
  for (const o of orders) {
    const store = mapStoreName(o.store_name || "")
    if (!SHOPIFY_STORES[store] || STOPPED_STORES[store]) continue
    for (const li of o.items || []) {
      if (!li.title || NOT_A_PRODUCT.test(li.title)) continue
      const k = `${store}|${li.title}`
      const u = m.get(k) || { store, title: li.title, product_id: String(li.product_id || ""), qty: 0, cogs: 0 }
      u.qty += Number(li.quantity) || 0
      u.cogs += Number(li.product_cost) || 0
      if (!u.product_id && li.product_id) u.product_id = String(li.product_id)
      m.set(k, u)
    }
  }
  const ud = await usadropProductUnits(from, to).catch((e) => { if (strict) throw e; return null })
  if (strict && ud?.failed?.length) throw new Error(`USAdrop units not read for ${ud.failed.join(", ")}`)
  for (const p of ud?.products || []) {
    if (!SHOPIFY_STORES[p.store] || STOPPED_STORES[p.store] || !p.title || NOT_A_PRODUCT.test(p.title)) continue
    const k = `${p.store}|${p.title}`
    const u = m.get(k) || { store: p.store, title: p.title, product_id: p.product_id || "", qty: 0, cogs: 0 }
    u.qty += p.qty
    u.cogs += p.cogs_usd
    // USAdrop units without a USAdrop quote are costed at the store average: an estimate, never asked about in Slack
    if (p.quoted_qty < p.qty) u.estimated = true
    if (!u.product_id && p.product_id) u.product_id = p.product_id
    m.set(k, u)
  }
  return Array.from(m.values())
}

// W8 (slack-workflows.md): one case per product in #price-deductions (slack-cases.ts). The message is edited, never re-posted;
// the 60-unit ask is a line in the same thread. The supplier's "Old price / New price / Valid from" is read back as an OFFER;
// Keano clicks Agreed on Price Deductions, which closes the case ("Agreed …" in the thread).
const HOW = "Answer in this thread with your new price per item, for example: 16.90"

// Owner, 31 Dec 2026: not a message per product any more. The case goes on Monday's list (cost-week.ts). single = Keano
// pressed "Send to Slack" on that row: that one is posted by itself, right away
async function postOne(u: Unit, prev: FlagRow | null, single = false): Promise<string> {
  const db = getServiceClient()
  const tier = tierOf(u.qty)
  const avg = u.qty ? u.cogs / u.qty : 0
  const sw = await loadUsadropSwitch()
  const supplier: CaseSupplier = hasSwitched(sw, u.store) ? "usadrop" : "shipgoods"
  const info = u.product_id ? await productInfo(u.store, u.product_id).catch(() => ({ url: null, image: null })) : { url: null, image: null }
  const key = `${u.store}|${u.title.slice(0, 300)}`
  // USAdrop asks clearly too much for what it costs on 1688: the link goes with it (owner, 25 Dec 2026)
  const link = supplier === "usadrop" && u.product_id ? await linkIfTooHigh(u.store, u.product_id, avg).catch(() => null) : null
  const fields = withProductId([
    { k: "Sold last 30 days", v: String(u.qty) }, { k: "We pay now", v: `${usd(avg)} per unit (product + shipping)` },
    ...(link ? [{ k: LINK_FIELD, v: link }] : []),
    ...(info.url ? [{ k: "Product", v: info.url }] : []),
    { k: "New price", v: "-" },
    { k: "Action required", v: `${SUPPLIER_NAME[supplier]}, we sold ${u.qty} in 30 days: send your best price per item` },
  ], u.product_id)
  const r = await openCase({ kind: "price", key, supplier, store: u.store, product: u.title, title: `${u.title.slice(0, 150)} (${storeName(u.store)}) — Price request`, fields, firstLines: single ? [HOW] : [], data: { tier, ...(single ? { single: true } : {}), ...(u.product_id ? { product_id: u.product_id } : {}) } })
  // A higher tier for a product asked before: a line in its own thread, never a second message
  if (!r.created && (r.case.data.tier as number || 0) < tier) {
    await patchCase(r.case, { set: { "Sold last 30 days": String(u.qty), "We pay now": `${usd(avg)} per unit (product + shipping)` }, status: "waiting_supplier", note: null, ...(single ? { line: `Now ${u.qty} sold in 30 days. Can you go lower?` } : { log: `${u.qty} sold in 30 days` }), data: { tier } })
  }
  if (single && !r.created && !r.case.data.single) await patchCase(r.case, { ...(r.case.ts ? {} : { line: HOW }), data: { single: true, week: undefined } })
  const fresh = await getCase("price", key)
  if (fresh && single) await syncToSlack(fresh, true)
  const after = await getCase("price", key)
  const data: PriceData = {
    ...(prev?.data || {}),
    qty30: u.qty, avg_cost: Math.round(avg * 100) / 100, tier, product_id: u.product_id || undefined,
    asked_tier: tier, slack_channel: after?.channel || undefined, slack_ts: after?.ts || undefined, requested_at: now(),
    replies: 0, last_reply: null, last_reply_at: null, reminders: 0, offered_old: null, offered_new: null, offered_by: null, valid_from: null,
  }
  const { error } = await db.from("cs_product_flags").upsert({
    kind: "price", store: u.store, product_title: u.title.slice(0, 300), status: "asked",
    note: prev?.note ?? null, data: { ...data, asked_at: now(), case_id: after?.id }, updated_at: now(),
  }, { onConflict: "kind,store,product_title" })
  if (error) throw new Error(`Saved the case, but couldn't save the status: ${error.message}`)
  return after?.ts || ""
}

async function loadFlags(): Promise<Map<string, FlagRow>> {
  const { data, error } = await getServiceClient().from("cs_product_flags").select("store,product_title,status,note,data").eq("kind", "price")
  if (error) throw new Error(error.message)
  return new Map(((data || []) as FlagRow[]).map((r) => [`${r.store}|${r.product_title}`, r]))
}

// Products at a tier the supplier hasn't been asked for yet. A row saved by hand on the page at the
// same tier counts as asked (no double message).
function toAsk(units: Unit[], flags: Map<string, FlagRow>): Unit[] {
  return units.filter((u) => {
    const tier = tierOf(u.qty)
    if (!tier || u.estimated) return false // never ask with a guessed cost (USAdrop prices only)
    const f = flags.get(`${u.store}|${u.title.slice(0, 300)}`)
    const askedTier = f?.data?.asked_tier ?? (f ? Number(f.data?.tier) || 0 : 0)
    return tier > askedTier
  }).sort((a, b) => b.qty - a.qty)
}

export async function postPriceAsks(max = MAX_POSTS): Promise<{ posted: number; waiting: number; slack_errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, waiting: 0, slack_errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const [units, flags] = await Promise.all([priceUnits(), loadFlags()])
  const list = toAsk(units, flags)
  let posted = 0
  const errors: string[] = []
  for (const u of list.slice(0, max)) {
    try {
      await postOne(u, flags.get(`${u.store}|${u.title.slice(0, 300)}`) || null)
      posted++
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to #price-deductions (channel → Integrations → Add apps)` : msg)
      break // stop, try again next run
    }
  }
  return { posted, waiting: list.length - posted, slack_errors: errors }
}

// "Send to Slack" on one row of the page
export async function sendPriceAsk(store: string, title: string): Promise<{ ts: string; url: string }> {
  if (!process.env.SLACK_BOT_TOKEN) throw new Error("SLACK_BOT_TOKEN not set in Vercel")
  const [units, flags] = await Promise.all([priceUnits(), loadFlags()])
  const u = units.find((x) => x.store === store && x.title.slice(0, 300) === title)
  if (!u) throw new Error("No units for this product in the last 30 days (ShipGoods or USAdrop)")
  if (!tierOf(u.qty)) throw new Error(`Only ${u.qty} units in 30 days; ask from ${PRICE_TIERS[0]}`)
  if (u.estimated) throw new Error("No USAdrop quote for all units yet: the cost would be a guess, so it's not asked")
  const prev = flags.get(`${store}|${title}`) || null
  if (prev?.data?.slack_ts && (prev.data.asked_tier || 0) >= tierOf(u.qty)) throw new Error("Already asked in Slack for this tier")
  const ts = await postOne(u, prev, true)
  const c = await getCase("price", `${store}|${title}`)
  if (!ts || !c?.channel) throw new Error("Saved as a case; Slack posting is paused, so it's posted when the pause is off")
  return { ts, url: slackThreadUrl(c.channel, ts) }
}

// Case ⇄ Price Deductions page: the supplier's offer (read by slack-cases.ts) shows on the page; Agreed on the page closes
// the case with "Agreed …" in the thread. Replies, reminders and the Slack read are done by the case engine.
export async function syncPriceSlack(): Promise<{ checked: number; offers: number; agreed: number; error?: string }> {
  const db = getServiceClient()
  const { data, error } = await db.from("cs_product_flags").select("store,product_title,status,note,data").eq("kind", "price")
  if (error) return { checked: 0, offers: 0, agreed: 0, error: error.message }
  const flags = new Map(((data || []) as FlagRow[]).map((r) => [`${r.store}|${r.product_title}`, r]))
  let checked = 0, offers = 0, agreed = 0
  const notSaved: string[] = []
  const cases = [...(await openCases(["price"])), ...((await db.from("slack_cases").select("*").eq("kind", "price").gte("closed_at", new Date(Date.now() - 3 * 86400000).toISOString())).data || []) as Case[]]
  for (const c of cases) {
    const f = flags.get(c.key)
    if (!f) continue
    checked++
    const offer = c.data.offer as { old?: string; next?: string; valid_from?: string } | undefined
    // On this week's list: the row links to that message
    const week = c.data.week
    if (week && week.ts !== f.data?.slack_ts) {
      f.data = { ...f.data, slack_ts: week.ts, slack_channel: week.channel, requested_at: new Date(Number(week.ts) * 1000).toISOString() }
      await db.from("cs_product_flags").update({ data: f.data, updated_at: now() }).eq("kind", "price").eq("store", f.store).eq("product_title", f.product_title)
    }
    const d = f.data || {}
    if (offer?.next && Number(offer.next) !== d.offered_new) {
      offers++
      await db.from("cs_product_flags").update({ data: { ...d, offered_old: offer.old ? Number(offer.old) : null, offered_new: Number(offer.next), valid_from: offer.valid_from || null, done_by: "slack", last_reply_at: now() }, updated_at: now() })
        .eq("kind", "price").eq("store", f.store).eq("product_title", f.product_title)
    }
    if (f.status === "agreed" && !c.closed_at) {
      const p = Number(d.agreed_price)
      // Kevin 13 Dec 2026: from now on every invoice is checked against the new price. USAdrop: the agreed price list
      // (usadrop-agreed.ts, weekly credits). ShipGoods: the agreed price on this flag (case-sources.ts syncCreditCases).
      // Only "Agreed" once the price is really on that list: without it no invoice is checked against it. Not saved = the
      // case stays open and the next run tries again (audit, 22 Dec 2026)
      if (p && c.supplier === "usadrop") {
        try {
          let link = c.fields.find((x) => x.k === "Product")?.v || ""
          const pid = String(c.data.product_id || d.product_id || "")
          if (!handleFromLink(link) && c.store && pid) link = (await productInfo(c.store, pid)).url || ""
          if (!(await saveAgreed([{ store: c.store || "", handle: handleFromLink(link), title: c.product || f.product_title, price_usd: p }]))) throw new Error("no product link")
        } catch (e) {
          notSaved.push(`${c.product || f.product_title}: the agreed price ${usd(p)} isn't saved (${e instanceof Error ? e.message : String(e)}), so the case stays open`)
          continue
        }
      }
      agreed++
      const ask = c.supplier === "usadrop" ? "Please change it in your quotation sheet and use it on every invoice from now on." : "Please use it on every invoice from now on."
      await patchCase(c, { status: "resolved", note: p ? `agreed ${usd(p)}` : "agreed", line: `Agreed: ${p ? usd(p) : "your price"}${d.valid_from ? ` from ${d.valid_from}` : " from today"}. ${ask}`, set: p ? { "New price": usd(p) } : {} })
    }
  }
  return { checked, offers, agreed, ...(notSaved.length ? { error: notSaved.join("; ") } : {}) }
}

// Cron: read replies (and remind), then post the next products
// Coach Kevin, 13 Dec 2026: the quoted price per item is fixed; at 20 sold an automatic price-deduction ask (again at 60),
// and once a lower price is agreed it's tracked on every invoice. Max 5 new asks per run.
export async function runPriceSlack() {
  const sync = await syncPriceSlack().catch((e) => ({ error: e instanceof Error ? e.message : String(e) }))
  const post = await postPriceAsks().catch((e) => ({ posted: 0, waiting: 0, slack_errors: [e instanceof Error ? e.message : String(e)] }))
  return { sync, post }
}
