"use client"
// The product chain, shown on its pages so each page says where it sits and links to the others:
// Competitors (who we watch) → Find Competitors (find more) → Seasons (when) → Product Ideas (exactly what to list)
// → Product Importer (write, check, Shopify draft) → Ready for Quotation (USAdrop's price) → Product Launch (go live).
// Owner, 17 Dec 2026: "make that linked … via there i go back a step to other pages to fix it".
import Link from "next/link"
import { usePathname } from "next/navigation"

const STEPS = [
  { href: "/competitors", label: "Competitors", job: "who we watch" },
  { href: "/keyword-maker", label: "Find Competitors", job: "find more stores" },
  { href: "/season-board", label: "Seasons", job: "when to list" },
  { href: "/opportunities", label: "Product Ideas", job: "exactly what to list" },
  { href: "/product-importer", label: "Product Importer", job: "write, check, draft" },
  { href: "/quotations", label: "Ready for Quotation", job: "USAdrop's price" },
  { href: "/product-launch", label: "Product Launch", job: "what each store needs, go live" },
]

export function ResearchFlow() {
  const path = usePathname() || ""
  return (
    <nav aria-label="Product steps" className="steps">
      {STEPS.map((s, i) => {
        const here = path === s.href
        return (
          <span key={s.href} className="inline-flex items-center gap-0.5">
            {i > 0 && <i aria-hidden>›</i>}
            <Link href={s.href} aria-current={here ? "page" : undefined} title={`${s.label}: ${s.job}`}>
              <span>{i + 1}</span>
              <span>{s.label}</span>
            </Link>
          </span>
        )
      })}
    </nav>
  )
}
