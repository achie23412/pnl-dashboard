// The "Day by day: <store>" P&L table as a PNG (next/og), for the coach's Slack channel.
// Satori layout: every element with more than one child needs display: flex.
import { ImageResponse } from "next/og"
import { eur, eur0, xr, pct, longDate, sumLines, type CoachReport, type StoreReport, type PnlLine } from "@/lib/coach-report"
import type { HubReport } from "@/lib/coach-hub"

const C = { bg: "#0b0e17", panel: "#111522", line: "#1d2233", text: "#e6e8ef", muted: "#a3a8b8", dim: "#5f6577", green: "#34d399", red: "#f87171", hi: "#17203a" }

const COLS: { label: string; fmt: (l: PnlLine) => string; color?: (l: PnlLine) => string | undefined }[] = [
  { label: "Gross revenue", fmt: (l) => eur(l.gross) },
  { label: "Refunds", fmt: (l) => eur(l.refunds), color: (l) => (l.refunds > 0 ? C.red : undefined) },
  { label: "Net revenue", fmt: (l) => eur(l.net) },
  { label: "Cost of goods", fmt: (l) => eur(l.cogs) + (l.cogsEst > 0.005 ? "*" : "") },
  { label: "Ad spend", fmt: (l) => eur(l.ad) },
  { label: "Media buyer fee", fmt: (l) => eur(l.mb) },
  { label: "Transaction fee", fmt: (l) => eur(l.txn) },
  { label: "Profit before refunds", fmt: (l) => eur(l.profitBefore) },
  { label: "Profit", fmt: (l) => eur(l.profit), color: (l) => (l.profit > 0.005 ? C.green : l.profit < -0.005 ? C.red : undefined) },
  { label: "ROAS", fmt: (l) => xr(l.roas) },
  { label: "Gross ROAS", fmt: (l) => xr(l.grossRoas) },
  { label: "Profit %", fmt: (l) => pct(l.profitPct), color: (l) => (l.profitPct === null ? undefined : l.profitPct >= 0 ? C.green : C.red) },
  { label: "COG %", fmt: (l) => pct(l.cogPct) },
]
const DATE_W = 150
const COL_W = 128
const PAD = 36
const ROW_H = 32
const WIDTH = PAD * 2 + DATE_W + COL_W * COLS.length

const ddmmyyyy = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`
const monthName = (m: string) => new Date(m + "-01T00:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })

function Row({ label, line, bold, dim, highlight }: { label: string; line: PnlLine; bold?: boolean; dim?: boolean; highlight?: boolean }) {
  return (
    <div style={{ display: "flex", height: ROW_H, alignItems: "center", borderTop: `${bold ? 2 : 1}px solid ${bold ? "#2a3048" : C.line}`, background: highlight ? C.hi : "transparent", opacity: dim ? 0.45 : 1, fontWeight: bold ? 700 : 400 }}>
      <div style={{ display: "flex", width: DATE_W, paddingLeft: 10, color: C.text }}>{label}</div>
      {COLS.map((c) => (
        <div key={c.label} style={{ display: "flex", justifyContent: "flex-end", width: COL_W, paddingRight: 10, color: c.color?.(line) || (bold ? C.text : C.muted) }}>{c.fmt(line)}</div>
      ))}
    </div>
  )
}

export function renderStoreImage(r: CoachReport, s: StoreReport): ImageResponse {
  const height = PAD * 2 + 64 + 46 + ROW_H * (s.days.length + 1) + 40
  return new ImageResponse(
    (
      <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", background: C.bg, padding: PAD, fontSize: 15, color: C.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", height: 64 }}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontSize: 24, fontWeight: 700 }}>{`Day by day: ${s.store}`}</div>
            <div style={{ display: "flex", fontSize: 14, color: C.dim, marginTop: 4 }}>{`${monthName(r.month)} · up to and including ${ddmmyyyy(r.lastDay)} · in EUR`}</div>
          </div>
          <div style={{ display: "flex", fontSize: 18, color: C.muted }}>{longDate(r.reportDate)}</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", background: C.panel, borderRadius: 12, padding: "0 6px" }}>
          <div style={{ display: "flex", height: 46, alignItems: "center", fontSize: 11, color: C.dim, textTransform: "uppercase", letterSpacing: 0.5 }}>
            <div style={{ display: "flex", width: DATE_W, paddingLeft: 10 }}>Date</div>
            {COLS.map((c) => <div key={c.label} style={{ display: "flex", justifyContent: "flex-end", textAlign: "right", width: COL_W, paddingRight: 10 }}>{c.label}</div>)}
          </div>
          {s.days.map((d) => (
            <Row key={d.date} label={ddmmyyyy(d.date)} line={d.line} dim={d.line.gross === 0 && d.line.ad === 0} highlight={d.date === r.lastDay} />
          ))}
          <Row label="Month to date" line={s.total} bold />
        </div>
        <div style={{ display: "flex", fontSize: 12, color: C.dim, marginTop: 12 }}>
          Profit = gross − cost of goods − ad spend − media buyer fee − transaction fee (6%) − refunds · ROAS = net ÷ ad spend · * includes an estimated COGS
        </div>
      </div>
    ),
    { width: WIDTH, height },
  )
}

// ---- Main Hub (Overall) ----
const dm = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "2-digit", month: "2-digit", timeZone: "UTC" }).replace(",", "")
const dShort = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })
const signed = (n: number) => (n >= 0 ? C.green : C.red)

function Card({ label, value, sub, color }: { label: string; value: string; sub: string; color?: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", flex: 1, background: C.panel, borderRadius: 12, padding: "14px 16px", marginRight: 12 }}>
      <div style={{ display: "flex", fontSize: 12, color: C.dim, textTransform: "uppercase", letterSpacing: 0.5 }}>{label}</div>
      <div style={{ display: "flex", fontSize: 28, fontWeight: 700, color: color || C.text, marginTop: 6 }}>{value}</div>
      <div style={{ display: "flex", fontSize: 12, color: C.dim, marginTop: 6 }}>{sub}</div>
    </div>
  )
}

const HUB_COLS: { label: string; w: number }[] = [
  { label: "Date", w: 160 }, { label: "Revenue", w: 150 }, { label: "Orders", w: 110 }, { label: "CVR", w: 170 }, { label: "ROAS", w: 120 },
  { label: "BE ROAS", w: 190 }, { label: "Ad spend", w: 150 }, { label: "COGS", w: 140 }, { label: "COGS %", w: 130 }, { label: "Refunds", w: 130 },
  { label: "Fees", w: 120 }, { label: "Net profit", w: 230 },
]

function Cell({ i, top, bottom, color, bottomColor }: { i: number; top: string; bottom?: string; color?: string; bottomColor?: string }) {
  return (
    <div style={{ display: "flex", flexDirection: "column", alignItems: i === 0 ? "flex-start" : "flex-end", width: HUB_COLS[i].w, paddingLeft: i === 0 ? 10 : 0, paddingRight: 10 }}>
      <div style={{ display: "flex", color: color || C.muted }}>{top}</div>
      {bottom ? <div style={{ display: "flex", fontSize: 12, color: bottomColor || C.dim }}>{bottom}</div> : null}
    </div>
  )
}

export function renderHubImage(h: HubReport): ImageResponse {
  const k = h.kpi
  const roasColor = k.be === null ? C.text : k.roas >= k.be ? C.green : C.red
  const height = PAD * 2 + 64 + 116 + 24 + 30 + 256 + 24 + 30 + 40 + 7 * 48 + 36
  return new ImageResponse(
    (
      <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", background: C.bg, padding: PAD, fontSize: 15, color: C.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", height: 64 }}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontSize: 24, fontWeight: 700 }}>Main Hub · Google stores</div>
            <div style={{ display: "flex", fontSize: 14, color: C.dim, marginTop: 4 }}>{`Last 30 days · ${dShort(h.from)} – ${dShort(h.to)} · in EUR · fees included (profit sheet)`}</div>
          </div>
          <div style={{ display: "flex", fontSize: 18, color: C.muted }}>{longDate(h.reportDate)}</div>
        </div>

        <div style={{ display: "flex", height: 116 }}>
          <Card label="Revenue" value={eur0(k.revenue)} sub={`${k.orders} orders · ${k.orders ? eur0(k.revenue / k.orders) : "–"}/order`} />
          <Card label="Ad spend" value={eur0(k.spend)} sub={`ROAS ${k.roas.toFixed(2)}x`} />
          <Card label="ROAS" value={`${k.roas.toFixed(2)}x`} color={roasColor} sub={k.be === null ? "" : `BE: ${k.be.toFixed(2)}x`} />
          <Card label="Refund rate" value={`${k.refundRate.toFixed(1)}%`} color={k.refundRate < 5 ? C.green : C.red} sub={`${eur0(k.refunds)} refunded · Target <5%`} />
          <Card label="CVR" value={k.cvr === null ? "–" : `${k.cvr.toFixed(2)}%`} sub={`Orders ÷ ${k.sessions.toLocaleString("en-IE")} human sessions`} />
          <Card label="COGS" value={eur0(k.cogs)} color="#f0a35e" sub={`${k.cogsPct.toFixed(1)}% of rev${k.cogsEst > 0.5 ? ` · ~${eur0(k.cogsEst)} est.` : ""}`} />
          <Card label="Net profit" value={eur0(k.profit)} color={signed(k.profit)} sub={`${k.margin === null ? "–" : k.margin.toFixed(1)}% margin · Fees −${eur0(k.fees)}`} />
        </div>

        <div style={{ display: "flex", fontSize: 13, color: C.dim, marginTop: 24, height: 30, letterSpacing: 1 }}>COMPARE STORES</div>
        <div style={{ display: "flex", height: 256 }}>
          {h.stores.map((s) => (
            <div key={s.store} style={{ display: "flex", flexDirection: "column", flex: 1, background: C.panel, borderRadius: 12, padding: "14px 16px", marginRight: 12 }}>
              <div style={{ display: "flex", fontSize: 15, fontWeight: 700 }}>{s.store}</div>
              <div style={{ display: "flex", fontSize: 28, fontWeight: 700, color: signed(s.profit), marginTop: 6 }}>{eur0(s.profit)}</div>
              <div style={{ display: "flex", fontSize: 11, color: C.dim, letterSpacing: 1, marginBottom: 8 }}>NET PROFIT</div>
              {([
                ["Revenue", eur0(s.revenue), C.text],
                ["Ad spend", eur0(s.spend), C.text],
                ["Orders", String(s.orders), C.text],
                ["ROAS", `${s.roas.toFixed(2)}x`, s.roas >= 2 ? C.green : s.roas >= 1.5 ? "#f0a35e" : C.red],
                ["Refund rate", `${s.refundRate.toFixed(1)}%`, s.refundRate < 5 ? C.green : C.red],
              ] as [string, string, string][]).map(([l, v, col]) => (
                <div key={l} style={{ display: "flex", justifyContent: "space-between", borderTop: `1px solid ${C.line}`, padding: "5px 0", fontSize: 14 }}>
                  <div style={{ display: "flex", color: C.dim }}>{l}</div>
                  <div style={{ display: "flex", color: col }}>{v}</div>
                </div>
              ))}
            </div>
          ))}
        </div>

        <div style={{ display: "flex", fontSize: 13, color: C.dim, marginTop: 24, height: 30, letterSpacing: 1 }}>PER-DAY BREAKDOWN · LAST 7 DAYS</div>
        <div style={{ display: "flex", flexDirection: "column", background: C.panel, borderRadius: 12, padding: "0 6px" }}>
          <div style={{ display: "flex", height: 40, alignItems: "center", fontSize: 11, color: C.dim, textTransform: "uppercase", letterSpacing: 0.5 }}>
            {HUB_COLS.map((c, i) => <div key={c.label} style={{ display: "flex", justifyContent: i === 0 ? "flex-start" : "flex-end", width: c.w, paddingLeft: i === 0 ? 10 : 0, paddingRight: 10 }}>{c.label}</div>)}
          </div>
          {h.days.map((d) => {
            const beDiff = d.be !== null && d.be > 0 ? ((d.roas - d.be) / d.be) * 100 : null
            return (
              <div key={d.date} style={{ display: "flex", height: 48, alignItems: "center", borderTop: `1px solid ${C.line}` }}>
                <Cell i={0} top={dm(d.date)} color={C.text} />
                <Cell i={1} top={eur0(d.revenue)} />
                <Cell i={2} top={String(d.orders)} />
                <Cell i={3} top={d.cvr === null ? "–" : `${d.cvr.toFixed(2)}%`} bottom={d.sessions === null ? undefined : `${d.sessions.toLocaleString("en-IE")} sess.`} />
                <Cell i={4} top={`${d.roas.toFixed(2)}x`} color={d.be !== null && d.roas >= d.be ? C.green : "#f0a35e"} />
                <Cell i={5} top={d.be === null ? "–" : `${d.be.toFixed(2)}x`} bottom={beDiff === null ? undefined : `${beDiff >= 0 ? "above" : "below"} (${beDiff >= 0 ? "+" : ""}${beDiff.toFixed(0)}%)`} bottomColor={beDiff === null ? undefined : signed(beDiff)} />
                <Cell i={6} top={eur0(d.spend)} />
                <Cell i={7} top={eur0(d.cogs)} color="#f0a35e" />
                <Cell i={8} top={d.cogsPct === null ? "–" : `${d.cogsPct.toFixed(1)}%`} color={d.cogsPct !== null && d.cogsPct > 35 ? C.red : C.muted} />
                <Cell i={9} top={eur0(d.refunds)} color={d.refunds > 0.5 ? C.red : C.dim} />
                <Cell i={10} top={eur0(d.fees)} />
                <Cell i={11} top={`${eur0(d.profit)}  ${d.margin === null ? "" : `${d.margin.toFixed(1)}%`}`} color={signed(d.profit)} />
              </div>
            )
          })}
        </div>
        <div style={{ display: "flex", fontSize: 12, color: C.dim, marginTop: 12 }}>
          Net profit = revenue − refunds − ad spend − COGS − transaction fee − media buyer fee · BE ROAS = break-even ROAS · CVR = orders ÷ human sessions
        </div>
      </div>
    ),
    { width: WIDTH, height },
  )
}

// ---- Profit & Loss summary (one image for the coach): yesterday, all Google stores, vs the day before ----
const P = { cogs: "#b8bcc8", ad: "#8b93ff", fees: "#6b7280", refunds: "#f87171", profit: "#34d399" }
const PW = 1400
const dayLong = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" })
const dayShort = (d: string) => new Date(d + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
const roasText = (n: number | null) => (n === null ? "–" : `${n.toFixed(2)}x`)
const feesOf = (l: PnlLine) => l.mb + l.txn

// "+12%" vs the day before; green when the move is good for profit, red when bad
function Delta({ cur, prev, goodUp, size = 12 }: { cur: number; prev: number; goodUp: boolean; size?: number }) {
  if (Math.abs(prev) < 0.005 && Math.abs(cur) < 0.005) return <div style={{ display: "flex", fontSize: size, color: C.dim }}>–</div>
  if (Math.abs(prev) < 0.005) return <div style={{ display: "flex", fontSize: size, color: C.dim }}>new</div>
  const ch = ((cur - prev) / Math.abs(prev)) * 100
  if (Math.abs(ch) < 0.5) return <div style={{ display: "flex", fontSize: size, color: C.dim }}>= same</div>
  const good = ch > 0 === goodUp
  return <div style={{ display: "flex", fontSize: size, color: good ? C.green : C.red }}>{`${ch > 0 ? "+" : "−"}${Math.abs(ch).toFixed(0)}%`}</div>
}

// Column order from coach Kevin (Slack, 11 Dec 2026): "Store, Revenue, Ad spend, ROAS, COGS %, Fees, Refunds, Profit";
// he wants to see revenue, ad spend, ROAS and COGS % at once. COGS % replaces the margin column (and the COGS amount).
const PNL_COLS: { label: string; w: number; get: (l: PnlLine) => string; color?: (l: PnlLine) => string | undefined }[] = [
  { label: "Revenue", w: 150, get: (l) => eur(l.gross) },
  { label: "Ad spend", w: 140, get: (l) => eur(l.ad) },
  { label: "ROAS", w: 110, get: (l) => roasText(l.roas) },
  { label: "COGS %", w: 120, get: (l) => (l.cogPct === null ? "–" : `${l.cogPct.toFixed(1)}%`) + (l.cogsEst > 0.005 ? "*" : ""), color: (l) => (l.cogPct !== null && l.cogPct > 35 ? C.red : undefined) },
  { label: "Fees", w: 130, get: (l) => eur(feesOf(l)) },
  { label: "Refunds", w: 130, get: (l) => eur(l.refunds), color: (l) => (l.refunds > 0.005 ? C.red : undefined) },
  { label: "Profit", w: 150, get: (l) => eur(l.profit), color: (l) => (l.profit > 0.005 ? C.green : l.profit < -0.005 ? C.red : undefined) },
]
const STORE_W = PW - 2 * 36 - 12 - PNL_COLS.reduce((a, c) => a + c.w, 0)

function PnlRow({ name, line, bold, sub }: { name: string; line: PnlLine; bold?: boolean; sub?: string }) {
  return (
    <div style={{ display: "flex", height: 44, alignItems: "center", borderTop: `${bold ? 2 : 1}px solid ${bold ? "#2a3048" : C.line}`, fontWeight: bold ? 700 : 400 }}>
      <div style={{ display: "flex", flexDirection: "column", width: STORE_W, paddingLeft: 12 }}>
        <div style={{ display: "flex", color: C.text }}>{name}</div>
        {sub ? <div style={{ display: "flex", fontSize: 11, color: C.dim, fontWeight: 400 }}>{sub}</div> : null}
      </div>
      {PNL_COLS.map((c) => (
        <div key={c.label} style={{ display: "flex", justifyContent: "flex-end", width: c.w, paddingRight: 12, color: c.color?.(line) || (bold ? C.text : C.muted) }}>{c.get(line)}</div>
      ))}
    </div>
  )
}

// label: "Google stores" for the coach; one store's name for a store channel (then no Total row)
export function renderPnlImage(r: CoachReport, label = "Google stores"): ImageResponse {
  const day = sumLines(r.stores.map((s) => s.last))
  const prev = sumLines(r.stores.map((s) => s.prev))
  const mtd = sumLines(r.stores.map((s) => s.total))
  const stores = [...r.stores].sort((a, b) => b.last.gross - a.last.gross)
  const segs = [
    { key: "COGS", v: day.cogs, c: P.cogs },
    { key: "Ad spend", v: day.ad, c: P.ad },
    { key: "Fees", v: feesOf(day), c: P.fees },
    { key: "Refunds", v: day.refunds, c: P.refunds },
    { key: "Profit", v: Math.max(day.profit, 0), c: P.profit },
  ]
  const barTotal = Math.max(day.gross, segs.reduce((a, x) => a + x.v, 0), 0.01)
  const BAR_W = 900
  const share = (v: number) => (day.gross > 0 ? `${((v / day.gross) * 100).toFixed(0)}%` : "–")
  const tiles: { label: string; value: string; cur: number; prev: number; goodUp: boolean }[] = [
    { label: "Orders", value: String(day.orders), cur: day.orders, prev: prev.orders, goodUp: true },
    { label: "Revenue", value: eur0(day.gross), cur: day.gross, prev: prev.gross, goodUp: true },
    { label: "COGS", value: eur0(day.cogs), cur: day.cogs, prev: prev.cogs, goodUp: false },
    { label: "Ad spend", value: eur0(day.ad), cur: day.ad, prev: prev.ad, goodUp: false },
    { label: "Refunds", value: eur0(day.refunds), cur: day.refunds, prev: prev.refunds, goodUp: false },
    { label: "Fees", value: eur0(feesOf(day)), cur: feesOf(day), prev: feesOf(prev), goodUp: false },
    { label: "ROAS", value: roasText(day.roas), cur: day.roas ?? 0, prev: prev.roas ?? 0, goodUp: true },
  ]
  const profitDiff = day.profit - prev.profit
  const single = stores.length === 1
  // Owner, 14 Dec 2026: say when COGS isn't final (USAdrop orders without a quote count $0)
  const open = stores.map((s) => ({ store: s.store, ...(r.cogsOpen?.[s.store] || { orders: 0, items: 0 }) })).filter((x) => x.orders > 0)
  const openOrders = open.reduce((a, x) => a + x.orders, 0)
  const openItems = open.reduce((a, x) => a + x.items, 0)
  const height = 36 * 2 + 84 + 168 + 16 + 112 + 28 + 40 + 44 * (stores.length + (single ? 1 : 2)) + 48 + (openOrders ? 60 : 0)
  return new ImageResponse(
    (
      <div style={{ display: "flex", flexDirection: "column", width: "100%", height: "100%", background: C.bg, padding: 36, fontSize: 15, color: C.text }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", height: 84 }}>
          <div style={{ display: "flex", flexDirection: "column" }}>
            <div style={{ display: "flex", fontSize: 32, fontWeight: 700 }}>Profit &amp; Loss</div>
            <div style={{ display: "flex", fontSize: 16, color: C.muted, marginTop: 6 }}>{`${dayLong(r.lastDay)} · ${label} · EUR`}</div>
          </div>
          <div style={{ display: "flex", fontSize: 14, color: C.dim, letterSpacing: 1.5, marginTop: 10 }}>{`% = VS ${dayShort(r.prevDay).toUpperCase()}`}</div>
        </div>

        {openOrders > 0 && (
          <div style={{ display: "flex", alignItems: "center", height: 44, marginBottom: 16, padding: "0 18px", borderRadius: 12, background: "#2a1f0e", border: "1px solid #6b4a12", color: "#fbbf24", fontSize: 15 }}>
            {`COGS not final: ${openOrders} USAdrop order${openOrders === 1 ? "" : "s"} without a quote yet (${open.map((x) => `${x.store} ${x.orders}`).join(" · ")}). ${openItems} item${openItems === 1 ? "" : "s"} count $0, so profit is too high until USAdrop quotes or bills them.`}
          </div>
        )}
        <div style={{ display: "flex", height: 168, background: C.panel, borderRadius: 14, border: `1px solid ${C.line}` }}>
          <div style={{ display: "flex", flexDirection: "column", width: 330, padding: "22px 26px", borderRight: `1px solid ${C.line}` }}>
            <div style={{ display: "flex", fontSize: 13, color: C.dim, letterSpacing: 1 }}>PROFIT</div>
            <div style={{ display: "flex", fontSize: 44, fontWeight: 700, color: day.profit >= 0 ? C.green : C.red, marginTop: 8 }}>{eur0(day.profit)}</div>
            <div style={{ display: "flex", alignItems: "center", marginTop: 8, fontSize: 13, color: C.dim }}>
              <div style={{ display: "flex", marginRight: 8 }}>{`${profitDiff >= 0 ? "+" : "−"}${eur0(Math.abs(profitDiff))} vs ${dayShort(r.prevDay)}`}</div>
              <Delta cur={day.profit} prev={prev.profit} goodUp size={13} />
            </div>
          </div>
          <div style={{ display: "flex", flexDirection: "column", flex: 1, padding: "22px 26px" }}>
            <div style={{ display: "flex", fontSize: 13, color: C.dim, letterSpacing: 1 }}>WHERE EACH EURO OF REVENUE WENT</div>
            <div style={{ display: "flex", width: BAR_W, height: 22, borderRadius: 6, overflow: "hidden", marginTop: 16, background: C.line }}>
              {segs.filter((x) => x.v > 0.005).map((x) => <div key={x.key} style={{ display: "flex", width: Math.max(2, (x.v / barTotal) * BAR_W), height: 22, background: x.c }} />)}
            </div>
            <div style={{ display: "flex", marginTop: 16 }}>
              {segs.map((x) => (
                <div key={x.key} style={{ display: "flex", flexDirection: "column", width: 170 }}>
                  <div style={{ display: "flex", alignItems: "center", fontSize: 13, color: C.muted }}>
                    <div style={{ display: "flex", width: 9, height: 9, borderRadius: 5, background: x.c, marginRight: 7 }} />
                    {x.key}
                  </div>
                  <div style={{ display: "flex", fontSize: 17, fontWeight: 700, color: C.text, marginTop: 4 }}>{x.key === "Profit" ? share(day.profit) : share(x.v)}</div>
                  <div style={{ display: "flex", fontSize: 12, color: C.dim }}>{x.key === "Profit" ? eur0(day.profit) : eur0(x.v)}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div style={{ display: "flex", height: 112, marginTop: 16, background: C.panel, borderRadius: 14, border: `1px solid ${C.line}` }}>
          {tiles.map((t, i) => (
            <div key={t.label} style={{ display: "flex", flexDirection: "column", flex: 1, padding: "18px 20px", borderLeft: i ? `1px solid ${C.line}` : "none" }}>
              <div style={{ display: "flex", fontSize: 12, color: C.dim, letterSpacing: 1 }}>{t.label.toUpperCase()}</div>
              <div style={{ display: "flex", fontSize: 26, fontWeight: 700, marginTop: 6 }}>{t.value}</div>
              <div style={{ display: "flex", marginTop: 4 }}><Delta cur={t.cur} prev={t.prev} goodUp={t.goodUp} /></div>
            </div>
          ))}
        </div>

        <div style={{ display: "flex", flexDirection: "column", marginTop: 28, padding: "0 6px" }}>
          <div style={{ display: "flex", height: 40, alignItems: "center", fontSize: 12, color: C.dim, letterSpacing: 1 }}>
            <div style={{ display: "flex", width: STORE_W, paddingLeft: 12 }}>STORE</div>
            {PNL_COLS.map((c) => <div key={c.label} style={{ display: "flex", justifyContent: "flex-end", width: c.w, paddingRight: 12 }}>{c.label.toUpperCase()}</div>)}
          </div>
          {stores.map((s) => <PnlRow key={s.store} name={s.store} line={s.last} />)}
          {!single && <PnlRow name="Total" line={day} bold />}
          <PnlRow name="Month to date" sub={`1 – ${new Date(r.lastDay + "T00:00:00Z").getUTCDate()} ${new Date(r.lastDay + "T00:00:00Z").toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" })}`} line={mtd} bold />
        </div>
        <div style={{ display: "flex", fontSize: 12, color: C.dim, marginTop: 14 }}>
          Profit = revenue − COGS − ad spend − fees (media buyer + 6% transaction) − refunds · ROAS = (revenue − refunds) ÷ ad spend · COGS % = COGS ÷ revenue · * includes an estimated COGS
        </div>
      </div>
    ),
    { width: PW, height },
  )
}
