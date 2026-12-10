"use client"
// The product research chain, shown on its 4 pages so each page says where it sits:
// Competitors (who we watch) → Find Competitors (find more) → Seasons (when) → Product Ideas (exactly what to list)
// → Product Importer (write the listing, GMC check, Shopify draft, publish).
import Link from "next/link"
import { usePathname } from "next/navigation"

const STEPS = [
  { href: "/competitors", label: "Competitors", job: "who we watch" },
  { href: "/keyword-maker", label: "Find Competitors", job: "find more stores" },
  { href: "/season-board", label: "Seasons", job: "when to list" },
  { href: "/opportunities", label: "Product Ideas", job: "exactly what to list" },
  { href: "/product-importer", label: "Product Importer", job: "write, check and publish" },
]

export function ResearchFlow() {
  const path = usePathname() || ""
  return (
    <nav aria-label="Product steps" className="flex flex-wrap items-center gap-1.5 mb-4 text-[12px]">
      {STEPS.map((s, i) => {
        const here = path === s.href
        return (
          <span key={s.href} className="inline-flex items-center gap-1.5">
            {i > 0 && <span aria-hidden style={{ color: "var(--text-dim)" }}>→</span>}
            <Link href={s.href} aria-current={here ? "page" : undefined}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full hover:opacity-90"
              style={here ? { background: "rgba(10,132,255,0.2)", color: "#fff", border: "1px solid rgba(10,132,255,0.5)" } : { background: "rgba(255,255,255,0.04)", color: "var(--text-muted)", border: "1px solid rgba(255,255,255,0.08)" }}>
              <span className="w-4 h-4 rounded-full grid place-items-center text-[10px] font-bold" style={{ background: here ? "#0a84ff" : "rgba(255,255,255,0.1)", color: "#fff" }}>{i + 1}</span>
              <span className="font-semibold">{s.label}</span>
              <span style={{ color: here ? "rgba(255,255,255,0.75)" : "var(--text-dim)" }}>{s.job}</span>
            </Link>
          </span>
        )
      })}
    </nav>
  )
}
