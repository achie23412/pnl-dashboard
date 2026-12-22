// The lists Product Actions → To do is made of. A list that didn't load is named on the page: an empty one looked like
// "nothing to do" (audit, 22 Dec 2026). Pure, tests/load-parts.test.mjs.
export interface Parts { failed: string[]; last: Map<string, unknown> }

// name = what the page calls it. Failed: the last good answer when there is one (a reload in the background), else `none`.
// 403 = not for this login (e.g. owner only): empty, and nothing to say about it
export async function loadPart<T>(p: Parts, name: string, read: () => Promise<Response>, pick: (json: any) => T, none: T): Promise<T> {
  try {
    const r = await read()
    if (r.status === 403) return none
    const j = await r.json()
    if (!r.ok || !j || j.error) throw new Error(String(j?.error || `HTTP ${r.status}`))
    const v = pick(j)
    p.last.set(name, v)
    return v
  } catch {
    p.failed.push(name)
    return p.last.has(name) ? (p.last.get(name) as T) : none
  }
}

export const notLoaded = (failed: string[]): string[] => failed.length ? [`Not loaded: ${Array.from(new Set(failed)).join(", ")}. Reload to try again.`] : []
