"use client"
import { storeLabel } from "@/lib/constants"
import { useState, useEffect, useCallback } from "react"
import { PageShell } from "@/components/PageShell"
import { FoldPanel } from "@/components/Section"
import { FixBanner } from "@/components/FixBanner"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { ProductLink } from "@/components/ProductLink"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { useLiveReload } from "@/lib/live"
import { UsadropInvoiceUpload } from "@/components/product-actions/UsadropInvoiceUpload"
import { UsadropBilledInvoices } from "@/components/UsadropBilledInvoices"
import { CreditsBackcheck } from "@/components/CreditsBackcheck"
import { ShipgoodsCheck } from "@/components/ShipgoodsCheck"
import type { BilledOrder } from "@/lib/usadrop-invoice-prices"
import type { BilledSummary } from "@/lib/finance-guards"
import { tidyDay } from "@/lib/tidy-number"

interface LineItem {
  quoted_unit?: number | null
  title: string
  variant_title: string
  quantity: number
  unit_cost: number
  product_cost: number
  sold_price: number
}

interface Invoice {
  id: number
  date: string
  store: string
  order_number: string
  order_id_in_shop: string
  amount: number // below 0 = a credit: ShipGoods gave money back
  product_total: number
  discount: number
  items: LineItem[]
  has_price_discrepancy: boolean
  quoted_total?: number | null
  quoted_lines?: number
  charged_quoted_lines?: number
  quote_status?: "over" | "under" | "ok" | "partial" | "no_quote" | "no_sheet" | "credit"
}

// What each status means (shown as the badge and its tooltip).
const QUOTE_STATUS: Record<string, { label: string; tone: "red" | "green" | "amber" | "grey"; why: string }> = {
  over: { label: "Above quote", tone: "red", why: "ShipGoods charged more than our quote sheet (over $0.50 per unit). Ask the supplier why." },
  under: { label: "Below quote", tone: "amber", why: "Charged less than the quote. The quote should always be right. Tell the supplier: the quote or the bill is wrong. The P&L uses the quote." },
  ok: { label: "As quoted", tone: "green", why: "The charge is the same as the quote sheet." },
  partial: { label: "Partly quoted", tone: "amber", why: "Some items in this order have no quote (ShipGoods quotation sheet or launch sheet). We only compare the items that have a quote." },
  no_quote: { label: "No ShipGoods quote", tone: "grey", why: "An older ShipGoods order: this product had no price in the ShipGoods quotation sheet or launch sheet, so there is nothing to compare. The P&L uses what ShipGoods billed. New Google store orders are USAdrop and are checked against the USAdrop quote above." },
  credit: { label: "Credit", tone: "green", why: "Money ShipGoods gave back. It is taken off the total charged." },
  no_sheet: { label: "No quote sheet", tone: "grey", why: "This store has no launch sheet (for example LUMEGLASSES). So there is nothing to compare with." },
}

interface Summary {
  total_invoices_30d: number
  total_invoiced_30d: number
  total_invoiced_7d: number
  discrepancies: number
  balance: { amount: number; currency: string } | null
}

export default function CogsInvoicesPage() {
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [summary, setSummary] = useState<Summary | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState("")
  const [expanded, setExpanded] = useState<number | null>(null)
  const [filterStore, setFilterStore] = useState<FilterValue>(EMPTY_FILTER)
  const [showDiscrepancies, setShowDiscrepancies] = useState(false)
  // Show filter: only invoices charged above the quote (same rule as the tile count)
  const [onlyAbove, setOnlyAbove] = useState(false)
  // USAdrop invoice orders (Google stores), counted in the tiles next to ShipGoods
  const [udOrders, setUdOrders] = useState<BilledOrder[] | null>(null)
  const [udSum, setUdSum] = useState<BilledSummary | null>(null)
  const [sgOpen, setSgOpen] = useState(false)
  const [checkAgain, setCheckAgain] = useState(0) // the Refresh button also runs the ShipGoods check again

  // deep link: ?show=above (charged above quote) or ?show=mismatch (above or below quote)
  useEffect(() => {
    const show = new URLSearchParams(window.location.search).get("show")
    if (show === "above") { setOnlyAbove(true); setSgOpen(true) }
    if (show === "mismatch") { setShowDiscrepancies(true); setSgOpen(true) }
  }, [])

  // fresh = the Refresh button: reads ShipGoods now (20-30 s). Every other load takes the saved copy.
  const fetchData = useCallback(async (silent = false, fresh = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const res = await fetch(fresh ? "/api/supplier-data?fresh=1" : "/api/supplier-data")
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed")
      setInvoices(data.invoices || [])
      setSummary(data.summary || null)
      if (data.stale && !silent) setError(`ShipGoods didn't answer just now (${data.stale_error || "error"}), these are the last good numbers`)
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])
  useLiveReload(() => fetchData(true))

  useEffect(() => {
    fetchData()
  }, [fetchData])

  // The Store filter sits above both lists now, so it lists the USAdrop stores too
  const stores = Array.from(new Set([...invoices.map((inv) => inv.store), ...(udOrders || []).map((o) => o.store)]))
  const filtered = invoices.filter((inv) => {
    if (!passes(filterStore, inv.store)) return false
    if (showDiscrepancies && !inv.has_price_discrepancy && inv.quote_status !== "under") return false
    if (onlyAbove && !inv.has_price_discrepancy) return false
    return true
  })


  const usd = (n: number) => `${n < 0 ? "−" : ""}$${Math.abs(n).toFixed(2)}`
  const credits = filtered.filter((inv) => inv.amount < 0).length // shown in the list, not counted as invoices
  // Tiles: USAdrop + ShipGoods together (30 days by paid date for USAdrop). The USAdrop part is counted by the API over
  // every billed order of the last 30 days, also "above quote" (audit, 20 Dec 2026: counted from the 400-order list, and
  // above quote over every upload ever). No count from the API (read failed) = "—".
  const udReady = !!summary && !!udOrders && !!udSum
  const ud30 = udSum?.orders ?? 0
  const udCharged30 = udSum?.billed_usd ?? 0
  const udAbove = udSum?.above_quote ?? 0

  return (
    <PageShell
            title="COGS Invoices"
      breadcrumb="Finance → COGS Invoices"
      description="Supplier invoices: USAdrop (Google stores) and ShipGoods (Lumé and older orders). Upload the USAdrop invoice Excel every day: every line is read in, becomes that order's COGS and is checked against the USAdrop quote. A product's first billed price becomes its quote."
      stats={[
        {
          label: "Invoices (30 days)",
          value: udReady && summary ? String(summary.total_invoices_30d + ud30) : "—",
          sub: udReady && summary ? `USAdrop ${ud30} · ShipGoods ${summary.total_invoices_30d}` : undefined,
        },
        {
          label: "Total charged (30 days)",
          value: udReady && summary ? usd(summary.total_invoiced_30d + udCharged30) : "—",
          sub: udReady && summary ? `USAdrop ${usd(udCharged30)} · ShipGoods ${usd(summary.total_invoiced_30d)}` : undefined,
        },
        {
          label: "Charged above quote",
          value: udReady && summary ? String(summary.discrepancies + udAbove) : "—",
          sub: udReady && summary ? `USAdrop ${udAbove} · ShipGoods ${summary.discrepancies}` : undefined,
        },
        {
          label: "ShipGoods balance (USD)",
          value:
            summary?.balance
              ? `${summary.balance.currency === "USD" ? "$" : ""}${summary.balance.amount.toFixed(2)}`
              : "—",
        },
      ]}
      actions={
        <Button onClick={() => { fetchData(false, true); setCheckAgain((n) => n + 1) }} disabled={loading} title="Reads ShipGoods now, about 30 seconds">
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <FixBanner />

      {/* One filter row for the whole page (owner, 17 Dec 2026): Store and Show filter the USAdrop and the ShipGoods
          invoices. Show replaces the "Charged above quote" tile click, the ShipGoods "Only show not as quoted" tick and
          the USAdrop "Only not as quoted" tick (same states as before). */}
      <FilterBar>
        <FilterSelect label="Store" options={stores} value={filterStore} onChange={setFilterStore} />
        <PillSelect
          label="Show"
          value={onlyAbove ? "above" : showDiscrepancies ? "mismatch" : "all"}
          onChange={(v) => { setOnlyAbove(v === "above"); setShowDiscrepancies(v === "mismatch"); if (v !== "all") setSgOpen(true) }}
          options={[
            { value: "all", label: "All invoices" },
            { value: "above", label: "Charged above quote" },
            { value: "mismatch", label: "Not as quoted (above or below)" },
          ]}
        />
      </FilterBar>

      <div className="space-y-4 mb-6">
        <ShipgoodsCheck fresh={checkAgain} />
        <UsadropInvoiceUpload />
        <UsadropBilledInvoices storeFilter={(st) => passes(filterStore, st)} onLoaded={(o, s) => { setUdOrders(o); setUdSum(s ?? null) }} onlyOffOutside={onlyAbove || showDiscrepancies} />
        <CreditsBackcheck />
      </div>

      {/* ShipGoods: Lumé, and Google store orders from before the USAdrop switch. Folded away: USAdrop is the supplier now. */}
      <FoldPanel id="shipgoods-invoices" open={sgOpen} onToggle={setSgOpen} title="ShipGoods invoices"
        sub={`Lumé, and Google store orders from before USAdrop · ${loading ? "…" : `${filtered.length - credits} invoices${credits ? `, ${credits} credit${credits > 1 ? "s" : ""}` : ""}`} · ${summary ? `${summary.discrepancies} above quote` : "…"}`}>
        <div>

      <div id="invoice-table" />

      {error && <Notice tone="error">Couldn&apos;t load ShipGoods invoices: {error}.</Notice>}

      {loading && invoices.length === 0 && <Loading>Loading ShipGoods invoices…</Loading>}

      {/* Invoice table (stays on screen while Refresh reads, about 30 s) */}
      {filtered.length > 0 && (
        <Panel pad={false}>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr
                style={{
                  borderBottom: "1px solid rgba(255,255,255,0.06)",
                }}
              >
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}
                >
                  Date
                </th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}
                >
                  Store
                </th>
                <th className={`${TH} text-left`} style={{ color: "var(--text-dim)" }}
                >
                  Order
                </th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}
                >
                  Product total
                </th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}
                >
                  Discount
                </th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}
                  title="What ShipGoods charged for the items that have a quote. If the full invoice is different, it is shown below."
                >
                  Charged
                </th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}
                  title="Our quote (launch sheet COG $ × quantity), for the items that have a quote"
                >
                  Quoted
                </th>
                <th className={`${TH} text-right`} style={{ color: "var(--text-dim)" }}
                  title="Charged minus quoted, for the items with a quote. Plus (+) = we paid more than the quote."
                >
                  Difference
                </th>
                <th className={`${TH} text-center`} style={{ color: "var(--text-dim)" }}
                >
                  Status
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, 100).map((inv) => {
                const isExpanded = expanded === inv.id
                return (
                  <tr
                    key={inv.id}
                    className="row-hover cursor-pointer"
                    style={ROW_BORDER}
                    onClick={() =>
                      setExpanded(isExpanded ? null : inv.id)
                    }
                  >
                    <td className={TD}>
                      <div
                        className="tabular-nums"
                        style={{ color: "var(--text)" }}
                      >
                        {tidyDay(inv.date)}
                      </div>
                      {isExpanded && inv.items.length > 0 && (
                        <div
                          className="mt-2 p-2 rounded-lg text-[11.5px]"
                          style={{
                            background: "rgba(255,255,255,0.02)",
                          }}
                        >
                          <div
                            className="font-semibold mb-1"
                            style={{ color: "var(--text-muted)" }}
                          >
                            Products in this order
                          </div>
                          {inv.items.map((li, i) => (
                            <div
                              key={i}
                              className="flex items-center gap-3 py-1"
                              style={{
                                borderBottom:
                                  i < inv.items.length - 1
                                    ? "1px solid rgba(255,255,255,0.04)"
                                    : "none",
                              }}
                            >
                              <span
                                className="flex-1 truncate"
                                style={{ color: "var(--text)" }}
                              >
                                <ProductLink store={inv.store} name={li.title} maxWidth={260} />
                                {li.variant_title
                                  ? ` — ${li.variant_title}`
                                  : ""}
                              </span>
                              <span
                                style={{
                                  color: "var(--text-dim)",
                                }}
                              >
                                x{li.quantity}
                              </span>
                              <span
                                className="tabular-nums"
                                style={{ color: "var(--text)" }}
                              >
                                {usd(li.unit_cost)}
                              </span>
                              <span
                                className="tabular-nums"
                                style={{
                                  color:
                                    li.quoted_unit == null
                                      ? "var(--text-dim)"
                                      : li.unit_cost - li.quoted_unit > 0.5
                                        ? "var(--red)"
                                        : "var(--green)",
                                }}
                              >
                                {li.quoted_unit == null ? "no quote" : `quoted ${usd(li.quoted_unit)}`}
                              </span>
                              <span
                                className="tabular-nums"
                                style={{
                                  color: "var(--text-dim)",
                                }}
                              >
                                sold {usd(li.sold_price)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td
                      className={`${TD} text-[11.5px]`}
                      style={{ color: "var(--text-muted)" }}
                    >
                      {storeLabel(inv.store)}
                    </td>
                    <td
                      className={`${TD} tabular-nums text-[11.5px]`}
                      style={{ color: "var(--text-muted)" }}
                    >
                      {inv.order_id_in_shop ? `#${inv.order_id_in_shop}` : "—"}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums`}
                      style={{ color: "var(--text)" }}
                    >
                      {inv.amount < 0 && !inv.product_total ? "—" : usd(inv.product_total || 0)}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums`}
                      style={{
                        color: inv.discount > 0 ? "var(--green)" : "var(--text-dim)",
                      }}
                    >
                      {inv.discount > 0 ? `-${usd(inv.discount)}` : "—"}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums font-medium`}
                      style={{ color: inv.amount < 0 ? "var(--green)" : "var(--text)" }}
                    >
                      {inv.charged_quoted_lines != null && inv.quoted_total != null ? (
                        <>
                          {usd(inv.charged_quoted_lines)}
                          {Math.abs(inv.charged_quoted_lines - inv.amount) > 0.01 && (
                            <div className="text-[10.5px] font-normal" style={{ color: "var(--text-dim)" }}>
                              of {usd(inv.amount)} invoice
                            </div>
                          )}
                        </>
                      ) : (
                        usd(inv.amount)
                      )}
                    </td>
                    <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                      {inv.quoted_total != null ? usd(inv.quoted_total) : "—"}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums font-medium`}
                      style={{
                        color:
                          inv.quoted_total == null
                            ? "var(--text-dim)"
                            : (inv.charged_quoted_lines ?? 0) - inv.quoted_total > 0.5
                              ? "var(--red)"
                              : "var(--green)",
                      }}
                    >
                      {inv.quoted_total == null
                        ? "—"
                        : `${(inv.charged_quoted_lines ?? 0) - inv.quoted_total >= 0 ? "+" : "−"}${usd(Math.abs((inv.charged_quoted_lines ?? 0) - inv.quoted_total))}`}
                    </td>
                    <td className={`${TD} text-center`}>
                      {(() => {
                        const st = QUOTE_STATUS[inv.quote_status || (inv.has_price_discrepancy ? "over" : "ok")]
                        return (
                          <Badge tone={st.tone} title={st.why}>
                            {st.label}
                          </Badge>
                        )
                      })()}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {filtered.length > 100 && (
            <div
              className="text-center py-2 text-[11.5px]"
              style={{ color: "var(--text-dim)" }}
            >
              Showing 100 of {filtered.length} invoices
            </div>
          )}
        </Panel>
      )}

      {!loading && invoices.length > 0 && filtered.length === 0 && (
        <EmptyState title="No invoices match these filters">Clear the Store filter or set Show to All invoices.</EmptyState>
      )}

      {!loading && invoices.length === 0 && !error && (
        <EmptyState title="No invoices from ShipGoods">
          Check that SHIPGOODS_TOKEN is set in the Vercel environment variables.
        </EmptyState>
      )}
        </div>
      </FoldPanel>
    </PageShell>
  )
}
