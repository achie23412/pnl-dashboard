// Real Results: what you typed for a month but didn't save yet, kept in this browser tab per month (audit, 22 Dec 2026:
// picking another month or another page before Save lost it all). Save or "Throw away" clears it.
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">
export type MonthDraft<T> = { at: string; data: T } // at = when it was last typed in

const key = (month: string) => `real-results:draft:${month}`

export function saveDraft<T>(store: Store, month: string, data: T, at: string): void {
  try { store.setItem(key(month), JSON.stringify({ at, data })) } catch { /* no room or no storage: the page still works */ }
}

export function readDraft<T extends { lines: unknown[] }>(store: Store, month: string): MonthDraft<T> | null {
  try {
    const d = JSON.parse(store.getItem(key(month)) || "null") as MonthDraft<T> | null
    return d && d.at && Array.isArray(d.data?.lines) ? d : null
  } catch {
    return null
  }
}

export function clearDraft(store: Store, month: string): void {
  try { store.removeItem(key(month)) } catch { /* nothing kept */ }
}

// The month was saved (on another screen) after this was typed: saving the draft would overwrite that
export const savedAfter = (draftAt: string, savedAt: string | null | undefined): boolean => !!savedAt && Date.parse(savedAt) > Date.parse(draftAt)
