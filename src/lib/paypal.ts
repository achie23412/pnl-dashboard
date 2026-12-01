// PayPal balance straight from PayPal (read-only), for the Cashflow page. Server only.
// Set in Vercel: PAYPAL_CLIENT_ID + PAYPAL_CLIENT_SECRET from a LIVE REST app
// (developer.paypal.com → Apps & Credentials → Live → your app). The app needs the
// "Transaction search" feature ticked; the balances report comes with it.
const BASE = "https://api-m.paypal.com"

export interface PaypalBalance {
  currency: string
  total: number // everything in the account
  available: number // withdrawable now
  withheld: number // held by PayPal (holds, disputes)
}

export function paypalConfigured(): boolean {
  return !!process.env.PAYPAL_CLIENT_ID && !!process.env.PAYPAL_CLIENT_SECRET
}

export async function fetchPaypalBalances(): Promise<{ balances: PaypalBalance[]; as_of: string | null }> {
  const id = process.env.PAYPAL_CLIENT_ID
  const secret = process.env.PAYPAL_CLIENT_SECRET
  if (!id || !secret) throw new Error("PAYPAL_CLIENT_ID / PAYPAL_CLIENT_SECRET not set")

  const tok = await fetch(`${BASE}/v1/oauth2/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  })
  if (!tok.ok) throw new Error(`PayPal login ${tok.status}: ${(await tok.text()).slice(0, 160)}`)
  const accessToken = ((await tok.json()) as { access_token?: string }).access_token
  if (!accessToken) throw new Error("PayPal login: no access token")

  const res = await fetch(`${BASE}/v1/reporting/balances?currency_code=ALL`, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) {
    const body = (await res.text()).slice(0, 200)
    if (res.status === 403) throw new Error(`PayPal refused the balance report (403): tick "Transaction search" on the PayPal app. ${body}`)
    throw new Error(`PayPal balances ${res.status}: ${body}`)
  }
  type Money = { currency_code?: string; value?: string } | undefined
  const j = (await res.json()) as { as_of_time?: string; balances?: { currency?: string; total_balance?: Money; available_balance?: Money; withheld_balance?: Money }[] }
  const v = (m: Money) => Number(m?.value) || 0
  return {
    as_of: j.as_of_time || null,
    balances: (j.balances || []).map((b) => ({
      currency: String(b.currency || b.total_balance?.currency_code || "EUR").toUpperCase(),
      total: v(b.total_balance),
      available: v(b.available_balance),
      withheld: v(b.withheld_balance),
    })),
  }
}
