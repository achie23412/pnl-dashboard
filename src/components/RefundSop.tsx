"use client"
// CS SOP: how to log a refund, shown folded on the Refunds page. Same text as docs/CS_REFUND_SOP.md.
// Why (coach Kevin, Ascend): every refund needs the EXACT reason so the Refund Report can tie reasons to
// products, and every refund must really be done in Shopify. CS logs; the Owner does every refund in Shopify.
import { useEffect, useState } from "react"

const STEPS: { title: string; lines: string[] }[] = [
  {
    title: "Before you refund",
    lines: [
      "Store credit instead of money? Log it on the Store Credit page, not here.",
      "Defect, damaged, wrong item, wrong size sent, never received or missing item: the customer gets the full remedy (full refund or replacement). No goodwill ladder.",
      "Anything else (changed mind, too small / too big, late, not what they expected): use the goodwill ladder. Stage 1 = 10% refund OR 60% store credit, Stage 2 = 20% OR 80%, Stage 3 = 30% OR 100%. The customer picks one; go up a stage only after they say no. Beyond Stage 3: ask the Owner.",
      "Cancelled before dispatch = full refund, no fees (only if the order hasn't shipped: the dashboard refuses \"Cancelled\" on a shipped order). Within 30 days of delivery = money-back guarantee. No exchanges: return and reorder.",
    ],
  },
  {
    title: "1. Find the order",
    lines: [
      "Pick the store, type the order number (e.g. #1042) and click Find. The dashboard checks the order in Shopify when you save: a wrong order number or store is refused.",
      "Already a refund logged on this order? You get asked if this is a second, extra refund. If not, open the existing row and change that one.",
      "Tick only the product(s) this refund is for, and set the quantity.",
      "Red box about an open bank dispute? Stop. Never refund it; go to Disputes / Chargebacks.",
    ],
  },
  {
    title: "2. What exactly went wrong",
    lines: [
      "Reason: pick the exact problem from the list (QUALITY, SIZING, SHIPPING, FULFILMENT…). Goodwill is NOT a reason: it is how you paid.",
      "\"Other\" only when nothing in the list fits.",
      "Explain the issue in your own words (box under the reason, at least 30 characters): which product (size / colour), what exactly is wrong, the proof, and what you agreed. Good: \"Seam on left sleeve ripped after first wash, photo in ticket. Agreed 20% refund, customer keeps it.\" Bad: \"quality\", \"goodwill\", \"customer not happy\".",
    ],
  },
  {
    title: "3. How much",
    lines: [
      "Refund type: Partial refund, Full refund, or Full refund after return (the item came back first).",
      "Partial: click the percentage (the ladder buttons show up when the ladder applies). The amount fills in from the ticked products; change it only if you agreed another amount.",
      "Tick \"Customer threatens a chargeback, bank dispute or lawyer\" only for a real threat. The Owner then refunds it in full first.",
    ],
  },
  {
    title: "4. Save (the Owner does the refund)",
    lines: [
      "Paste the CommsLayer conversation link, write your name and click Log refund.",
      "Don't refund it in Shopify yourself: the Owner does every refund there. Tell the customer the refund is being processed.",
    ],
  },
  {
    title: "5. Every day: check it went out",
    lines: [
      "Look at the Status column (the dashboard checks Shopify every 10 minutes while the page is open, and every morning).",
      "✓ Refunded · verified / ⏳ Refund pending · verified = Shopify shows the refund (done or still processing). Done.",
      "✗ Not refunded yet or ◐ Partly refunded = the Owner still has to refund (the rest). Still open after a day? Remind the Owner.",
      "Owner refunded it (e.g. via Whop) but it still says not refunded? Click \"✓ I refunded it\". It shows \"verifying\" until Shopify shows the refund, then \"verified\". Still not in Shopify after 3 days = red \"⚠ Not verified\" and a to-do.",
      "Every day: click \"Needs exact reason\" above the list (new refunds only, e.g. ones imported from Shopify), open each row, pick the exact reason and explain the issue.",
    ],
  },
]

export function RefundSop() {
  const [open, setOpen] = useState(false)
  useEffect(() => {
    try { setOpen(localStorage.getItem("refund-sop:open") === "1") } catch { /* private mode */ }
  }, [])
  const toggle = () => {
    setOpen(!open)
    try { localStorage.setItem("refund-sop:open", open ? "0" : "1") } catch { /* private mode */ }
  }
  return (
    <div className="glass rounded-2xl card-pad mb-4">
      <button onClick={toggle} className="w-full flex items-center justify-between text-left">
        <span className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>CS SOP: how to log a refund</span>
        <span className="text-[11.5px]" style={{ color: "#64b5ff" }}>{open ? "Hide" : "Show the steps"}</span>
      </button>
      {open && (
        <div className="grid md:grid-cols-2 gap-x-6 gap-y-3 mt-3">
          {STEPS.map((s) => (
            <div key={s.title}>
              <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>{s.title}</div>
              <ul className="list-disc pl-5 space-y-1 text-[12.5px] leading-snug" style={{ color: "var(--text-muted)" }}>
                {s.lines.map((l, i) => <li key={i}>{l}</li>)}
              </ul>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
