"use client"
// The box to change a typed-in amount on Cashflow. An amount that can't be read keeps the box open and says so: it used to
// close with the old balance still there, without a word (31 Dec 2026)
import { useState } from "react"
import { typedAmount } from "@/lib/typed-amount"

export function AmountInput({ start, className, onSave, onClose }: { start: string; className: string; onSave: (v: number) => Promise<void>; onClose: () => void }) {
  const [val, setVal] = useState(start)
  const [bad, setBad] = useState(false)
  const done = async () => {
    const n = typedAmount(val)
    if (val !== "" && n == null) { setBad(true); return }
    onClose()
    if (n != null) await onSave(n)
  }
  return (
    <span className="inline-flex flex-col">
      <input autoFocus className={`bg-transparent border rounded px-1.5 py-0.5 tabular-nums ${className}`} style={{ borderColor: "rgba(255,255,255,0.15)", color: "var(--text)" }} placeholder="0.00"
        value={val} onChange={(e) => { setVal(e.target.value.replace(/[^0-9.,-]/g, "")); setBad(false) }}
        onBlur={done} onKeyDown={(e) => { if (e.key === "Enter") done(); if (e.key === "Escape") onClose() }} />
      {bad && <span className="text-[10.5px] mt-0.5" style={{ color: "var(--red)" }}>Can&apos;t read this amount</span>}
    </span>
  )
}
