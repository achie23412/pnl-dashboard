"use client"
import type { KPIData } from "@/lib/types"
import { BigNumber, CardArrow, DeltaPill, StatTile } from "@/components/ui"

function fmt(n: number, decimals = 0): string {
  return n.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

function Delta({ current, previous, invert, onHero, label }: { current: number; previous: number | null; invert?: boolean; onHero?: boolean; label?: string }) {
  if (previous == null || previous === 0) return null
  const pct = ((current - previous) / Math.abs(previous)) * 100 // abs: from −€100 to −€50 is up, not down
  if (Math.abs(pct) < 0.5) return null
  const up = pct > 0
  return <span title={label}><DeltaPill pct={pct} good={invert ? !up : up} onHero={onHero} /></span>
}

const ICONS: Record<string, React.ReactNode> = {
  cvr: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="9" cy="21" r="1" /><circle cx="20" cy="21" r="1" /><path d="M1 1h4l2.68 13.39a2 2 0 0 0 2 1.61h9.72a2 2 0 0 0 2-1.61L23 6H6" />
    </svg>
  ),
  revenue: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <line x1="12" y1="1" x2="12" y2="23" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />
    </svg>
  ),
  spend: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" /><polyline points="17 8 12 3 7 8" /><line x1="12" y1="3" x2="12" y2="15" />
    </svg>
  ),
  roas: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
    </svg>
  ),
  refund: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="1 4 1 10 7 10" /><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10" />
    </svg>
  ),
  cogs: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
      <polyline points="3.27 6.96 12 12.01 20.73 6.96" /><line x1="12" y1="22.08" x2="12" y2="12" />
    </svg>
  ),
  aov: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z" /><line x1="7" y1="7" x2="7.01" y2="7" />
    </svg>
  ),
  profit: (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
      <polyline points="23 6 13.5 15.5 8.5 10.5 1 18" /><polyline points="17 6 23 6 23 12" />
    </svg>
  ),
}

function KPICard({
  title,
  icon,
  value,
  sub,
  valueColor,
  delta,
  href,
}: {
  title: string
  icon: React.ReactNode
  value: string
  sub?: string
  valueColor: string
  accentColor?: string
  delta?: React.ReactNode
  href?: string
}) {
  return <StatTile title={title} icon={icon} value={value} valueColor={valueColor} subHtml={sub} delta={delta} href={href} />
}

// The bright hero card (net profit), like a "total balance" card
function HeroCard({ data, cmp, prevData, txnLabel, cmpLabel }: { data: KPIData; cmp: KPIData; prevData?: KPIData | null; txnLabel: string; cmpLabel?: string }) {
  const margin = data.revenue > 0 ? (data.profit / data.revenue) * 100 : 0
  const chip = "text-[12px] font-medium px-2.5 py-[3px] rounded-full whitespace-nowrap"
  return (
    <a href="/profit-loss" className="hero-card card-pad group col-span-2 flex flex-col h-full" style={{ textDecoration: "none" }}>
      {/* Same title row as every other card */}
      <div className="relative z-[1] flex items-center justify-between gap-3 h-8">
        <span className="text-[15px] font-medium tracking-[-0.01em]">Net profit</span>
        <CardArrow />
      </div>
      <div className="relative z-[1] pt-5">
        <BigNumber value={`${data.profit < 0 ? "−" : ""}€${fmt(Math.abs(data.profit), 2)}`} className="block text-[clamp(40px,4vw,60px)]" />
        <div className="flex flex-wrap items-center gap-2 mt-2.5">
          <Delta current={cmp.profit} previous={prevData?.profit ?? null} onHero />
          {prevData && cmpLabel && <span className="text-[12px] opacity-60">{cmpLabel}</span>}
          <span className={chip} style={{ background: "rgba(255,255,255,0.8)" }}>{margin.toFixed(1)}% margin</span>
          <span className={chip} style={{ background: "rgba(255,255,255,0.8)" }}>€{fmt(data.revenue)} revenue</span>
          {txnLabel && <span className="text-[12px] opacity-60 ml-auto" dangerouslySetInnerHTML={{ __html: txnLabel.replace(/^ · /, "") }} />}
        </div>
      </div>
    </a>
  )
}

export function KPICards({
  data,
  cmpData,
  prevData,
  cmpLabel,
  includeTxnFees,
}: {
  data: KPIData
  cmpData?: KPIData // the numbers the deltas compare (full days only while the range is still running)
  prevData?: KPIData | null
  cmpLabel?: string // e.g. "vs the 29 days before (full days)"
  includeTxnFees?: boolean
}) {
  const c = cmpData || data
  const be = data.breakevenRoas
  const roasColor = be > 0 && data.roas >= be ? "var(--green)" : data.roas >= 1 ? "var(--orange)" : "var(--red)"
  const refundColor = data.refundRate <= 3 ? "var(--green)" : data.refundRate <= 5 ? "var(--orange)" : "var(--red)"

  const confColor = data.cogsConfidence === "actual" ? "var(--green)"
    : data.cogsConfidence === "partial" ? "var(--orange)" : "var(--red)"
  const confLabel = data.cogsConfidence === "actual" ? "Supplier" // ShipGoods bill or USAdrop quote
    : data.cogsConfidence === "partial" ? "Partial" : "Estimated"
  const estLabel =
    data.estCogs > 0
      ? ` · <span style="color:var(--orange)">~€${fmt(data.estCogs)} est.</span>`
      : ""
  const feeTotal = (data.txnFees || 0) + (data.mediaBuyerFees || 0)
  const txnLabel = includeTxnFees && feeTotal > 0
    ? ` · Fees −€${fmt(feeTotal)}`
    : ""

  return (
    <div className="grid grid-cols-2 gap-std kpi-hero-grid">
      <HeroCard data={data} cmp={c} prevData={prevData} txnLabel={txnLabel} cmpLabel={cmpLabel} />
      <KPICard
        title="Revenue"
        icon={ICONS.revenue}
        value={`€${fmt(data.revenue, 2)}`}
        sub={`${fmt(data.orders)} orders · €${fmt(data.orders > 0 ? data.revenue / data.orders : 0)}/order`}
        valueColor="var(--text)"
        accentColor="#4E6AA7"
        delta={<Delta current={c.revenue} previous={prevData?.revenue ?? null} label={cmpLabel} />}
        href="/daily-report"
      />
      <KPICard
        title="Ad spend"
        icon={ICONS.spend}
        value={`€${fmt(data.spend, 2)}`}
        sub={`ROAS ${data.roas.toFixed(2)}x`}
        valueColor="var(--text)"
        accentColor="#E8456B"
        delta={<Delta current={c.spend} previous={prevData?.spend ?? null} label={cmpLabel} invert />}
        href="/profit-loss"
      />
      <KPICard
        title="AOV"
        icon={ICONS.aov}
        value={`€${fmt(data.orders > 0 ? data.revenue / data.orders : 0, 2)}`}
        sub={`Average order value · €${fmt(data.revenue)} ÷ ${fmt(data.orders)} orders`}
        valueColor="var(--text)"
        accentColor="#4E6AA7"
        delta={c.orders > 0 && prevData && prevData.orders > 0 ? <Delta current={c.revenue / c.orders} previous={prevData.revenue / prevData.orders} label={cmpLabel} /> : undefined}
        href="/daily-report"
      />
      <KPICard
        title="ROAS"
        icon={ICONS.roas}
        value={`${data.roas.toFixed(2)}x`}
        sub={be > 0
          ? `Break-even: ${be.toFixed(2)}x · ${data.roas >= be ? "Above break-even" : data.roas >= 1 ? "Break-even zone" : "Below break-even"}`
          : data.roas >= 1 ? "Break-even zone" : "Below break-even"}
        valueColor={roasColor}
        accentColor={roasColor === "var(--green)" ? "#30d158" : roasColor === "var(--orange)" ? "#D4903A" : "#ff453a"}
        delta={<Delta current={c.roas} previous={prevData?.roas ?? null} label={cmpLabel} />}
        href="/google-scaling"
      />
      <KPICard
        title="Refund rate"
        icon={ICONS.refund}
        value={`${data.refundRate.toFixed(1)}%`}
        sub={`€${fmt(data.refundAmount)} refunded · Target <5%`}
        valueColor={refundColor}
        accentColor={refundColor === "var(--green)" ? "#30d158" : "#ff453a"}
        delta={<Delta current={c.refundRate} previous={prevData?.refundRate ?? null} label={cmpLabel} invert />}
        href="/refunds"
      />
      <KPICard
        title="CVR"
        icon={ICONS.cvr}
        value={data.cvr !== null ? `${data.cvr.toFixed(2)}%` : "—"}
        sub={data.cvr !== null
          ? `Orders ÷ ${fmt(data.sessions)} visits (bots not counted)`
          : "No Shopify visits yet. They come with the daily update."}
        valueColor="var(--text)"
        accentColor="#8B6BB0"
        delta={c.cvr != null && prevData?.cvr != null ? <Delta current={c.cvr} previous={prevData.cvr} label={cmpLabel} /> : undefined}
      />
      <KPICard
        title="COGS"
        icon={ICONS.cogs}
        value={`€${fmt(data.cogs + data.estCogs, 2)}`}
        sub={`${data.cogsPercent.toFixed(1)}% of revenue · <span style="color:${confColor}">${confLabel}</span>${estLabel}`}
        valueColor="var(--orange)"
        accentColor="#D4903A"
        delta={prevData && c.revenue > 0 && prevData.revenue > 0 ? <Delta current={c.cogsPercent} previous={prevData.cogsPercent} label={cmpLabel ? `COGS % of revenue ${cmpLabel}` : undefined} invert /> : undefined}
        href="/supplier-costs"
      />
    </div>
  )
}
