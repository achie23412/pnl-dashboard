// Which product a quote is for: the store and the competitor's product link, without what comes after it. On its own (no
// imports), so lib/drafted-quotes.ts can use it too. Everything else takes it from lib/product-quotes.ts as before.
export function quoteKey(store: string, url: string): string {
  try {
    const u = new URL(url.trim())
    const parts = u.pathname.split("/")
    const i = parts.indexOf("products")
    const handle = i >= 0 ? (parts[i + 1] || "").replace(/\.(json|js)$/, "") : ""
    return `${store}|${u.origin.toLowerCase()}/products/${handle.toLowerCase()}`
  } catch {
    return `${store}|${url.trim().toLowerCase()}`
  }
}
