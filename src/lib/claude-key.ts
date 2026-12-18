// Hourly check that the Claude (Anthropic) API key still works (owner, 18 Dec 2026: Anthropic mailed that the key
// "pnl-dashboard" expires on 25 Dec 2026). Listings, size charts, dispute letters and text fixes all use it, and an
// expired key only showed as errors inside those tools. The models list costs nothing (no tokens).
// A refused key (401/403) or a missing one fails the "claude-key" automation, which makes a to-do with the fix;
// a network error or an Anthropic outage records nothing (it isn't the key).
import { recordRun } from "@/lib/cron-health"

export async function checkClaudeKey(): Promise<string> {
  const key = process.env.ANTHROPIC_API_KEY
  if (!key) {
    await recordRun("claude-key", false, "ANTHROPIC_API_KEY is not set in Vercel")
    return "missing"
  }
  try {
    const r = await fetch("https://api.anthropic.com/v1/models?limit=1", {
      headers: { "x-api-key": key, "anthropic-version": "2023-06-01" },
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    })
    if (r.ok) {
      await recordRun("claude-key", true, null)
      return "ok"
    }
    if (r.status === 401 || r.status === 403) {
      const j = (await r.json().catch(() => null)) as { error?: { type?: string; message?: string } } | null
      await recordRun("claude-key", false, `Anthropic refused the key (HTTP ${r.status}${j?.error?.message ? `: ${j.error.message.slice(0, 120)}` : ""}): it expired or was deleted`)
      return `refused ${r.status}`
    }
    return `not checked (HTTP ${r.status})`
  } catch (e) {
    return `not checked (${e instanceof Error ? e.message : String(e)})`
  }
}
