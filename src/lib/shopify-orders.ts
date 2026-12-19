// One page of Shopify orders, with patience: "too many requests" (429), a Shopify error (5xx) or a timeout waits and tries
// again. Owner, 19 Dec 2026: seven sales windows read the same orders at once, Shopify answered 429, and the dashboard
// quietly used older ShipGoods sales: 16 clogs sold showed as 2, and Product Actions wanted to draft a good seller.
type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export async function shopifyOrdersPage(
  url: string, token: string, deadline: number,
  opt: { fetcher?: FetchLike; sleep?: (ms: number) => Promise<void>; now?: () => number; tries?: number } = {},
): Promise<Response> {
  const get = opt.fetcher || (fetch as FetchLike)
  const sleep = opt.sleep || ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const now = opt.now || Date.now
  for (let attempt = 1; ; attempt++) {
    let res: Response | null = null
    let why = ""
    try {
      res = await get(url, { headers: { "X-Shopify-Access-Token": token }, cache: "no-store", signal: AbortSignal.timeout(Math.min(15000, Math.max(4000, deadline - now() + 4000))) })
      if (res.ok) return res
      why = `HTTP ${res.status}`
    } catch (e) {
      why = e instanceof Error ? e.message : String(e)
    }
    const again = !res || res.status === 429 || res.status >= 500
    const wait = Math.min(Number(res?.headers.get("retry-after")) || attempt * 1.5, 8) * 1000 + Math.round(Math.random() * 400)
    if (!again || attempt >= (opt.tries || 7) || now() + wait > deadline) throw new Error(`Shopify orders ${why}`)
    await sleep(wait)
  }
}
