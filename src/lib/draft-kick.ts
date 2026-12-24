// Start the hourly draft job now, for the prices only: USAdrop just answered, so their new drafts get the quote price at once
// (owner, 24 Dec 2026). It runs on by itself after 3 seconds, like kickPnl; not started = the hourly run does it.
export async function kickDraftPrices(origin: string): Promise<void> {
  await fetch(`${origin}/api/cron/listing-drafts?only=prices`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` }, cache: "no-store", signal: AbortSignal.timeout(3_000) }).catch(() => undefined)
}
