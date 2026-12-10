// Shared date-preset logic (Main Hub, Product Performance).
export function getDateRange(preset: string, customFrom: string, customTo: string): [string, string] {
  const today = new Date()
  // Browser's own calendar day: toISOString() is UTC, which in Amsterdam (UTC+1/+2) turns local
  // midnight into the previous day (this month started on the last day of the previous month).
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`

  switch (preset) {
    case "today":
      return [fmt(today), fmt(today)]
    case "yesterday": {
      const y = new Date(today)
      y.setDate(y.getDate() - 1)
      return [fmt(y), fmt(y)]
    }
    case "last_7d": {
      const d = new Date(today)
      d.setDate(d.getDate() - 6)
      return [fmt(d), fmt(today)]
    }
    case "last_14d": {
      const d = new Date(today)
      d.setDate(d.getDate() - 13)
      return [fmt(d), fmt(today)]
    }
    case "last_30d": {
      const d = new Date(today)
      d.setDate(d.getDate() - 29)
      return [fmt(d), fmt(today)]
    }
    case "last_90d": {
      const d = new Date(today)
      d.setDate(d.getDate() - 89)
      return [fmt(d), fmt(today)]
    }
    case "last_1y": {
      const d = new Date(today)
      d.setDate(d.getDate() - 364)
      return [fmt(d), fmt(today)]
    }
    case "this_month": {
      const d = new Date(today.getFullYear(), today.getMonth(), 1)
      return [fmt(d), fmt(today)]
    }
    case "last_month": {
      const start = new Date(today.getFullYear(), today.getMonth() - 1, 1)
      const end = new Date(today.getFullYear(), today.getMonth(), 0)
      return [fmt(start), fmt(end)]
    }
    case "all_time":
      return ["2020-01-01", fmt(today)]
    case "custom":
      return [customFrom || fmt(today), customTo || fmt(today)]
    default: {
      const d = new Date(today)
      d.setDate(d.getDate() - 29)
      return [fmt(d), fmt(today)]
    }
  }
}
