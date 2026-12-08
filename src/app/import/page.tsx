import { redirect } from "next/navigation"

// "Copy a Product" was removed (8 Dec 2026). Use the Product Importer instead.
export default function ImportPage() {
  redirect("/product-importer")
}
