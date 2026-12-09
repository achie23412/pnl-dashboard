// Shared by the Quality Checks page (client) and the 5-sales trigger (server)
export const QC_SALES = 5
export const QC_LOOKBACK_DAYS = 180
export const QC_STATUSES = [
  { value: "open", label: "To check", tone: "red" as const },
  { value: "requested", label: "Asked supplier", tone: "amber" as const },
  { value: "ok", label: "Checked: OK", tone: "green" as const },
  { value: "problem", label: "Problem found", tone: "red" as const },
  { value: "drafted", label: "Drafted", tone: "grey" as const },
]

export type QcProduct = { store: string; product_id: string; title: string; orders: number; units: number; first_order: string; fifth_order: string | null }

