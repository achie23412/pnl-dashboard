"use client"
import { useState, useEffect, useCallback, useMemo } from "react"
import { PageShell } from "@/components/PageShell"
import { FixBanner } from "@/components/FixBanner"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { ProductLink } from "@/components/ProductLink"
import { FilterBar } from "@/components/PillSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { useLiveReload } from "@/lib/live"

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
  amount: number
  product_total: number
  discount: number
  items: LineItem[]
  has_price_discrepancy: boolean
  quoted_total?: number | null
  quoted_lines?: number
  charged_quoted_lines?: number
  quote_status?: "over" | "under" | "ok" | "partial" | "no_quote" | "no_sheet"
}

// What each status means (shown as the badge and its tooltip).
const QUOTE_STATUS: Record<string, { label: string; tone: "red" | "green" | "amber" | "grey"; why: string }> = {
  over: { label: "Above quote", tone: "red", why: "ShipGoods charged more than our quote sheet (over $0.50 and 3% per unit). Ask the supplier why." },
  under: { label: "Below quote", tone: "amber", why: "Charged less than the quote. The quote should always be right. Tell the supplier: the quote or the bill is wrong. The P&L uses the quote." },
  ok: { label: "As quoted", tone: "green", why: "The charge is the same as the quote sheet." },
  partial: { label: "Partly quoted", tone: "amber", why: "Some items in this order have no quote (ShipGoods quotation sheet or launch sheet). We only compare the items that have a quote." },
  no_quote: { label: "No quote in sheet", tone: "grey", why: "This product has no price in the ShipGoods quotation sheet or the launch sheet. Add it there to compare. Until then, the P&L uses what ShipGoods billed." },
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
  // tile filter: only invoices charged above the quote (same rule as the tile count)
  const [onlyAbove, setOnlyAbove] = useState(false)

  // deep link: ?show=above (charged above quote) or ?show=mismatch (above or below quote)
  useEffect(() => {
    const show = new URLSearchParams(window.location.search).get("show")
    if (show === "above") setOnlyAbove(true)
    if (show === "mismatch") setShowDiscrepancies(true)
  }, [])
  const [sentKeys, setSentKeys] = useState<Set<string>>(new Set())
  const [showMsg, setShowMsg] = useState<string | null>(null)
  const [copied, setCopied] = useState<string | null>(null)

  const fetchData = useCallback(async (silent = false) => {
    if (!silent) {
      setLoading(true)
      setError("")
    }
    try {
      const res = await fetch("/api/supplier-data")
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || "Failed")
      setInvoices(data.invoices || [])
      setSummary(data.summary || null)
    } catch (e) {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    } finally {
      if (!silent) setLoading(false)
    }
  }, [])
  const loadSent = useCallback(
    () =>
      fetch("/api/todos", { cache: "no-store" })
        .then((r) => r.json())
        .then((j) => {
          if (Array.isArray(j.doneKeys)) setSentKeys(new Set((j.doneKeys as string[]).filter((k) => k.startsWith("sent:overcharge:"))))
        })
        .catch(() => {}),
    [],
  )
  useLiveReload(() => Promise.all([fetchData(true), loadSent()]))

  useEffect(() => {
    fetchData()
    loadSent()
  }, [fetchData, loadSent])

  // Not billed as quoted: above quote (ask for a credit) or below quote (quote or bill is wrong)
  const isUnder = (inv: Invoice) => !inv.has_price_discrepancy && inv.quote_status === "under"
  const overcharged = useMemo(() => invoices.filter((inv) => inv.has_price_discrepancy || inv.quote_status === "under"), [invoices])
  const overchargedByStore = useMemo(() => {
    const map = new Map<string, Invoice[]>()
    for (const inv of overcharged) {
      const list = map.get(inv.store) || []
      list.push(inv)
      map.set(inv.store, list)
    }
    return map
  }, [overcharged])

  function overchargeMessage(store: string, storeInvoices: Invoice[]): string {
    const block = (list: Invoice[], above: boolean) =>
      list.map((inv, i) => {
        const charged = inv.charged_quoted_lines ?? inv.amount
        const quoted = inv.quoted_total ?? 0
        const diff = charged - quoted
        const itemNames = inv.items
          .filter((li) => li.quoted_unit != null && (above ? li.unit_cost - li.quoted_unit > 0.5 : li.quoted_unit - li.unit_cost > 0.5))
          .map((li) => `${li.title}${li.variant_title ? ` (${li.variant_title})` : ""}: charged $${li.unit_cost.toFixed(2)} vs quoted $${(li.quoted_unit ?? 0).toFixed(2)}`)
        return `${i + 1}. Order #${inv.order_id_in_shop} (${inv.date})\n   Charged: $${charged.toFixed(2)} | Quoted: $${quoted.toFixed(2)} | Difference: ${diff >= 0 ? "+" : "-"}$${Math.abs(diff).toFixed(2)}${itemNames.length ? `\n   ${itemNames.join("\n   ")}` : ""}`
      })
    const over = storeInvoices.filter((inv) => !isUnder(inv))
    const under = storeInvoices.filter(isUnder)
    const overDiff = over.reduce((s, inv) => s + (inv.charged_quoted_lines ?? inv.amount) - (inv.quoted_total ?? 0), 0)
    const out = ["Hi,", ""]
    if (over.length) {
      out.push(
        `We were charged more than the quoted price on ${over.length === 1 ? "1 order" : `${over.length} orders`} for our store ${store}:`,
        "",
        ...block(over, true),
        "",
        `Total charged too much: +$${overDiff.toFixed(2)}`,
        "",
        "Please check these charges and give us the difference back as a credit.",
        "",
      )
    }
    if (under.length) {
      out.push(
        `${over.length ? "Also, " : ""}${under.length === 1 ? "1 order" : `${under.length} orders`} for ${store} ${under.length === 1 ? "was" : "were"} charged less than the quoted price:`,
        "",
        ...block(under, false),
        "",
        "Please tell us which one is right: the quote or the charge. We use the quotation sheet, so please update it if the price changed.",
        "",
      )
    }
    out.push("Thank you.")
    return out.join("\n")
  }

  const sentKey = (store: string) => `sent:overcharge:${store}:${overchargedByStore.get(store)?.map((i) => i.id).sort().join(",")}`
  const markSent = async (store: string, done: boolean) => {
    const key = sentKey(store)
    const label = `Sent overcharge message to supplier for ${store}`
    setSentKeys((s) => { const n = new Set(s); if (done) n.add(key); else n.delete(key); return n })
    const res = await fetch("/api/todos", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ auto_key: key, label, done }),
    }).catch(() => null)
    if (!res || !res.ok) setSentKeys((s) => { const n = new Set(s); if (!done) n.add(key); else n.delete(key); return n })
  }
  const copyMsg = async (store: string) => {
    const msg = overchargeMessage(store, overchargedByStore.get(store) || [])
    try {
      await navigator.clipboard.writeText(msg)
      setCopied(store)
      setTimeout(() => setCopied(null), 2000)
    } catch {
      setShowMsg(store)
    }
  }

  const stores = Array.from(new Set(invoices.map((inv) => inv.store)))
  const filtered = invoices.filter((inv) => {
    if (!passes(filterStore, inv.store)) return false
    if (showDiscrepancies && !inv.has_price_discrepancy && inv.quote_status !== "under") return false
    if (onlyAbove && !inv.has_price_discrepancy) return false
    return true
  })

  const jump = () => setTimeout(() => document.getElementById("invoice-table")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)

  const usd = (n: number) => `$${n.toFixed(2)}`

  return (
    <PageShell
      supplierNote="shipgoods-only"
      title="COGS Invoices"
      breadcrumb="Finance → COGS Invoices"
      description="Supplier invoices from ShipGoods. We compare what ShipGoods charged with our quote. Quote = the ShipGoods quotation sheet, or else the launch sheet COG $. The quote should always be right. So every charge above or below the quote is marked for the supplier. The P&L uses the quote."
      stats={[
        {
          label: "Invoices (30 days)",
          value: summary ? String(summary.total_invoices_30d) : "—",
          sub: "Click to see all",
          onClick: () => { setOnlyAbove(false); setShowDiscrepancies(false); jump() },
        },
        {
          label: "Total charged (30 days)",
          value: summary ? usd(summary.total_invoiced_30d) : "—",
        },
        {
          label: "Charged above quote",
          value: summary ? String(summary.discrepancies) : "—",
          sub: onlyAbove ? "Showing only these · click again for all" : "Click to see only these",
          active: onlyAbove,
          onClick: () => { if (onlyAbove) setOnlyAbove(false); else { setShowDiscrepancies(false); setOnlyAbove(true); jump() } },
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
        <Button onClick={() => fetchData()} disabled={loading}>
          {loading ? "Loading…" : "Refresh"}
        </Button>
      }
    >
      <FixBanner />

      {/* WhatsApp supplier messages for overcharged invoices */}
      {!loading && overcharged.length > 0 && (
        <Panel
          title={`Message the supplier: ${overcharged.length} ${overcharged.length === 1 ? "invoice" : "invoices"} not charged as quoted`}
          sub="One message per store. 1. Click Copy message. 2. Send it on WhatsApp. 3. Tick the box."
          className="mb-4"
        >
          <div className="space-y-2">
            {Array.from(overchargedByStore.entries()).map(([store, storeInvs]) => {
              const key = sentKey(store)
              const isSent = sentKeys.has(key)
              return (
                <div
                  key={store}
                  className="rounded-lg px-3 py-2"
                  style={{
                    background: isSent ? "rgba(48,209,88,0.06)" : "rgba(255,69,58,0.06)",
                    borderLeft: `2px solid ${isSent ? "var(--green)" : "#ff453a"}`,
                  }}
                >
                  <div className="flex items-center gap-2 flex-wrap">
                    <button
                      onClick={() => markSent(store, !isSent)}
                      className="shrink-0 w-4 h-4 rounded flex items-center justify-center"
                      style={{ border: `1.5px solid ${isSent ? "var(--green)" : "rgba(255,255,255,0.25)"}`, background: isSent ? "rgba(48,209,88,0.2)" : "transparent" }}
                      title={isSent ? "Mark as not sent" : "Mark as sent"}
                    >
                      {isSent && (
                        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--green)" strokeWidth="3.5" strokeLinecap="round" strokeLinejoin="round">
                          <polyline points="20 6 9 17 4 12" />
                        </svg>
                      )}
                    </button>
                    <span className="text-[12.5px] font-semibold flex-1" style={{ color: "var(--text)", textDecoration: isSent ? "line-through" : undefined }}>
                      {store}: {[
                        storeInvs.some((i) => !isUnder(i)) && `${storeInvs.filter((i) => !isUnder(i)).length} above quote (+${usd(storeInvs.filter((i) => !isUnder(i)).reduce((s, inv) => s + (inv.charged_quoted_lines ?? inv.amount) - (inv.quoted_total ?? 0), 0))})`,
                        storeInvs.some(isUnder) && `${storeInvs.filter(isUnder).length} below quote (−${usd(storeInvs.filter(isUnder).reduce((s, inv) => s + (inv.quoted_total ?? 0) - (inv.charged_quoted_lines ?? inv.amount), 0))})`,
                      ].filter(Boolean).join(", ")}
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowMsg(showMsg === store ? null : store)}
                      className="text-[11.5px] font-semibold"
                      style={{ color: "#64b5ff" }}
                    >
                      {showMsg === store ? "Hide" : "Show"}
                    </button>
                    <button
                      type="button"
                      onClick={() => copyMsg(store)}
                      className="text-[11.5px] font-semibold px-2 py-0.5 rounded-md"
                      style={{ background: "rgba(10,132,255,0.2)", color: "#cfe6ff" }}
                    >
                      {copied === store ? "Copied" : "Copy message"}
                    </button>
                  </div>
                  {isSent && (
                    <div className="text-[11.5px] mt-0.5" style={{ color: "var(--green)" }}>
                      Sent to supplier
                    </div>
                  )}
                  {showMsg === store && (
                    <textarea
                      readOnly
                      value={overchargeMessage(store, storeInvs)}
                      rows={Math.min(18, overchargeMessage(store, storeInvs).split("\n").length + 1)}
                      className="w-full mt-2 rounded-md p-2 text-[12.5px] font-mono"
                      style={{ background: "rgba(0,0,0,0.2)", color: "var(--text)", border: "1px solid rgba(255,255,255,0.08)" }}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                  )}
                </div>
              )
            })}
          </div>
        </Panel>
      )}

      {/* Filters */}
      <div id="invoice-table" />
      <FilterBar
        right={
          <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
            {filtered.length} invoices{onlyAbove ? " · only charged above quote" : ""}
          </span>
        }
      >
        <FilterSelect label="Store" options={stores} value={filterStore} onChange={setFilterStore} />
        <label className="flex items-center gap-1.5 text-[12.5px] cursor-pointer" style={{ color: "var(--text-muted)" }}>
          <input
            type="checkbox"
            checked={showDiscrepancies}
            onChange={(e) => setShowDiscrepancies(e.target.checked)}
            className="rounded"
          />
          Only show &quot;not as quoted&quot;
        </label>
      </FilterBar>

      {error && <Notice tone="error">Couldn&apos;t load ShipGoods invoices: {error}.</Notice>}

      {loading && invoices.length === 0 && <Loading>Loading ShipGoods invoices…</Loading>}

      {/* Invoice table */}
      {!loading && filtered.length > 0 && (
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
                        {inv.date}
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
                      {inv.store}
                    </td>
                    <td
                      className={`${TD} tabular-nums text-[11.5px]`}
                      style={{ color: "var(--text-muted)" }}
                    >
                      #{inv.order_id_in_shop}
                    </td>
                    <td
                      className={`${TD} text-right tabular-nums`}
                      style={{ color: "var(--text)" }}
                    >
                      {usd(inv.product_total)}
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
                      style={{ color: "var(--text)" }}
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
        <EmptyState title="No invoices match these filters">Clear the store filter or untick &quot;Only show not as quoted&quot;{onlyAbove ? ", or click the Charged above quote tile again" : ""}.</EmptyState>
      )}

      {!loading && invoices.length === 0 && !error && (
        <EmptyState title="No invoices from ShipGoods">
          Check that SHIPGOODS_TOKEN is set in the Vercel environment variables.
        </EmptyState>
      )}
    </PageShell>
  )
}
