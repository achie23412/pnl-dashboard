// Wait at most this long for one source; a late one counts as failed, so the others can still be saved (audit, 22 Dec
// 2026: one source that hung stopped the whole hourly refresh). No imports: tests load this file directly.
export function withTimeLimit<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error(`no answer within ${Math.round(ms / 1000)} s`)), ms) })
  return Promise.race([p, late]).finally(() => clearTimeout(timer))
}
