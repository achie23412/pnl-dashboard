import { redirect } from "next/navigation"

// Products were merged into Product Actions (Numbers tab).
export default function ProductsPage() {
  redirect("/product-actions?tab=numbers")
}
