// Two-step confirmation before a price change (Price Suggestions, Price Ladder). For the Google
// stores the second step shows today's feed change room (max 10% of the feed per day, counted on
// GMC Health): target 15% a day, warns past it and stops at the 20% maximum. Client-side only.
const GOOGLE_STORES = ["Susan & Allen", "Carter & Collins", "Walsh & Farley", "Helen Downey"]

export async function confirmTwice(store: string, what: string): Promise<boolean> {
  if (!window.confirm(`${what}\n\nGo ahead?`)) return false
  let feed = ""
  if (GOOGLE_STORES.indexOf(store) >= 0) {
    try {
      const j = await (await fetch("/api/gmc-health?usage=1", { cache: "no-store" })).json()
      const s = (j.stores || []).find((x: { store: string }) => x.store === store) as { limit: number; hard_limit?: number; changed: number } | undefined
      if (s && s.limit) {
        const hard = s.hard_limit || s.limit
        if (s.changed >= hard) {
          window.alert(`${store}: today's Google feed changes reached the 20% maximum (${s.changed}/${hard} products). Never go over 20%: do this tomorrow.`)
          return false
        }
        feed = s.changed >= s.limit
          ? `\n\nGoogle feed ${store}: ${s.changed} products changed today. That's past today's 15% target (${s.limit}); the hard maximum is 20% (${hard}). Only go ahead if it can't wait until tomorrow.`
          : `\n\nGoogle feed ${store}: ${s.changed}/${s.limit} products changed today (target 15%, never over 20% = ${hard}). This one counts too.`
      }
    } catch {
      feed = "\n\n(Couldn't read today's Google feed counter; check GMC Health.)"
    }
  }
  return window.confirm(`Second check: ${what}${feed}\n\nConfirm again to go ahead.`)
}

// Count a confirmed price change of a Google store in the daily feed counter (GMC Health)
export async function logGoogleFeedChange(c: { store: string; product: string; oldValue?: string | number | null; newValue?: string | number | null; reason: string }) {
  if (GOOGLE_STORES.indexOf(c.store) < 0) return
  await fetch("/api/gmc-health", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action: "log", store: c.store, product_id: c.product, title: c.product, kind: "price", old_value: c.oldValue != null ? String(c.oldValue) : null, new_value: c.newValue != null ? String(c.newValue) : null, reason: c.reason }),
  }).catch(() => undefined)
}
