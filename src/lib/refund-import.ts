// Copies Shopify refunds that CS didn't log by hand into the CS refund log (cs_refunds), so
// CS Reports, Risky Products and refund approvals have data even when nobody logs.
// An imported row says where it came from, guesses the reason from the refund note, and can be
// corrected on the Refunds page. Orders that CS already logged are left alone, except for a later refund on top of
// what they logged (refundsToImport, refund-rows.ts; audit, 22 Dec 2026).
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { getServiceClient } from "@/lib/supabase"
import { eurToSave, fetchEurRates } from "@/lib/currency"
import { shopDay } from "@/lib/finance-guards"
import { selectAll } from "@/lib/opportunity-db"
import { EXTRA_MARK, GUESS_TEXT, IMPORTED_BY, refundTag, refundsToImport } from "@/lib/refund-rows"

const API = "2026-10"
export { IMPORTED_BY }

const Q = `query($q: String!, $after: String) {
  shop { ianaTimezone }
  orders(first: 25, query: $q, after: $after, sortKey: UPDATED_AT) {
    nodes {
      legacyResourceId name email test cancelledAt displayFulfillmentStatus
      totalPriceSet { shopMoney { amount currencyCode } }
      refunds(first: 10) {
        legacyResourceId createdAt note
        totalRefundedSet { shopMoney { amount } }
        refundLineItems(first: 20) {
          nodes { quantity priceSet { shopMoney { amount } } lineItem { title variantTitle product { legacyResourceId } } }
        }
      }
    }
    pageInfo { hasNextPage endCursor }
  }
}`

type Refund = {
  legacyResourceId: string
  createdAt: string
  note: string | null
  totalRefundedSet: { shopMoney: { amount: string } }
  refundLineItems: { nodes: { quantity: number; priceSet: { shopMoney: { amount: string } }; lineItem: { title: string; variantTitle: string | null; product: { legacyResourceId: string } | null } }[] }
}
type Order = {
  legacyResourceId: string
  name: string
  email: string | null
  test: boolean
  cancelledAt: string | null
  displayFulfillmentStatus: string | null
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } }
  refunds: Refund[]
}

async function gql<T>(domain: string, token: string, variables: Record<string, unknown>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`https://${domain}/admin/api/${API}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query: Q, variables }),
      cache: "no-store",
      signal: AbortSignal.timeout(20000),
    })
    if (res.status === 429 && attempt < 4) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue }
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const j = await res.json()
    if (j.errors?.some((e: { extensions?: { code?: string } }) => e.extensions?.code === "THROTTLED") && attempt < 4) { await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); continue }
    if (j.errors?.length) throw new Error(j.errors[0].message)
    return j.data as T
  }
}

// Best guess from the refund note and the order; CS can change it.
function guessReason(note: string, o: Order): string {
  const n = note.toLowerCase()
  if (/chargeback|dispute/.test(n)) return "chargeback"
  if (/wrong size/.test(n)) return "wrong_size_received"
  if (/missing (item|piece)|ontbreekt/.test(n)) return "missing_item"
  if (/wrong (item|colou?r|product)|verkeerd/.test(n)) return "wrong_item"
  if (/damag|beschadig/.test(n)) return "damaged"
  if (/defect|broken|quality|kapot|kwaliteit|ripped|torn|hole/.test(n)) return "quality_defect"
  if (/too (small|tight)|te klein|runs small/.test(n)) return "size_too_small"
  if (/too (big|large|loose)|te groot|runs (big|large)/.test(n)) return "size_too_big"
  if (/size|fit|maat/.test(n)) return "size_fit"
  if (/not (received|arrived|delivered)|lost|never arrived|niet ontvangen/.test(n)) return "not_received"
  if (/late|delay|took too long/.test(n)) return "late_delivery"
  if (/out of stock|\boos\b|uitverkocht/.test(n)) return "out_of_stock"
  if (/return(ed)? to (the )?sender/.test(n)) return "returned_to_sender"
  if (/goodwill|discount|compensat|ladder/.test(n)) return "goodwill"
  if (/changed (my|her|his|their)? ?mind|money.?back|30.?day|return/.test(n)) return "changed_mind"
  if (/cancel/.test(n) || (o.cancelledAt && o.displayFulfillmentStatus === "UNFULFILLED")) return "cancel_before_dispatch"
  if (/not as (described|expected)|different|looks? (different|cheap)/.test(n)) return "not_as_described"
  return "other"
}

// Refunds logged or imported while the ECB rates couldn't be read have no euro amount yet: filled in here, at the rate of
// their own refund date, as soon as the rates are there. At most 200 a run, from the newest 300 days first, so the rates of
// one run are never asked over years. Only the euro amount, never the refund itself, and never one that is already known
// (owner, 2 Jan 2027: "go fix all"). Returns how many were filled in.
export async function fillOpenEuros(): Promise<number> {
  const db = getServiceClient()
  const day = (r: { refund_date: string }) => String(r.refund_date).slice(0, 10)
  const open = (await selectAll<{ id: number; amount: number | string | null; currency: string; refund_date: string }>(db, "cs_refunds", "id,amount,currency,refund_date", (q) => q.is("amount_eur", null), "id"))
    .filter((r) => r.amount != null && ["EUR", "USD", "GBP", "AUD"].includes(r.currency)).sort((a, b) => day(b).localeCompare(day(a))).slice(0, 200)
  if (!open.length) return 0
  const to = day(open[0]), from = new Date(Date.parse(to) - 300 * 86400000).toISOString().slice(0, 10)
  const now = open.filter((r) => day(r) >= from)
  const fx = await fetchEurRates(day(now[now.length - 1]), to)
  let filled = 0
  for (const r of now) {
    const eur = eurToSave(Number(r.amount), r.currency, day(r), fx)
    if (eur == null) continue
    const { error } = await db.from("cs_refunds").update({ amount_eur: eur }).eq("id", r.id).eq("amount", r.amount).is("amount_eur", null)
    if (error) throw new Error(error.message)
    filled++
  }
  return filled
}

export async function importShopifyRefunds(days = 45): Promise<{ imported: number; skipped: number; failed: string[]; euros_filled: number }> {
  const db = getServiceClient()
  const since = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  // Each refund in EUR at the ECB rate of its own refund date, like P&L (audit, 20 Dec 2026: was today's rate)
  const fx = await fetchEurRates(since, new Date().toISOString().slice(0, 10))
  let imported = 0
  let skipped = 0
  const failed: string[] = []
  const euros_filled = await fillOpenEuros().catch((e) => { failed.push(`open euro amounts: ${e instanceof Error ? e.message : String(e)}`); return 0 })

  for (const [store, cfg] of Object.entries(SHOPIFY_STORES)) {
    try {
      const token = await getShopifyToken(cfg.domain, cfg.envKey)
      if (!token) throw new Error("no Shopify credentials")
      const orders: Order[] = []
      let after: string | null = null
      let tz = ""
      for (let page = 0; page < 40; page++) {
        type Page = { shop?: { ianaTimezone?: string }; orders: { nodes: Order[]; pageInfo: { hasNextPage: boolean; endCursor: string } } }
        const data: Page = await gql<Page>(cfg.domain, token, {
          q: `updated_at:>=${since} AND (financial_status:refunded OR financial_status:partially_refunded)`,
          after,
        })
        tz = tz || data.shop?.ianaTimezone || ""
        orders.push(...data.orders.nodes.filter((o) => !o.test && o.refunds?.length))
        if (!data.orders.pageInfo.hasNextPage) break
        after = data.orders.pageInfo.endCursor
      }
      if (!orders.length) continue

      // What's already in the log for these orders
      const ids = orders.map((o) => o.legacyResourceId)
      const { data: logged, error } = await db.from("cs_refunds").select("shopify_order_id,logged_by,reason_note,approval_status,shopify_status,shopify_refunded_at").eq("store", store).in("shopify_order_id", ids)
      if (error) throw new Error(error.message)
      // CS rows logged without "Find" have no order id yet: match those on the order number
      const { data: loose, error: looseError } = await db.from("cs_refunds").select("order_number").eq("store", store).is("shopify_order_id", null).neq("logged_by", IMPORTED_BY)
      if (looseError) throw new Error(looseError.message)
      const looseNums = new Set((loose || []).map((r) => String(r.order_number || "").replace(/\D/g, "")))

      const rows: Record<string, unknown>[] = []
      for (const o of orders) {
        const todo = refundsToImport(o.refunds, (logged || []).filter((r) => String(r.shopify_order_id) === o.legacyResourceId), looseNums.has(o.name.replace(/\D/g, "")))
        skipped += o.refunds.length - todo.refunds.length
        const total = Number(o.totalPriceSet.shopMoney.amount) || 0
        const currency = o.totalPriceSet.shopMoney.currencyCode
        for (const r of todo.refunds) {
          const amount = Math.round((Number(r.totalRefundedSet.shopMoney.amount) || 0) * 100) / 100
          if (amount <= 0 || r.createdAt.slice(0, 10) < since) continue
          // The shop's own day (as the revenue and the P&L refunds count it), not the UTC day: a late-evening US refund
          // belongs to that evening (audit, 20 Dec 2026)
          const refundDate = tz ? shopDay(r.createdAt, tz) : r.createdAt.slice(0, 10)
          const amountEur = eurToSave(amount, currency, refundDate, fx) // null = no ECB rate read: fillOpenEuros does it next time
          // Already paid out in Shopify, so above the limit it's flagged for the Owner, not "waiting"
          const approval = "not_needed"
          const note = (r.note || "").trim()
          rows.push({
            store,
            refund_date: refundDate,
            order_number: o.name.startsWith("#") ? o.name : `#${o.name}`,
            shopify_order_id: o.legacyResourceId,
            customer_email: o.email,
            refund_type: total > 0 && amount >= total - 0.01 ? "full" : "partial",
            reason: guessReason(note, o),
            reason_note: `${note ? `Shopify note: ${note}. ` : ""}${GUESS_TEXT} ${refundTag(r.legacyResourceId)}${todo.extra ? ` ${EXTRA_MARK}` : ""}`,
            percentage: total > 0 ? Math.round((amount / total) * 1000) / 10 : null,
            amount,
            currency,
            order_total: total || null,
            items: r.refundLineItems.nodes.map((li) => ({
              title: li.lineItem.title,
              variant: li.lineItem.variantTitle,
              qty: li.quantity,
              price: li.quantity ? Math.round(((Number(li.priceSet.shopMoney.amount) || 0) / li.quantity) * 100) / 100 : 0,
              product_id: li.lineItem.product?.legacyResourceId || null,
            })),
            logged_by: IMPORTED_BY,
            amount_eur: amountEur,
            approval_status: approval,
            shopify_status: "refunded",
            shopify_refunded: amount,
            shopify_refunded_at: r.createdAt,
            shopify_checked_at: new Date().toISOString(),
          })
        }
      }
      if (rows.length) {
        const ins = await db.from("cs_refunds").insert(rows)
        if (ins.error) throw new Error(ins.error.message)
        imported += rows.length
      }
    } catch (e) {
      failed.push(`${store}: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return { imported, skipped, failed, euros_filled }
}
