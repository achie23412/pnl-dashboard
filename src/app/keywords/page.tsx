import { redirect } from "next/navigation"

// Keyword Research is now the "All keywords" tab of Find Competitors (merged 10 Dec 2026)
export default function KeywordsPage() {
  redirect("/keyword-maker?tab=keywords")
}
