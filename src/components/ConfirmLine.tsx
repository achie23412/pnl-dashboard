"use client"
// The question before a button changes something in Shopify or Google Ads, on the page itself: one line, Yes and Cancel.
import { Button } from "@/components/ui"

export function ConfirmLine({ text, yes, go, no }: { text: string; yes: string; go: () => Promise<void>; no: () => void }) {
  return (
    <div className="callout mb-3 flex flex-wrap items-center gap-2 text-[12.5px] whitespace-normal" role="alert">
      <span className="flex-1 min-w-[200px]">{text}</span>
      <Button size="sm" variant="danger" onClick={() => void go()}>{yes}</Button>
      <Button size="sm" onClick={no}>Cancel</Button>
    </div>
  )
}
