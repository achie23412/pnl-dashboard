import { redirect } from "next/navigation"

// Merged into Product Actions (2026-12-10). Keeps the old link's filters (?store=, ?status=, ?show=…).
export default function Page({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const q = new URLSearchParams({ tab: "products" })
  for (const [k, v] of Object.entries(searchParams)) if (k !== "tab" && typeof v === "string") q.set(k, v)
  redirect(`/product-actions?${q.toString()}`)
}
