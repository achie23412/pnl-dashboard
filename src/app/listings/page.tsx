import { redirect } from "next/navigation"

// Listings was removed (2026-12-10): new imports are checked twice before they reach Shopify, and live
// products with a must-fix listing problem now show as "Fix listing" in Product Actions → To do.
export default function ListingsRedirect() {
  redirect("/product-actions?tab=todo")
}
