// Does a competitor run Google ads? (owner, 1 Jan 2027: "confirm all competitors are google advertisers"). Pure, client +
// server. The answer is a line in the store's notes: the daily check (competitor-google-check.ts) writes a line with its
// date; stores added in December have the line that was written when they were added (no date in it).
// Running = ads live now, earlier = had Google ads but none live, none = TrendTrack knows the store and never saw one.
// unknown = never checked, or checked and TrendTrack doesn't know the store: never shown as "no Google ads".
export type GoogleState = "running" | "earlier" | "none" | "unknown"
export type GoogleAds = { state: GoogleState; active: number | null; checked: string | null }
export type GoogleResult = { state: GoogleState; active: number | null }

export const GOOGLE_LABEL: Record<GoogleState, string> = { running: "Running", earlier: "Not now", none: "None", unknown: "Not known yet" }

const DATED = /Google ads: (?:(\d+) active|(none now, had ads before)|(none found)|(not in TrendTrack)) \(checked (\d{4}-\d{2}-\d{2})\)/
export const CHECKED_MARK = "(checked 20" // every dated line has it, no other note does: the check's own database filter

export function googleAdsOf(notes: string | null | undefined): GoogleAds {
  const t = notes || ""
  const d = DATED.exec(t)
  if (d) return { state: d[1] ? "running" : d[2] ? "earlier" : d[3] ? "none" : "unknown", active: d[1] ? Number(d[1]) : d[4] ? null : 0, checked: d[5] }
  const num = (s: string) => Number(s.replace(/[.,]/g, ""))
  const m = /Google ads:\s*(\d[\d.,]*)\s*active\s*\/\s*(\d[\d.,]*)\s*total/i.exec(t)
  if (m) return { state: num(m[1]) > 0 ? "running" : num(m[2]) > 0 ? "earlier" : "none", active: num(m[1]), checked: null }
  if (/No ads found on Google or Meta/i.test(t)) return { state: "none", active: 0, checked: null }
  if (/Google ads running|Google Ads \+ no Meta|Runs Google and Meta|Google Ads Transparency: ~?[1-9]/i.test(t)) return { state: "running", active: null, checked: null }
  return { state: "unknown", active: null, checked: null }
}

// The notes with this check's line in front; an earlier check's line is replaced, everything else stays
export function withGoogleAds(notes: string | null | undefined, r: GoogleResult, day: string): string {
  const say = r.state === "running" ? `${r.active} active` : r.state === "earlier" ? "none now, had ads before" : r.state === "none" ? "none found" : "not in TrendTrack"
  const rest = (notes || "").replace(new RegExp(`${DATED.source}(?: · )?`), "").trim()
  return `Google ads: ${say} (checked ${day})${rest ? ` · ${rest}` : ""}`
}

// Checked once: stores with no answer first, then the ones noted in December as "none" or "not now" (before anyone
// removes a store for it, that has to be true today). Running ones are left as they are. null = nothing to check.
export function checkOrder(notes: string | null | undefined): number | null {
  const g = googleAdsOf(notes)
  return g.checked || g.state === "running" ? null : g.state === "unknown" ? 0 : g.state === "none" ? 1 : 2
}
