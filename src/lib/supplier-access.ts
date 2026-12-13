// What the supplier login (role "supplier", USAdrop: SUPPLIER_USER / SUPPLIER_PASS in Vercel) may open: only
// the USAdrop Issues page and its API. Everything else is blocked in middleware. Runs in middleware (Edge).
export const SUPPLIER_HOME = "/supplier-issues"
export const SUPPLIER_PAGES = ["/supplier-issues", "/quotations"] as const
const SUPPLIER_API = ["/api/auth", "/api/supplier-issues", "/api/quotations", "/api/slack/threads"]
const under = (path: string, base: string) => path === base || path.startsWith(base + "/")
export function supplierCanOpen(pathname: string): boolean {
  if (pathname.startsWith("/api/")) return SUPPLIER_API.some((b) => under(pathname, b))
  // The guide pictures of their own page (public/guides/supplier-issues-1.jpg …), nothing else from /guides
  if (/^\/guides\/supplier-issues-\d+\.jpg$/.test(pathname)) return true
  return SUPPLIER_PAGES.some((b) => under(pathname, b))
}
