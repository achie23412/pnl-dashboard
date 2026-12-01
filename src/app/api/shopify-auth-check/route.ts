// Temporary diagnostic: per store, which Dev Dashboard app the credentials belong to (client ID,
// not secret), the scopes the token actually has, and how Shopify answers the payments endpoints.
// Never returns the secret or the token.
import { NextResponse } from "next/server"
import { SHOPIFY_STORES } from "@/lib/constants"
import { getShopifyToken } from "@/lib/shopify-sessions"
import { shopifyPaymentsNow } from "@/lib/shopify-cashflow"
import { whopRawDebug } from "@/lib/whop"

export const dynamic = "force-dynamic"
export const maxDuration = 30

async function probe(domain: string, token: string, path: string) {
  const r = await fetch(`https://${domain}/admin/api/2025-07/${path}`, { headers: { "X-Shopify-Access-Token": token }, cache: "no-store" })
  const body = await r.text()
  return { status: r.status, body: r.ok ? undefined : body.slice(0, 200) }
}

export async function GET(req: Request) {
  const out = await Promise.all(
    Object.entries(SHOPIFY_STORES).map(async ([store, { domain, envKey }]) => {
      const suffix = envKey.replace("SHOPIFY_TOKEN_", "")
      const cid = process.env[`SHOPIFY_CLIENT_ID_${suffix}`] || ""
      const row: Record<string, unknown> = {
        store,
        auth: process.env[envKey] ? "static token" : cid ? "client credentials" : "none",
        client_id: cid ? `${cid.slice(0, 8)}…${cid.slice(-4)}` : null,
      }
      try {
        const token = await getShopifyToken(domain, envKey)
        if (!token) return { ...row, error: "no token" }
        const sc = await fetch(`https://${domain}/admin/oauth/access_scopes.json`, { headers: { "X-Shopify-Access-Token": token }, cache: "no-store" })
        row.scopes = sc.ok ? ((await sc.json()).access_scopes || []).map((s: { handle: string }) => s.handle) : `HTTP ${sc.status}`
        row.shop = await probe(domain, token, "shop.json?fields=id")
        row.balance = await probe(domain, token, "shopify_payments/balance.json")
        row.payouts = await probe(domain, token, "shopify_payments/payouts.json?limit=1")
      } catch (e) {
        row.error = e instanceof Error ? e.message.slice(0, 200) : String(e)
      }
      return row
    }),
  )
  if (new URL(req.url).searchParams.get("whop") === "1") return NextResponse.json({ whop: await whopRawDebug() })
  return NextResponse.json({ stores: out, payments_now: await shopifyPaymentsNow() })
}
