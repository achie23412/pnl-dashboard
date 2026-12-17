// USAdrop's own order data, read by the dashboard itself (owner, 17 Dec 2026: "make it a loop info going in and going
// out and sync everything" → "Dashboard logs in"). The dashboard logs in to app.usadrop.com with the owner's USAdrop
// login (Vercel env USADROP_EMAIL + USADROP_PASSWORD, set by the owner; never in code or the database), the same way
// USAdrop's own login page does (POST /api/Login/GetJwtToken {email, pwd} → a token valid for 1 hour), and reads the
// order list (POST /api/Order/GetOrderList2). Every quoted order goes through the same import as before
// (ordersFromUsadrop → saveOrderQuotes): the quote becomes the order's COGS until its invoice is uploaded, products
// without a USAdrop price get their first price, and an order USAdrop shows as paid is marked paid.
// Runs every 2 hours with the supplier cases (case-run.ts) and from the "Sync USAdrop orders" button on Quotations.
import { getServiceClient } from "@/lib/supabase"
import { loadUsadropSwitch } from "@/lib/usadrop-switch"
import { ordersFromUsadrop, saveOrderQuotes, loadOrderQuotes, type UsadropApiOrder } from "@/lib/usadrop-order-quotes"

const BASE = "https://app.usadrop.com"
const KV = "usadrop-order-sync"

type ApiLine = { ProductName?: string; Spec?: string; Num?: number; QuotedPrice?: number; OlProductRelationId?: string | number | null }
type ApiOrder = {
  SalesRecord?: string; OrderTime?: string; IsQuotedPrice?: boolean; QuotedPrice?: number; IsPayment?: boolean
  CountryCode?: string; OrderStatus?: string; OrderDetailVos?: ApiLine[]
}

export const usadropLoginSet = () => !!(process.env.USADROP_EMAIL?.trim() && process.env.USADROP_PASSWORD)

let token: { value: string; until: number } | null = null

async function login(): Promise<string> {
  if (token && Date.now() < token.until) return token.value
  const email = process.env.USADROP_EMAIL?.trim(), pwd = process.env.USADROP_PASSWORD
  if (!email || !pwd) throw new Error("No USAdrop login in Vercel yet (USADROP_EMAIL and USADROP_PASSWORD)")
  const res = await fetch(`${BASE}/api/Login/GetJwtToken`, {
    method: "POST",
    headers: { Accept: "application/json, text/plain, */*", "Content-Type": "application/json;charset=UTF-8" },
    body: JSON.stringify({ email, pwd }),
    cache: "no-store", signal: AbortSignal.timeout(20000),
  })
  const j = await res.json().catch(() => null) as { Success?: boolean; ErrMsg?: string; Result?: { Token?: string; ExpiresIn?: number } } | null
  const t = j?.Result?.Token
  if (!res.ok || !j?.Success || !t) throw new Error(`USAdrop login failed: ${j?.ErrMsg || `HTTP ${res.status}`}`)
  // Keep it a little shorter than USAdrop's own expiry (1 hour on 17 Dec 2026)
  const secs = Number(j.Result?.ExpiresIn) > 0 ? Number(j.Result?.ExpiresIn) : 3600
  token = { value: t, until: Date.now() + Math.max(60, secs - 120) * 1000 }
  return t
}

async function orderPage(page: number, retry = true): Promise<{ total: number; items: ApiOrder[] }> {
  const t = await login()
  const res = await fetch(`${BASE}/api/Order/GetOrderList2`, {
    method: "POST",
    headers: { Accept: "application/json, text/plain, */*", "Content-Type": "application/json;charset=UTF-8", Authorization: `Bearer ${t}` },
    body: JSON.stringify({ CurrentPageIndex: page, PageSize: 100, Keywords: "", Filter: { TabType: 0, UserId: "", SalesRecord: "", CustomerPayment: "", ProductName: "", Contact: "", CountryCode: "", OrderStatus: "" } }),
    cache: "no-store", signal: AbortSignal.timeout(30000),
  })
  if (res.status === 401 && retry) { token = null; return orderPage(page, false) }
  const j = await res.json().catch(() => null) as { TotalItems?: number; Items?: ApiOrder[] } | null
  if (!res.ok || !j || j.TotalItems == null) throw new Error(`USAdrop order list: HTTP ${res.status}`)
  return { total: Number(j.TotalItems), items: j.Items || [] }
}

// USAdrop's orders from `since` on (newest first; stops at the first page that is all older)
export async function fetchUsadropOrders(since: string): Promise<ApiOrder[]> {
  const out: ApiOrder[] = []
  for (let page = 1; page <= 30; page++) {
    const { total, items } = await orderPage(page)
    out.push(...items.filter((o) => String(o.OrderTime || "").slice(0, 10) >= since))
    if (!items.length || page * 100 >= total) break
    if (items.every((o) => String(o.OrderTime || "").slice(0, 10) < since)) break
  }
  return out
}

const toApiOrder = (o: ApiOrder): UsadropApiOrder => ({
  order: String(o.SalesRecord || ""),
  date: String(o.OrderTime || "").slice(0, 10) || null,
  amount_usd: Number(o.QuotedPrice) || 0,
  country: o.CountryCode || null,
  paid: !!o.IsPayment,
  lines: (o.OrderDetailVos || []).filter((l) => Number(l.Num) > 0).map((l) => ({
    product_id: l.OlProductRelationId != null && String(l.OlProductRelationId) !== "" ? String(l.OlProductRelationId) : null,
    title: String(l.ProductName || ""), variant: String(l.Spec || "").trim(), qty: Number(l.Num) || 0, unit_usd: Number(l.QuotedPrice) || 0,
  })),
})

export type UsadropOrderSync = {
  ran_at: string; ok: boolean; skipped?: string; error?: string
  read: number; quoted: number; saved: number; paid: number; prices: number; not_quoted: number; problems: string[]
}

// Read USAdrop's orders since the first store's switch and save the quotes that are new or changed
export async function syncUsadropOrders(): Promise<UsadropOrderSync> {
  const out: UsadropOrderSync = { ran_at: new Date().toISOString(), ok: false, read: 0, quoted: 0, saved: 0, paid: 0, prices: 0, not_quoted: 0, problems: [] }
  try {
    if (!usadropLoginSet()) { out.skipped = "No USAdrop login in Vercel yet (USADROP_EMAIL and USADROP_PASSWORD)"; return out }
    const sw = await loadUsadropSwitch()
    const first = Object.values(sw).map((s) => s.date).sort()[0]
    if (!first) { out.skipped = "No store uses USAdrop yet"; return out }
    const all = await fetchUsadropOrders(first)
    out.read = all.length
    const quoted = all.filter((o) => o.IsQuotedPrice && Number(o.QuotedPrice) > 0)
    out.not_quoted = all.length - quoted.length
    out.quoted = quoted.length
    const { orders, problems } = await ordersFromUsadrop(quoted.map(toApiOrder))
    // Orders from before a store moved to USAdrop are not USAdrop's to price: not a problem
    out.problems = problems.filter((p) => !/doesn't use USAdrop for this order number/.test(p.reason)).map((p) => `${p.order}: ${p.reason}`).slice(0, 30)
    // Only what is new or changed: a new order, another amount, other items, or paid now
    const have = await loadOrderQuotes()
    const changed = orders.filter((o) => {
      const prev = have.get(`${o.store}|${o.order_key}`)
      if (!prev) return true
      if (Math.abs(prev.amount_usd - o.amount_usd) > 0.005) return true
      const sig = (ls: { product_id: string | null; qty: number; unit_usd: number }[]) => ls.map((l) => `${l.product_id}:${l.qty}:${l.unit_usd}`).sort().join(",")
      if (sig(prev.lines) !== sig(o.lines)) return true
      return !!o.paid_in_usadrop && !prev.paid_at
    })
    if (changed.length) {
      const saved = await saveOrderQuotes(changed)
      out.saved = saved.orders; out.paid = saved.paid; out.prices = saved.prices
    }
    out.ok = true
  } catch (e) {
    out.error = e instanceof Error ? e.message : String(e)
  }
  await getServiceClient().from("sync_status").upsert({ key: KV, ran_at: out.ran_at, ok: out.ok, result: out }, { onConflict: "key" }).then(() => null, () => null)
  return out
}

export async function lastUsadropOrderSync(): Promise<UsadropOrderSync | null> {
  const { data } = await getServiceClient().from("sync_status").select("result").eq("key", KV).maybeSingle()
  return (data?.result as UsadropOrderSync | null) || null
}
