// Small line icons for stat tiles and panel titles (drawn here, no icon package).
// autoIcon() picks one from the tile/panel title, so pages get icons without changes.
const P: Record<string, string> = {
  archive: "M21 8v13H3V8 M1 3h22v5H1z M10 12h4",
  eye: "M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  alert: "M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z M12 9v4 M12 17h.01",
  box: "M21 16V8l-9-5-9 5v8l9 5 9-5z M3.3 7l8.7 5 8.7-5 M12 22V12",
  trend: "M23 6l-9.5 9.5-5-5L1 18 M17 6h6v6",
  trendDown: "M23 18l-9.5-9.5-5 5L1 6 M17 18h6v-6",
  percent: "M19 5L5 19 M6.5 4a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z M17.5 15a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  moneyIn: "M17 7L7 17 M17 17H7V7",
  moneyOut: "M7 17L17 7 M7 7h10v10",
  bank: "M3 21h18 M3 10h18 M5 6l7-3 7 3 M4 10v11 M20 10v11 M8 14v3 M12 14v3 M16 14v3",
  wallet: "M21 12V7H5a2 2 0 0 1 0-4h14v4 M3 5v14a2 2 0 0 0 2 2h16v-5 M18 12a2 2 0 0 0 0 4h4v-4z",
  scale: "M12 3v18 M5 7h14 M5 7l-3 7a3 3 0 0 0 6 0z M19 7l-3 7a3 3 0 0 0 6 0z",
  bag: "M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z M3 6h18 M16 10a4 4 0 0 1-8 0",
  check: "M22 11.08V12a10 10 0 1 1-5.93-9.14 M22 4L12 14.01l-3-3",
  tag: "M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z M7 7h.01",
  zap: "M13 2L3 14h9l-1 8 10-12h-9l1-8z",
  mail: "M4 4h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z M22 6l-10 7L2 6",
  clock: "M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20z M12 6v6l4 2",
  users: "M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2 M9 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8z M23 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75",
  store: "M3 9l1-5h16l1 5 M3 9h18v2a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0z M5 13v8h14v-8",
  truck: "M1 3h15v13H1z M16 8h4l3 3v5h-7z M5.5 16a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z M18.5 16a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z",
  refund: "M3 12a9 9 0 1 0 3-6.7 M3 4v5h5",
  chart: "M18 20V10 M12 20V4 M6 20v-6",
  calendar: "M3 4h18v18H3z M16 2v4 M8 2v4 M3 10h18",
  feed: "M4 11a9 9 0 0 1 9 9 M4 4a16 16 0 0 1 16 16 M5 19h.01",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14z M20 20l-4-4",
  edit: "M17 3a2.83 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5z",
  trash: "M3 6h18 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2 M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6 M10 11v6 M14 11v6",
  open: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6 M15 3h6v6 M10 14L21 3",
  receipt: "M4 2v20l3-2 3 2 3-2 3 2 3-2 3 2V2l-3 2-3-2-3 2-3-2-3 2z M8 9h8 M8 13h6",
}

// Order matters: the first match wins
const RULES: [RegExp, string][] = [
  [/draft/i, "archive"],
  [/review|check|watch/i, "eye"],
  [/critical|alert|error|disapproved|risk|missing|issue/i, "alert"],
  [/money in|revenue|income|paid out|incoming|sales/i, "moneyIn"],
  [/money out|spend|cost|fee|outgoing|cogs|expense/i, "moneyOut"],
  [/refund|return|chargeback|dispute/i, "refund"],
  [/minus|net|profit|result/i, "scale"],
  [/bank|cash|balance|funds|payments? per|payout/i, "bank"],
  [/whop|paypal|processor|wallet|credit/i, "wallet"],
  [/margin|%|rate|cvr|share/i, "percent"],
  [/decrease|down|lower|cheaper/i, "trendDown"],
  [/scal(e|ing)|roas|increase|growth|grower|rising|trend|up\b|raise/i, "trend"],
  [/budget|spend/i, "moneyOut"],
  [/price|suggestion|tag|tier|aov/i, "tag"],
  [/priority|high|urgent/i, "zap"],
  [/done|completed|agreed|fixed|resolved|cleared|won\b|used\b/i, "check"],
  [/keyword|searched|research|covered|tracked/i, "search"],
  [/order|unit|sold/i, "bag"],
  [/inbox|message|mail|ticket|conversation/i, "mail"],
  [/customer|team|people|competitor|online|brand/i, "users"],
  [/store|susan & allen|carter & collins|walsh & farley|helen downey|lum[eé]/i, "store"],
  [/ship|deliver|fulfil|transit/i, "truck"],
  [/day|today|week|month|time|age|hour|waiting|pending|stuck|not used/i, "clock"],
  [/feed|gmc|listing/i, "feed"],
  [/invoice|quote|supplier/i, "receipt"],
  [/calendar|date/i, "calendar"],
  [/live|product|monitored|item|catalog|new/i, "box"],
  [/flow|chart|overview|summary/i, "chart"],
]

export function LineIcon({ name, size = 14 }: { name: string; size?: number }) {
  const d = P[name]
  if (!d) return null
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d={d} />
    </svg>
  )
}

export function autoIconName(text: string): string | null {
  const t = text.replace(/\([^)]*\)/g, "") // "Invoices (30 days)" is about invoices, not about time
  for (const [re, name] of RULES) if (re.test(t)) return name
  return null
}

// Tinted square with an icon in it. color = the tile's number colour (or the accent blue).
export function IconChip({ name, color = "#4da3ff", size = 24 }: { name: string; color?: string; size?: number }) {
  return (
    <span
      className="shrink-0 inline-flex items-center justify-center rounded-[7px]"
      style={{ width: size, height: size, color, background: `color-mix(in srgb, ${color} 16%, transparent)` }}
    >
      <LineIcon name={name} size={Math.round(size * 0.58)} />
    </span>
  )
}
