// When the red numbers in the menu (USAdrop Issues, Ready for Quotation) are read again after a live event, in ms from
// now; null = not for this event, their own timers still run (audit, 22 Dec 2026).
//   change: something was saved here. A second later, so a batch of saves is one read, and at most one read per 5 s.
//   fresh: newer answers came in for this page. Only right after a read of our own: that read can have been answered
//          from the browser's saved copy (fetch-cache.ts, up to 10 minutes old).
export function badgeWait(reason: string | undefined, now: number, lastRead: number): number | null {
  if (reason === "change") return Math.max(1_000, 5_000 - (now - lastRead))
  if (reason === "fresh" && now - lastRead < 30_000) return 0
  return null
}
