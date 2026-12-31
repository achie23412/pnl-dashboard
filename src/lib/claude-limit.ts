// Every Sonnet call of the dashboard (size charts, the supplier's charts, collections) goes through here, so a lot of work at
// once can't break Claude's limit per minute. 27 Dec 2026: a size chart search for 49 Maeve & Shelby drafts read 24
// competitor pages at a time, up to 10 photos each: 16.8 million tokens in one hour, and Claude refused 179 calls (429). The
// SDK tries twice more within seconds and gives up, so those pages were skipped. Now:
//   - at most AT_ONCE calls run at the same time on one server, the rest wait their turn;
//   - "too many requests" (429), "overloaded" (529), an error at Claude or a lost connection = wait as long as Claude asks
//     (retry-after), then the same call again, and nothing new starts meanwhile;
//   - PATIENCE after its first try it stops with ClaudeBusy, which says the page was NOT read (never "no chart").
// The monthly spend limit is a 429 too, but waiting doesn't help there: it stops at once.
import type Anthropic from "@anthropic-ai/sdk"

export const AT_ONCE = 3
export const PATIENCE = 40_000 // the import that also copies the chart has 120 s in all
const MAX_WAIT = 30_000
const TIMEOUT = 60_000 // a call that hangs gives its place back

export class ClaudeBusy extends Error {
  name = "ClaudeBusy"
}

let running = 0
let pausedUntil = 0
const queue: (() => void)[] = []
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

async function turn() {
  if (running >= AT_ONCE) await new Promise<void>((r) => queue.push(r)) // the one that finishes hands over its place
  else running++
}
function done() {
  const next = queue.shift()
  if (next) next()
  else running--
}

type Refusal = { status?: number; headers?: Record<string, string | null | undefined> | Headers; error?: { error?: { message?: string; details?: { error_code?: string } } }; message?: string }

function header(e: Refusal, name: string): string | null {
  const h = e.headers
  if (!h) return null
  return (typeof (h as Headers).get === "function" ? (h as Headers).get(name) : (h as Record<string, string | null | undefined>)[name]) ?? null
}

// How long to wait before the same call again; null = trying again doesn't help (a wrong request, a refused key, the
// monthly spend limit). tries = how often it was refused before.
export function waitFor(err: unknown, tries: number): number | null {
  const e = err as Refusal
  const lost = e?.status === undefined && /^(Connection error|Request timed out)/i.test(e?.message || "")
  if (!lost && !(e?.status === 429 || (e?.status ?? 0) >= 500)) return null
  if (e.status === 429 && spendLimit(e)) return null
  const asked = Number(header(e, "retry-after"))
  const wait = asked > 0 ? asked * 1000 : 2000 * 2 ** tries
  return Math.min(wait, MAX_WAIT)
}
const spendLimit = (e: Refusal) => e.error?.error?.details?.error_code === "enforced_spend_limit_reached" || /reached your .*usage limits/i.test(e.error?.error?.message || e.message || "")

export async function askSonnet(client: Anthropic, params: Anthropic.MessageCreateParamsNonStreaming, patience = PATIENCE): Promise<Anthropic.Message> {
  await turn()
  try {
    let start = 0
    for (let tries = 0; ; tries++) {
      for (let left = pausedUntil - Date.now(); left > 0; left = pausedUntil - Date.now()) await sleep(left)
      start = start || Date.now()
      try {
        return await client.messages.create(params, { maxRetries: 0, timeout: TIMEOUT })
      } catch (e) {
        const wait = waitFor(e, tries)
        if (wait === null) {
          if ((e as Refusal)?.status === 429) throw new ClaudeBusy("Claude's monthly spend limit is reached: not read. Raise it in the Claude Console")
          throw e
        }
        if (Date.now() - start + wait > patience) throw new ClaudeBusy(`Claude is too busy (${(e as Refusal)?.status ?? "no connection"}): not read, try again in a few minutes`)
        const until = Date.now() + wait + Math.random() * Math.min(1000, wait / 4)
        if ((e as Refusal)?.status === 429) pausedUntil = Math.max(pausedUntil, until)
        await sleep(until - Date.now())
      }
    }
  } finally {
    done()
  }
}
