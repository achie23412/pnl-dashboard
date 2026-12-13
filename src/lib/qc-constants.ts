// Shared by the Quality Checks page (client) and the 5-sales trigger (server)
export const QC_SALES = 5
export const QC_LOOKBACK_DAYS = 180
export const QC_REPLY_HOURS = 48 // the supplier answers in the product's Slack thread within this time

// What the supplier sends for a best seller (owner, 13 Dec 2026: "use it exact same" as Arthur & Bryan's best-seller check,
// YouTube "How I Turned Claude Into My Dropshipping Assistant", 4:14-5:25): real photos on a mannequin or model, a short
// video of how it looks and moves, the exact size chart + true to size, the material, does our image match, better price.
export const QC_CHECKLIST = [
  "Real photos on a mannequin or model",
  "A short video: how it looks and how it moves",
  "The exact size chart / size table",
  "Is it true to size?",
  "Material: real fabric or a mix? What is it exactly?",
  "Does our product image match the item in real life?",
  "Can you do us a better price?",
  "Refunds and returns: if we get a lot of returns, is it caused by any of the reasons above?",
]
// Lumé (ShipGoods ships Lumé only, owner 13 Dec 2026): the same 8 points for glasses
export const QC_CHECKLIST_GLASSES = [
  "Real photos of the frame worn on a face, front and side",
  "A short video: how it looks and how the hinges open and close",
  "The exact measurements: lens width, bridge, temple length, frame width",
  "Does it fit a normal face, or is it small / wide?",
  "Material: frame (metal, acetate, plastic) and lenses (UV400? polarised?)",
  "Does our product image match the frame in real life (colour, chrome, logo)?",
  "Can you do us a better price?",
  "Refunds and returns: if we get a lot of returns, is it caused by any of the reasons above?",
]
// A reply counts as complete (→ Done) with the 5 required photos (fabric, size chart, on-model, daylight
// colour, packaging) plus either a stitching photo (item 2) or a fabric video (item 3), and a written
// answer to item 8. So: 6+ photos, or 5+ photos and a video.
// Complete = at least 2 real photos and 1 video, plus the written answers (true to size, material, matches our image)
export const QC_MIN_PHOTOS = 2
export function qcComplete(photos: number, videos: number, answered: boolean): boolean {
  return answered && photos >= QC_MIN_PHOTOS && videos >= 1
}
// What's still missing from the supplier's replies (empty when complete)
export function qcMissing(photos: number, videos: number, answered: boolean): string[] {
  return [
    photos < QC_MIN_PHOTOS ? `${QC_MIN_PHOTOS - photos} real photo${QC_MIN_PHOTOS - photos > 1 ? "s" : ""}` : "",
    videos < 1 ? "the short video" : "",
    answered ? "" : "the answers (true to size, material, matches our image)",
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

export type QcProduct = { store: string; product_id: string; title: string; orders: number; orders7?: number; units: number; first_order: string; fifth_order: string | null }

// What the cron and the Slack sync store in cs_product_flags.data for kind "qc"
export type QcData = {
  product_id?: string; orders?: number; units?: number; fifth_order?: string | null; open_at?: string
  slack_channel?: string; slack_ts?: string; requested_at?: string
  replies?: number; last_reply_at?: string | null; last_reply?: string | null; synced_at?: string; done_by?: "slack" | "reply" | "page"
  photos?: number; videos?: number; answered?: boolean; reminders?: number; last_reminder_at?: string
}
