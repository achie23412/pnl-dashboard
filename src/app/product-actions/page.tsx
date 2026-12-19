"use client"
// Product Actions: one page for everything that changes a product in the Google stores, all inside the
// same 15% feed limit. Merged from Product Alerts + Drafting System (To do), Product Rules (All products)
// Price Suggestions (Prices) and Product Performance (Numbers). The old addresses forward here with ?tab=.
import { useEffect, useState } from "react"
import { PageGuide } from "@/components/PageGuide"
import { EmbeddedShell } from "@/components/PageShell"
import { FeedLimitBar } from "@/components/FeedLimitBar"
import { AlertsTab } from "@/components/product-actions/AlertsTab"
import { DraftingTab } from "@/components/product-actions/DraftingTab"
import { RulesTab } from "@/components/product-actions/RulesTab"
import { NumbersTab } from "@/components/product-actions/NumbersTab"
import { PricesTab } from "@/components/product-actions/PricesTab"
import { ChangesTab } from "@/components/product-actions/ChangesTab"
import { TrendTab } from "@/components/product-actions/TrendTab"

type Tab = "todo" | "changes" | "products" | "trend" | "prices" | "numbers"
const TABS: { key: Tab; label: string; sub: string }[] = [
  { key: "todo", label: "To do", sub: "Alerts and drafting: what to change today" },
  { key: "changes", label: "Changes made", sub: "Every change that was applied in Shopify, newest first" },
  { key: "products", label: "All products", sub: "Every product with its status" },
  { key: "trend", label: "ROAS trend", sub: "ROAS over 7, 14, 30, 90 days and all-time, with Kevin's read of the trend" },
  { key: "prices", label: "Prices", sub: "Price suggestions: raise, lower or start a price ladder" },
  { key: "numbers", label: "Numbers", sub: "ROAS, breakeven, profit per product" },
]

export default function ProductActionsPage() {
  const [tab, setTab] = useState<Tab>("todo")
  const [draftingOpen, setDraftingOpen] = useState(false)
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("tab")
    if (q === "products" || q === "numbers" || q === "todo" || q === "prices" || q === "changes" || q === "trend") setTab(q)
    if (q === "drafting") { setTab("todo"); setDraftingOpen(true) }
  }, [])
  const pick = (t: Tab) => {
    setTab(t)
    const u = new URL(window.location.href)
    u.searchParams.set("tab", t)
    u.hash = ""
    window.history.replaceState(null, "", u.toString())
  }

  return (
    <div className="page-enter page-pad min-h-screen">
      <div className="text-[12px] font-medium mb-1.5" style={{ color: "var(--text-dim)" }}>Front End → Product Actions</div>
      <h1 className="text-[clamp(26px,2.6vw,40px)] leading-[1.1] font-semibold tracking-[-0.025em] mb-6" style={{ color: "var(--text)" }}>Product Actions</h1>
      <PageGuide />
      <FeedLimitBar force />

      <div className="inline-flex gap-0.5 mb-4 p-[3px] rounded-[10px] overflow-x-auto max-w-full" role="tablist" aria-label="Product Actions tabs"
        style={{ background: "rgba(118,118,128,0.24)", scrollbarWidth: "none" } as React.CSSProperties}>
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} onClick={() => pick(t.key)} title={t.sub}
            className="px-3.5 py-1.5 rounded-[8px] text-[13px] font-medium transition-all shrink-0"
            style={{ background: tab === t.key ? "#636366" : "transparent", boxShadow: tab === t.key ? "0 1px 3px rgba(0,0,0,0.3)" : "none", color: tab === t.key ? "var(--text)" : "var(--text-muted)" }}>
            {t.label}
          </button>
        ))}
      </div>

      <EmbeddedShell.Provider value={true}>
        {tab === "todo" && (
          <>
            <AlertsTab />
            <details open={draftingOpen} onToggle={(e) => setDraftingOpen((e.target as HTMLDetailsElement).open)} className="mt-6 glass rounded-2xl card-pad">
              <summary className="cursor-pointer text-[13.5px] font-semibold" style={{ color: "var(--text)" }}>
                Drafting rules and details per store <span className="font-normal" style={{ color: "var(--text-dim)" }}>(the Ascend rules, spend over 7/14/30 days, CPC)</span>
              </summary>
              {draftingOpen && <div className="mt-4"><DraftingTab /></div>}
            </details>
          </>
        )}
        {tab === "changes" && <ChangesTab />}
        {tab === "products" && <RulesTab />}
        {tab === "trend" && <TrendTab />}
        {tab === "prices" && <PricesTab />}
        {tab === "numbers" && <NumbersTab />}
      </EmbeddedShell.Provider>
    </div>
  )
}
