// Shared by the Quality Checks page (client) and the 5-sales trigger (server)
export const QC_SALES = 5
export const QC_LOOKBACK_DAYS = 180
export const QC_REPLY_HOURS = 48 // the supplier answers in the product's Slack thread within this time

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
}
