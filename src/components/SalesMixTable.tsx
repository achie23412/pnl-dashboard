"use client"
// Table: what sells in one store, by gender + product type (see src/lib/sales-mix.ts)
import { GENDER_LABEL, type SalesMix } from "@/lib/sales-mix"

const eur = (n: number) => `€${Math.round(n).toLocaleString("en-IE")}`
const pct = (n: number) => `${Math.round(n * 100)}%`

export function SalesMixTable({ mix, days = 30, limit = 12 }: { mix: SalesMix; days?: number; limit?: number }) {
  if (!mix.units) return <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>No sales in {mix.store} in the last {days} days.</div>
  const rows = mix.rows.filter((r) => r.units > 0).slice(0, limit)
  const box = { background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }
  return (
    <div className="rounded-lg p-3 overflow-x-auto" style={box}>
      <div className="text-[10.5px] font-semibold uppercase tracking-wider mb-1" style={{ color: "var(--text-dim)" }}>
        What sells in {mix.store} · last {days} days · {mix.units} units · {eur(mix.revenue)}
      </div>
      <div className="flex flex-wrap gap-2 mb-2 text-[12px]">
        {mix.genders.filter((g) => g.units > 0).map((g) => (
          <span key={g.gender} className="px-2 py-0.5 rounded-md" style={{ background: g.gender === "men" ? "rgba(10,132,255,0.15)" : g.gender === "women" ? "rgba(255,55,95,0.15)" : "rgba(255,255,255,0.06)" }}>
            {GENDER_LABEL[g.gender]}: <b>{pct(g.share)}</b> of units ({g.units}) · {eur(g.revenue)}
          </span>
        ))}
      </div>
      <table className="w-full text-[12px]">
        <thead>
          <tr style={{ color: "var(--text-dim)" }}>
            <th className="text-left font-medium pb-1">Gender</th>
            <th className="text-left font-medium pb-1 px-2">Product type</th>
            <th className="text-right font-medium pb-1 px-2">Units</th>
            <th className="text-right font-medium pb-1 px-2">Share</th>
            <th className="text-right font-medium pb-1 px-2">Revenue</th>
            <th className="text-right font-medium pb-1 px-2">Products sold</th>
            <th className="text-right font-medium pb-1 pl-2">Google ROAS</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.gender}|${r.category}`} style={{ borderTop: "1px solid rgba(255,255,255,0.05)" }}>
              <td className="py-1 pr-2">{GENDER_LABEL[r.gender]}</td>
              <td className="py-1 px-2 font-medium">{r.category}</td>
              <td className="py-1 px-2 text-right font-bold">{r.units}</td>
              <td className="py-1 px-2 text-right" style={{ color: r.share >= 0.1 ? "#30d158" : undefined }}>{pct(r.share)}</td>
              <td className="py-1 px-2 text-right">{eur(r.revenue)}</td>
              <td className="py-1 px-2 text-right">{r.products}</td>
              <td className="py-1 pl-2 text-right">{r.roas != null ? `${r.roas.toFixed(1)}x` : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-1 text-[11px]" style={{ color: "var(--text-dim)" }}>
        Shopify orders of the period. Gender and type are read from the product title (same rules as Product Opportunities). &quot;Unisex / not in title&quot; = the title says neither men nor women.
      </div>
    </div>
  )
}
