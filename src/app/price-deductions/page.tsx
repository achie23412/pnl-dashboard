"use client"
// Price Deductions: volume tiers with the supplier. Units per product from ShipGoods plus the Google
// stores' USAdrop orders (from Shopify; cost = USAdrop quote × qty, store average until a quote exists), last 30 days;
// at 20 units ask for a volume discount (tier 1), at 60 a bigger one (tier 2). Track what was asked
// and agreed, and the saving per month.
import { Fragment, useCallback, useEffect, useMemo, useState } from "react"
import { PageShell } from "@/components/PageShell"
import { useLiveReload } from "@/lib/live"
import { FixBanner } from "@/components/FixBanner"
import { FilterBar } from "@/components/PillSelect"
import { FilterSelect, EMPTY_FILTER, passes, type FilterValue } from "@/components/FilterSelect"
import { Panel, Badge, Button, Notice, Loading, EmptyState, TH, TD, ROW_BORDER } from "@/components/ui"
import { ProductLink } from "@/components/ProductLink"
import type { ProductFlag } from "@/app/api/product-flags/route"
import { PRICE_TIERS, PRICE_REPLY_HOURS, type PriceData } from "@/lib/price-deductions"
import { slackThreadUrl } from "@/lib/qc-constants"
import { STOPPED_STORES } from "@/lib/constants"

type SupplierProduct = { title: string; variant_title: string | null; store: string; total_qty: number; total_cogs: number; avg_cost: number; quote_price: number | null; sale_price: number; cogs_pct: number | null }
type UsadropUnits = { store: string; title: string; qty: number; cogs_usd: number; quoted_qty: number }
const TIERS = PRICE_TIERS
const NEAR = 0.75 // within 75% of the next tier
const usd = (n: number) => `$${n.toFixed(2)}`
const STATUSES = [
  { value: "asked", label: "Asked supplier", tone: "amber" as const },
  { value: "agreed", label: "Agreed", tone: "green" as const },
  { value: "declined", label: "Declined", tone: "grey" as const },
]

export default function PriceDeductionsPage() {
  const [products, setProducts] = useState<SupplierProduct[] | null>(null)
  // USAdrop orders of the Google stores (ShipGoods doesn't have them); null while loading or on error
  const [usadrop, setUsadrop] = useState<UsadropUnits[] | null>(null)
  const [usadropError, setUsadropError] = useState<string | null>(null)
  const [flags, setFlags] = useState<ProductFlag[]>([])
  const [error, setError] = useState<string | null>(null)
  const [fStore, setFStore] = useState<FilterValue>(EMPTY_FILTER)
  const [fTier, setFTier] = useState<FilterValue>(EMPTY_FILTER)
  const [open, setOpen] = useState<string | null>(null)
  const [price, setPrice] = useState("")
  const [note, setNote] = useState("")
  // "Close to next tier" tile (any tier, so it matches the tile count). Deep link: ?show=tier1|tier2|near
  const [nearOnly, setNearOnly] = useState(false)
  useEffect(() => {
    const v = new URLSearchParams(window.location.search).get("show")
    if (v === "near") setNearOnly(true)
    else if (v === "tier1" || v === "tier2") setFTier({ mode: "include", values: [v] })
  }, [])

  const loadFlags = useCallback(() => fetch("/api/product-flags?kind=price").then((r) => r.json()).then((d) => setFlags(d.rows || [])), [])
  const loadProducts = (silent = false) =>
    fetch("/api/supplier-data").then(async (r) => {
      // A timeout comes back as plain text, not JSON (Safari: "The string did not match the expected pattern")
      const t = await r.text()
      try { return JSON.parse(t) } catch { throw new Error(r.status === 504 ? "ShipGoods took too long to answer. It retries every minute" : `HTTP ${r.status}`) }
    }).then((d) => {
      if (d.error) throw new Error(d.error)
      setProducts(d.products || [])
      setError(null)
    }).catch((e) => {
      if (!silent) setError(e instanceof Error ? e.message : String(e))
    })
  const loadUsadrop = (silent = false) =>
    fetch("/api/usadrop-cogs?products=1").then((r) => r.json()).then((d) => {
      if (d.error) throw new Error(d.error)
      setUsadrop(d.products || [])
      setUsadropError(d.errors?.length ? d.errors.join("; ") : null)
    }).catch((e) => { if (!silent) setUsadropError(e instanceof Error ? e.message : String(e)) })
  // Read the supplier's replies from the Slack threads, then show them
  const [slackMsg, setSlackMsg] = useState<string | null>(null)
  const [sending, setSending] = useState<string | null>(null)
  const syncSlack = useCallback(() => fetch("/api/price-deductions/slack").then((r) => r.json()).then((d) => {
    setSlackMsg(d.error ? `Slack: ${d.error}` : null)
    if (d.agreed || d.replied) loadFlags()
  }).catch(() => {}), [loadFlags])
  useEffect(() => {
    loadProducts()
    loadUsadrop()
    loadFlags()
    syncSlack()
  }, [loadFlags, syncSlack])
  const sendSlack = async (r: { key: string; store: string; title: string }) => {
    setSending(r.key)
    try {
      const d = await fetch("/api/price-deductions/slack", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store: r.store, product_title: r.title }) }).then((x) => x.json())
      setSlackMsg(d.error ? `Couldn't post in Slack: ${d.error}` : null)
      await loadFlags()
    } finally { setSending(null) }
  }
  // Live reload: only the read-only data; the open row's price/note inputs are left alone.
  useLiveReload(() =>
    Promise.all([
      loadProducts(true),
      loadUsadrop(true),
      fetch("/api/product-flags?kind=price").then((r) => r.json()).then((d) => { if (Array.isArray(d.rows)) setFlags(d.rows) }).catch(() => {}),
    ])
  )

  const rows = useMemo(() => {
    const by = new Map<string, { store: string; title: string; qty: number; cogs: number; quote: number | null; sale: number; usadropQty: number; estQty: number }>()
    // Stopped stores (Blinky) are left out: no supplier to ask any more
    for (const p of products || []) {
      if (STOPPED_STORES[p.store]) continue
      const k = `${p.store}|${p.title}`
      const prev = by.get(k)
      by.set(k, { store: p.store, title: p.title, qty: (prev?.qty || 0) + p.total_qty, cogs: (prev?.cogs || 0) + p.total_cogs, quote: prev?.quote ?? p.quote_price, sale: p.sale_price || prev?.sale || 0, usadropQty: prev?.usadropQty || 0, estQty: prev?.estQty || 0 })
    }
    for (const u of usadrop || []) {
      if (STOPPED_STORES[u.store]) continue
      const k = `${u.store}|${u.title}`
      const prev = by.get(k)
      by.set(k, { store: u.store, title: u.title, qty: (prev?.qty || 0) + u.qty, cogs: (prev?.cogs || 0) + u.cogs_usd, quote: prev?.quote ?? null, sale: prev?.sale || 0, usadropQty: (prev?.usadropQty || 0) + u.qty, estQty: (prev?.estQty || 0) + (u.qty - u.quoted_qty) })
    }
    const fmap = new Map(flags.map((f) => [`${f.store}|${f.product_title}`, f]))
    return Array.from(by.entries()).map(([key, r]) => {
      const avg = r.qty ? r.cogs / r.qty : 0
      const tier = r.qty >= TIERS[1] ? 2 : r.qty >= TIERS[0] ? 1 : 0
      const next = tier < 2 ? TIERS[tier] : null
      const near = next != null && r.qty >= next * NEAR
      const flag = fmap.get(key)
      const agreed = flag?.status === "agreed" ? Number(flag.data?.agreed_price) || null : null
      const saving = agreed != null && agreed < avg ? (avg - agreed) * r.qty : 0
      return { key, ...r, avg, tier, next, near, flag, agreed, saving }
    }).filter((r) => r.qty >= 5 || r.flag).sort((a, b) => b.tier - a.tier || b.qty - a.qty)
  }, [products, usadrop, flags])

  const pd = (r: { flag?: ProductFlag }) => ((r.flag?.data || {}) as PriceData)
  const tierLabel = (r: (typeof rows)[number]) => (r.tier === 2 ? "tier2" : r.tier === 1 ? "tier1" : r.near ? "near" : "below")
  const shown = rows.filter((r) => passes(fStore, r.store) && passes(fTier, tierLabel(r)) && (!nearOnly || r.near))
  const stores = Array.from(new Set(rows.map((r) => r.store)))
  const savings = rows.reduce((a, r) => a + r.saving, 0)

  // Click a tile → the table shows exactly those (click again = all)
  const jump = () => setTimeout(() => document.getElementById("deductions-table")?.scrollIntoView({ behavior: "smooth", block: "start" }), 60)
  const onlyTier = (v: "tier1" | "tier2") => !nearOnly && fTier.mode === "include" && fTier.values.length === 1 && fTier.values[0] === v
  const hint = (on: boolean) => (on ? "Showing only these · click again for all" : "Click to see only these")
  const tierTile = (v: "tier1" | "tier2") => ({
    sub: hint(onlyTier(v)),
    active: onlyTier(v),
    onClick: () => { setNearOnly(false); if (onlyTier(v)) setFTier(EMPTY_FILTER); else { setFTier({ mode: "include", values: [v] }); jump() } },
  })
  const showAll = !nearOnly && !fTier.values.length

  const save = async (r: (typeof rows)[number], status: string) => {
    const agreed = status === "agreed" ? Number(price.replace(",", ".")) : undefined
    await fetch("/api/product-flags", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "price", store: r.store, product_title: r.title, status, note: note || r.flag?.note || null, data: { qty30: r.qty, avg_cost: Math.round(r.avg * 100) / 100, tier: r.tier, ...(agreed ? { agreed_price: agreed } : {}) } }) })
    loadFlags()
  }

  return (
    <PageShell
      supplierNote="usadrop-included"
      title="Price Deductions"
      breadcrumb="Customer Service → Price Deductions"
      description={`Ask the supplier for a lower price when we sell more. Units come from ShipGoods and, for the Google stores, from USAdrop orders (last 30 days). At ${TIERS[0]} units, ask for a volume discount. At ${TIERS[1]} units, ask for a bigger one. Save what you asked and the agreed price. Then you see the saving.`}
      stats={[
        { label: "Products", value: products ? String(rows.length) : "—", sub: showAll ? "5+ units in 30 days" : "5+ units in 30 days · click to see all", active: showAll, onClick: () => { setNearOnly(false); setFTier(EMPTY_FILTER) } },
        { label: `At tier 1 (${TIERS[0]})`, value: String(rows.filter((r) => r.tier === 1).length), ...tierTile("tier1") },
        { label: `At tier 2 (${TIERS[1]})`, value: String(rows.filter((r) => r.tier === 2).length), ...tierTile("tier2") },
        { label: "Close to next tier", value: String(rows.filter((r) => r.near).length), sub: `${NEAR * 100}%+ of the way there · ${hint(nearOnly)}`, active: nearOnly, onClick: () => { if (nearOnly) setNearOnly(false); else { setFTier(EMPTY_FILTER); setNearOnly(true); jump() } } },
        { label: "Saving agreed", value: `$${Math.round(savings)}`, sub: "per 30 days at today's volume, USD" },
      ]}
    >
      <FixBanner />
      {error && <Notice tone="error">Couldn&apos;t load ShipGoods data: {error}.</Notice>}
      {usadropError && <Notice tone="warning">USAdrop orders: {usadropError}. Units of those orders may be missing.</Notice>}
      {slackMsg && <Notice tone="error">{slackMsg}</Notice>}
      <FilterBar right={<span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>{shown.length} products</span>}>
        <FilterSelect label="Store" options={stores.map((s) => ({ value: s, count: rows.filter((r) => r.store === s).length }))} value={fStore} onChange={setFStore} />
        <FilterSelect label="Tier" options={[
          { value: "tier2", label: `Tier 2 (${TIERS[1]}+)`, count: rows.filter((r) => r.tier === 2).length },
          { value: "tier1", label: `Tier 1 (${TIERS[0]}+)`, count: rows.filter((r) => r.tier === 1).length },
          { value: "near", label: "Close to tier 1", count: rows.filter((r) => r.tier === 0 && r.near).length },
          { value: "below", label: "Not close yet", count: rows.filter((r) => r.tier === 0 && !r.near).length },
        ]} value={fTier} onChange={setFTier} />
      </FilterBar>

      <div id="deductions-table" />
      {!products && !error && <Loading>Loading ShipGoods units and costs…</Loading>}
      {products && shown.length === 0 && <EmptyState title="No products in this view">A product shows here after 5+ units in the last 30 days (ShipGoods or USAdrop).</EmptyState>}
      {products && shown.length > 0 && (
        <Panel pad={false} className="mb-4">
          <div className="overflow-x-auto">
            <table className="w-full whitespace-nowrap">
              <thead><tr style={{ color: "var(--text-dim)" }}>
                <th className={`${TH} text-left`}>Product</th><th className={`${TH} text-right`}>Units (30 days)</th><th className={`${TH} text-left`}>Progress</th><th className={`${TH} text-right`}>Avg cost (USD)</th><th className={`${TH} text-right`}>Quoted price</th><th className={`${TH} text-left`}>Status</th><th className={`${TH} text-right`}>Saving per 30 days</th>
              </tr></thead>
              <tbody>
                {shown.map((r) => {
                  const target = r.next ?? TIERS[1]
                  const pct = Math.min(100, (r.qty / target) * 100)
                  const meta = STATUSES.find((s) => s.value === r.flag?.status)
                  return (
                    <Fragment key={r.key}>
                      <tr style={ROW_BORDER} className="row-hover cursor-pointer hover:bg-white/[0.02]" onClick={() => { setOpen(open === r.key ? null : r.key); setPrice(r.agreed ? String(r.agreed) : ""); setNote(r.flag?.note || "") }}>
                        <td className={TD}><ProductLink store={r.store} name={r.title} maxWidth={260} /><div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{r.store}</div></td>
                        <td className={`${TD} text-right tabular-nums`}>{r.qty}{r.usadropQty > 0 && <div className="text-[10px]" style={{ color: "var(--text-dim)" }}>{r.usadropQty === r.qty ? "USAdrop" : `${r.usadropQty} USAdrop`}</div>}</td>
                        <td className={TD}>
                          <div className="flex items-center gap-2">
                            <div className="w-24 h-1.5 rounded-full" style={{ background: "rgba(255,255,255,0.06)" }}><div className="h-1.5 rounded-full" style={{ width: `${pct}%`, background: r.tier ? "var(--green)" : r.near ? "#fbbf24" : "#64b5ff" }} /></div>
                            <Badge tone={r.tier === 2 ? "green" : r.tier === 1 ? "green" : r.near ? "amber" : "grey"}>{r.tier === 2 ? "Tier 2" : r.tier === 1 ? `Tier 1 · ${TIERS[1] - r.qty} to tier 2` : `${target - r.qty} to tier 1`}</Badge>
                          </div>
                        </td>
                        <td className={`${TD} text-right tabular-nums`} title={r.estQty > 0 ? `${r.estQty} USAdrop unit${r.estQty === 1 ? "" : "s"} without a quote: costed at the store average` : undefined}>{usd(r.avg)}{r.estQty > 0 && <div className="text-[10px]" style={{ color: "#ff9f0a" }}>estimate</div>}</td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{r.quote != null ? usd(r.quote) : "—"}</td>
                        <td className={TD}>
                          {meta ? <Badge tone={meta.tone}>{meta.label}{r.agreed ? ` ${usd(r.agreed)}` : ""}</Badge> : r.tier ? <Badge tone="red">Ask supplier</Badge> : <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>—</span>}
                          {pd(r).slack_ts && pd(r).slack_channel && (
                            <a href={slackThreadUrl(pd(r).slack_channel!, pd(r).slack_ts!)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()} className="ml-2 text-[11px] underline" style={{ color: "#64b5ff" }}>
                              {pd(r).replies ? `Slack · ${pd(r).replies} ${pd(r).replies === 1 ? "reply" : "replies"}` : "Slack · waiting"} ↗
                            </a>
                          )}
                        </td>
                        <td className={`${TD} text-right tabular-nums`} style={{ color: r.saving ? "var(--green)" : "var(--text-dim)" }}>{r.saving ? usd(r.saving) : "—"}</td>
                      </tr>
                      {open === r.key && (
                        <tr><td colSpan={7} className="px-3 pb-3 whitespace-normal text-[12.5px]" style={{ color: "var(--text-muted)" }}>
                          <div className="mb-2">{r.tier ? `${r.qty} units in 30 days. Average cost ${usd(r.avg)}. Ask the supplier for a tier ${r.tier} price for this volume. Every $0.50 off saves ${usd(0.5 * r.qty)} a month.` : `${r.qty} of ${TIERS[0]} units for tier 1. Ask the supplier when it passes ${TIERS[0]}.`}</div>
                          {pd(r).slack_ts ? (
                            <div className="mb-2 text-[12px]">
                              Asked in Slack {pd(r).requested_at ? `on ${pd(r).requested_at!.slice(0, 10)}` : ""} (tier {pd(r).asked_tier || r.tier}).{" "}
                              {pd(r).offered_new != null
                                ? <>Supplier: <b style={{ color: "var(--text)" }}>{pd(r).offered_old != null ? `${usd(pd(r).offered_old!)} → ` : ""}{usd(pd(r).offered_new!)}</b>{pd(r).offered_by ? ` · ${pd(r).offered_by}` : ""}{pd(r).valid_from ? ` · valid from ${pd(r).valid_from}` : ""}</>
                                : pd(r).last_reply ? <>Last reply: “{pd(r).last_reply}” (not in the price format yet)</> : <>No reply yet{pd(r).reminders ? ", reminder sent" : `; a reminder goes after ${PRICE_REPLY_HOURS} hours`}.</>}
                            </div>
                          ) : r.tier > 0 ? (
                            <div className="mb-2 text-[12px]">Not in Slack yet. It is posted in #price-deductions by itself (every 2 hours, 5 at a time), or now: <Button size="sm" variant="secondary" disabled={sending === r.key} onClick={() => sendSlack(r)}>{sending === r.key ? "Posting…" : "Send to Slack now"}</Button></div>
                          ) : null}
                          {r.tier > (pd(r).asked_tier || 0) && pd(r).slack_ts && (
                            <div className="mb-2 text-[12px]">Now at tier {r.tier}: <Button size="sm" variant="secondary" disabled={sending === r.key} onClick={() => sendSlack(r)}>{sending === r.key ? "Posting…" : `Ask for the tier ${r.tier} price in Slack`}</Button></div>
                          )}
                          <div className="flex flex-wrap items-center gap-2">
                            <input value={price} onChange={(e) => setPrice(e.target.value)} placeholder="Agreed unit price (USD)" className="px-2 py-1 rounded-md text-[12.5px] w-[160px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }} />
                            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Note (who, when, any conditions)" className="px-2 py-1 rounded-md text-[12.5px] flex-1 min-w-[200px]" style={{ background: "rgba(255,255,255,0.04)", border: "1px solid rgba(255,255,255,0.1)", color: "var(--text)" }} />
                            {STATUSES.map((s) => <Button key={s.value} size="sm" variant={r.flag?.status === s.value ? "primary" : "secondary"} disabled={s.value === "agreed" && !(Number(price.replace(",", ".")) > 0)} onClick={() => save(r, s.value)}>{s.label}</Button>)}
                          </div>
                        </td></tr>
                      )}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        </Panel>
      )}
      <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>
        Units and costs come from ShipGoods order costs (USD), last 30 days (same data as Supplier Costs), plus the Google stores&apos; USAdrop orders from Shopify: cost = USAdrop quote × quantity, or the store average until the product has a quote (marked &quot;estimate&quot;). Tiers: {TIERS[0]} units (the &quot;ask for a volume discount&quot; point on Supplier Costs) and {TIERS[1]} units. Saving = (average cost − agreed price) × units in the last 30 days. Products at {TIERS[0]}+ and {TIERS[1]}+ units are posted in the supplier&apos;s #price-deductions Slack channel by themselves; a reply in the thread as &quot;Old price | New price | Supplier | Valid from&quot; sets the status to Agreed with the new price.
      </div>
    </PageShell>
  )
}
