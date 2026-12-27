"use client"
// Clickable product name used everywhere a product is listed.
// Name → the product page in the store. Small ↗ → the product in Shopify admin.
// Clicks don't bubble, so rows that expand on click keep working.
// A product refunded too often gets a red "Risky" badge (refund rate rule, Risky Products).
// Any product with refunds gets a small "↩ n" link that opens its refunds on the Refunds page.
import { storeLabel } from "@/lib/constants"
import { RiskyBadge } from "@/components/RiskyBadge"
import { useRefundRisk } from "@/lib/use-refund-risk"

type Props = {
  store: string
  name: string
  productId?: string | number | null
  className?: string
  style?: React.CSSProperties
  maxWidth?: number
  noRiskBadge?: boolean
}

export function productHref(store: string, name: string, productId?: string | number | null, admin = false) {
  const q = new URLSearchParams({ store, title: name })
  if (productId) q.set("id", String(productId))
  if (admin) q.set("to", "admin")
  return `/api/product-link?${q.toString()}`
}

// The Refunds page filtered to one product (or one order: ?order=)
export function refundsHref(store: string, productId?: string | number | null, title?: string) {
  const q = new URLSearchParams({ store })
  if (productId) q.set("product", String(productId))
  else if (title) q.set("title", title)
  return `/refunds?${q.toString()}`
}

export function ProductLink({ store, name, productId, className, style, maxWidth = 260, noRiskBadge }: Props) {
  const { find, findAny } = useRefundRisk()
  const risk = noRiskBadge ? null : find(store, [productId], name)
  const refunds = findAny(store, [productId], name) // the refunds link shows also where the Risky badge is hidden
  const stop = (e: React.MouseEvent) => e.stopPropagation()
  return (
    <span className="inline-flex items-center gap-1 min-w-0" style={{ maxWidth }}>
      <a
        href={productHref(store, name, productId)}
        target="_blank"
        rel="noreferrer"
        onClick={stop}
        title={`Open "${name}" in the ${storeLabel(store)} store`}
        className={`truncate hover:underline ${className || "font-medium"}`}
        style={{ color: "var(--text)", ...style }}
      >
        {name}
      </a>
      <a
        href={productHref(store, name, productId, true)}
        target="_blank"
        rel="noreferrer"
        onClick={stop}
        title="Open in Shopify admin"
        aria-label={`Open ${name} in Shopify admin`}
        className="shrink-0 text-[10.5px] opacity-50 hover:opacity-100"
        style={{ color: "#7dd3fc" }}
      >
        ↗
      </a>
      <RiskyBadge risk={risk} />
      {refunds && (
        <a
          href={refundsHref(store, refunds.product_id || productId, name)}
          onClick={stop}
          title={`${refunds.refunded_all} refunded order${refunds.refunded_all !== 1 ? "s" : ""} of ${refunds.orders_all} · €${refunds.net_loss_eur.toFixed(0)} lost. Click to see the refunds.`}
          className="shrink-0 text-[10.5px] px-1 rounded whitespace-nowrap hover:underline"
          style={{ color: "var(--text-dim)", background: "rgba(118,118,128,0.18)" }}
        >
          ↩ {refunds.refunded_all}
        </a>
      )}
    </span>
  )
}
