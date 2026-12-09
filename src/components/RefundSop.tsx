"use client"
// CS SOP: how to log a refund, shown folded on the Refunds page. Same text as docs/CS_REFUND_SOP.md.
// Why (coach Kevin, Ascend): every refund needs the EXACT reason so the Refund Report can tie reasons to
// products, and every refund must really be done in Shopify. CS logs; the Owner does every refund in Shopify.
import { useEffect, useState } from "react"

// Written so anyone can follow it: one action per line, in order.
const STEPS: { title: string; lines: string[] }[] = [
  {
    title: "CS: log the refund (do this every time)",
    lines: [
      "Customer gets store credit, not money? Stop. Go to the Store Credit page instead.",
      "Pick the store.",
      "Type the order number, for example #1042.",
      "Click Find.",
      "You see a red box about a bank dispute? Stop. Don't refund. Go to Disputes.",
      "Tick the product the refund is for.",
      "Pick the reason from the list. Only pick \"Other\" if nothing fits.",
      "Write what happened: which product, what is wrong, the proof, and what you agreed. Example: \"Black blazer size M, seam ripped, photo in ticket, agreed 20%, keeps it.\"",
      "Pick how much (see the box \"How much do they get?\").",
      "Paste the CommsLayer link.",
      "Write your name.",
      "Click Log refund.",
      "Tell the customer: \"Your refund is being processed.\"",
      "Don't refund in Shopify yourself. The Owner does that.",
    ],
  },
  {
    title: "How much do they get?",
    lines: [
      "Broken, damaged, wrong item, wrong size sent, never arrived or missing: full refund (or a new one sent). No steps.",
      "Cancelled before we shipped it: full refund. (The dashboard says no if it already shipped.)",
      "Anything else (changed mind, too big, too small, late): offer step 1 first. Step 1 = 10% back OR 60% store credit. They say no? Step 2 = 20% OR 80%. They say no again? Step 3 = 30% OR 100%. More than that: ask the Owner.",
      "Customer says chargeback, bank or lawyer? Tick the threat box. The Owner refunds it in full first.",
      "Sends it back within 30 days of delivery: full refund. We don't do exchanges: send it back and order again.",
    ],
  },
  {
    title: "Owner: do the refunds (every day)",
    lines: [
      "Click the red tile \"Not refunded in Shopify yet\". You see only the refunds you still have to do.",
      "Open each one and refund it in Shopify.",
      "That's it. The dashboard sees it in Shopify by itself and puts a green ✓.",
      "Refunded somewhere else (for example Whop or PayPal)? Click \"✓ I refunded it\".",
    ],
  },
  {
    title: "What the status means",
    lines: [
      "✓ Refunded · verified = done, Shopify shows it.",
      "⏳ Refund pending · verified = done, the money is on its way.",
      "⏳ Said refunded · verifying = someone clicked \"I refunded it\". Waiting for Shopify.",
      "✗ Not refunded yet = the Owner still has to refund it.",
      "◐ Partly refunded = only part went out. The Owner refunds the rest.",
      "⚠ Not verified = said refunded 3+ days ago, but Shopify still doesn't show it. Check it.",
      "Every day also click \"Needs an exact reason\": fill in the reason for those refunds.",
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
        <span className="text-[14px] font-semibold" style={{ color: "var(--text)" }}>How refunds work (step by step)</span>
        <span className="text-[11.5px]" style={{ color: "#64b5ff" }}>{open ? "Hide" : "Show the steps"}</span>
      </button>
      {open && (
        <div className="grid md:grid-cols-2 gap-x-6 gap-y-3 mt-3">
          {STEPS.map((s) => (
            <div key={s.title}>
              <div className="text-[12.5px] font-semibold mb-1" style={{ color: "var(--text)" }}>{s.title}</div>
              <ol className={`${s.title.startsWith("CS") ? "list-decimal" : "list-disc"} pl-5 space-y-1 text-[12.5px] leading-snug`} style={{ color: "var(--text-muted)" }}>
                {s.lines.map((l, i) => <li key={i}>{l}</li>)}
              </ol>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
