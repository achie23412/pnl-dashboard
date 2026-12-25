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

// Anthropic's answer to a key it doesn't accept, in plain words (it came on the page as "401 {"type":"error",…")
export const KEY_REFUSED = "the Claude key was refused (expired or deleted), so the text couldn't be written"
export const isKeyError = (text: string | null | undefined) => /invalid x-api-key|authentication_error/i.test(text || "")
export const plainClaudeError = (text: string) => (isKeyError(text) ? KEY_REFUSED : text)

// Asked before a lot of listings are started (25 Dec 2026: the key expired at 14:00, the full process started at 14:55 and
// all 60 products were picked, sent and failed). null = go. An answer that isn't about the key never stops anything.
export async function claudeKeyProblem(): Promise<string | null> {
  const r = await checkClaudeKey()
  return r === "missing" || r.startsWith("refused")
    ? "Not started: the Claude key doesn't work (expired or deleted), so no listing can be written. Make a new key at console.anthropic.com, put it in Vercel as ANTHROPIC_API_KEY and redeploy, then try again. Nothing was changed."
    : null
}
