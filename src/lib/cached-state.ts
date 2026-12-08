"use client"
// Tiny browser cache: remember the last answer of a slow request so a page can show it at once,
// then replace it when the fresh answer arrives (no "loads, then loads more").
export function readCache<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}
export function writeCache(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* full or private mode */ }
}
