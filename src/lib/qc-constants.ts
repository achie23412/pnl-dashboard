// Shared by the Quality Checks page (client) and the 5-sales trigger (server)
export const QC_SALES = 5
export const QC_LOOKBACK_DAYS = 180
export const QC_REPLY_HOURS = 48 // the supplier answers in the product's Slack thread within this time

// What the supplier must send in the product's thread (same list as the pinned post in #quality-check)
export const QC_CHECKLIST = [
  "Close-up photo of the fabric",
  "Photo of the stitching and finishing",
  "Short video of how the fabric feels and moves",
  "Size chart with real measurements",
  "On-model photo of the actual stock",
  "Colour photo in daylight",
  "Photo of the packaging as the customer gets it",
  "Would you recommend this product for resale?",
]
// A reply counts as complete (→ Done) with at least this many photos, a video and a written answer.
// Photos: fabric, stitching, size chart, on-model, daylight colour, packaging.
export const QC_MIN_PHOTOS = 6
export const QC_MIN_VIDEOS = 1

export const QC_STATUSES = [
  { value: "open", label: "Needs QC", tone: "red" as const },
  { value: "requested", label: "In Slack: waiting", tone: "amber" as const },
  { value: "ok", label: "Done: OK", tone: "green" as const },
  { value: "problem", label: "Problem found", tone: "red" as const },
  { value: "drafted", label: "Drafted", tone: "grey" as const },
]

// Slack workspace (Lume) and the supplier quality-check channels
export const SLACK_TEAM = "T0CF6LFUYQH"
export const QC_CHANNEL_SHIPGOODS = "C0CQ4GXPDU7" // SHIPGOODS → #quality-check
export const QC_CHANNEL_USADROP = "C0CQYKL8WE5" // USADROP → #usadrop-quality-check (after the supplier switch)

export function slackThreadUrl(channel: string, ts: string): string {
  return `https://app.slack.com/client/${SLACK_TEAM}/${channel}/thread/${channel}-${ts}`
}

export type QcProduct = { store: string; product_id: string; title: string; orders: number; units: number; first_order: string; fifth_order: string | null }

// What the cron and the Slack sync store in cs_product_flags.data for kind "qc"
export type QcData = {
  product_id?: string; orders?: number; units?: number; fifth_order?: string | null; open_at?: string
  slack_channel?: string; slack_ts?: string; requested_at?: string
  replies?: number; last_reply_at?: string | null; last_reply?: string | null; synced_at?: string; done_by?: "slack" | "reply" | "page"
  photos?: number; videos?: number; answered?: boolean
}
