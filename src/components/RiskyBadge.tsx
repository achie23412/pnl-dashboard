"use client"
// Red "Risky" badge for a product with too many refunds; links to Risky Products.
import type { ProductRisk } from "@/lib/refund-loss"

export function RiskyBadge({ risk }: { risk: ProductRisk | null }) {
  if (!risk) return null
  const rate = risk.risky_window === "30d" ? risk.rate_30 : risk.rate_all
  const orders = risk.risky_window === "30d" ? `${risk.refunded_30}/${risk.orders_30} orders, 30 days` : `${risk.refunded_all}/${risk.orders_all} orders, all-time`
  return (
    <a
      href="/risky-products"
      onClick={(e) => e.stopPropagation()}
      title={`${rate}% refunded (${orders}) · €${risk.net_loss_eur.toFixed(0)} lost on refunds. Click to open Risky Products.`}
      className="shrink-0 inline-flex items-center rounded-full px-2 py-[2px] ml-1 align-middle text-[10.5px] font-medium whitespace-nowrap"
      style={{ background: "rgba(255,69,58,0.14)", color: "var(--red)" }}
    >
      Risky {rate}%
    </a>
  )
}
