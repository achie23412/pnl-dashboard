// Shared by the Quality Checks page (client) and the 5-sales trigger (server)
export const QC_SALES = 5
export const QC_LOOKBACK_DAYS = 180
export const QC_REPLY_HOURS = 48 // the supplier answers in the product's Slack thread within this time

// What the supplier must send in the product's thread (same list as the pinned post in #quality-check)
export const QC_CHECKLIST = [
  "Close-up photo of the fabric",
  "Photo of the stitching and finishing (or item 3)",
  "Short video of how the fabric feels and moves (or item 2; both only if we ask)",
  "Size chart with real measurements",
  "On-model photo of the actual stock",
  "Colour photo in daylight",
  "Photo of the packaging as the customer gets it",
  "Would you recommend this product for resale?",
]
// A reply counts as complete (→ Done) with the 5 required photos (fabric, size chart, on-model, daylight
// colour, packaging) plus either a stitching photo (item 2) or a fabric video (item 3), and a written
// answer to item 8. So: 6+ photos, or 5+ photos and a video.
export const QC_MIN_PHOTOS = 5
export function qcComplete(photos: number, videos: number, answered: boolean): boolean {
  return answered && (photos >= QC_MIN_PHOTOS + 1 || (photos >= QC_MIN_PHOTOS && videos >= 1))
}
// What's still missing from the supplier's replies (empty when complete)
export function qcMissing(photos: number, videos: number, answered: boolean): string[] {
  return [
    photos < QC_MIN_PHOTOS ? `${QC_MIN_PHOTOS - photos} photo${QC_MIN_PHOTOS - photos > 1 ? "s" : ""}` : "",
    photos <= QC_MIN_PHOTOS && videos < 1 ? "a stitching photo or fabric video" : "",
    answered ? "" : "the answer to question 8",
  ].filter(Boolean)
}

// Reminder in the thread when the checklist isn't complete: first after QC_REPLY_HOURS, then every
// QC_REMIND_EVERY_HOURS, at most QC_MAX_REMINDERS times
export const QC_REMIND_EVERY_HOURS = 24
export const QC_MAX_REMINDERS = 3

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
  photos?: number; videos?: number; answered?: boolean; reminders?: number; last_reminder_at?: string
}
