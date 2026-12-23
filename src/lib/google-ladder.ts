// Google Price Ladders step again (owner, 18 Dec 2026: "fix it so it does go next step" and "the products that did get
// sales but not in that 28-32 should be moved in the steps and these steps should be done automatically the usual way
// every 7 days"). Before a Google ladder is shown or stepped, its remaining steps are aimed at the 28-32% COGS price
// from the product's real USAdrop price (cogsPrice: nearest 4.95/9.95 in the band), from the live price, in steps of at
// most 10% (evenSteps). Ladders made before (11-15 Dec) often end somewhere else. Then the usual check runs: 7 days on a
// step, orders held → the next step goes to Shopify by itself (cron price-advance, within the 15% feed target).
// - live price already in 28-32%: the ladder is done (completed)
// - no USAdrop price: an unquoted product's ladder to its competitor price (competitor_price_targets) keeps its steps;
//   anything else is held, never stepped on an estimate (owner: USAdrop prices only, never guess)
// - not live (draft or renamed) or live prices not loaded: held, tried again on the next run
// - COGS above 32% steps up and COGS under 28% steps down, whatever the quote date (owner, 18 Dec 2026 evening: "ok do
//   what kevin said"; late: "Yes, cut them too"; Kevin: small steps, "afwachten, niet te snel"). USAdrop is still asked
//   for a lower price in the daily PRICES list. Ladders paused before for a cut stay paused until Product Actions' new
//   card is applied (that cancels them and starts a new ladder).
import { getServiceClient } from "@/lib/supabase"
import { loadRulePrices } from "@/lib/rule-prices"
import { STORE_CURRENCY, fetchLatestEurRatesStrict } from "@/lib/currency"
import { liveCompareAt, normTitle } from "@/lib/compare-at"
import { GOOGLE_STORES } from "@/lib/todo-rules"
import { ladderStepsRounded } from "@/lib/price-ladder-steps"
import { ladderQuote } from "@/lib/price-ladder-check"
import { cogsPrice, cogsPctOf, evenSteps, gridPrice, inCogsBand, onGrid } from "@/lib/sale-cap"
import { liveOf } from "@/lib/product-match"
import { idsByName } from "@/lib/product-match-server"

type LadderRow = { id: number; store: string; product_name: string; steps: number[]; current_step: number; status: string; target_price?: number | null; product_id?: string; renamed?: boolean }
type LiveMap = Map<string, Map<string, { price: number; compareAt: number | null; id?: string }>>
export type GoogleLadderNote = { hold?: string; done?: string; cogs_pct?: number }

const same = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 0.005)

// Updates the given ladders in place (steps, target_price, status) and in the database; returns a note per Google ladder
export async function syncGoogleLadders(ladders: LadderRow[], live?: LiveMap): Promise<Map<number, GoogleLadderNote>> {
  const notes = new Map<number, GoogleLadderNote>()
  const g = ladders.filter((l) => l.status === "active" && GOOGLE_STORES.includes(String(l.store)))
  if (!g.length) return notes
  const sb = getServiceClient()
  const [{ rows, error: pricesError }, fx, liveMap, comp, idsOf] = await Promise.all([
    // USAdrop's quote, also when they billed another price first: the same end price as on Ready for Quotation (owner, 23 Dec 2026)
    loadRulePrices(),
    // Today's ECB rate or null (audit, 20 Dec 2026): never the hard-coded guess, which turned USD quotes into GBP/EUR/AUD
    // COGS and rewrote targets or completed ladders on it
    fetchLatestEurRatesStrict().catch(() => null),
    live ? Promise.resolve(live) : liveCompareAt(g.map((l) => String(l.store))).catch(() => new Map() as LiveMap),
    sb.from("competitor_price_targets").select("store, title"),
    // The ladder's product by its Shopify id, so a rename doesn't stop its steps (audit, 22 Dec 2026)
    idsByName(g.map((l) => ({ store: String(l.store), name: l.product_name }))),
  ])
  const competitor = new Set(((comp.data || []) as { store: string; title: string }[]).map((c) => `${c.store}|${normTitle(c.title || "")}`))
  const perEur = (c: string) => (c === "EUR" ? 1 : (fx as Record<string, number>)[c])
  const now = new Date().toISOString()

  for (const l of g) {
    const store = String(l.store)
    // Not read = held: it looked like "never quoted", and a quoted product went on to its old competitor price (audit, 22 Dec 2026)
    if (pricesError) { notes.set(l.id, { hold: "USAdrop prices could not be read: tried again on the next run" }); continue }
    const storeLive = liveMap.get(store)
    if (!storeLive || !storeLive.size) { notes.set(l.id, { hold: "Live prices could not be read from Shopify: tried again on the next run" }); continue }
    const hit = liveOf(storeLive, idsOf(store, l.product_name).logged, l.product_name)
    if (hit?.id) l.product_id = hit.id
    if (hit?.id && storeLive.get(normTitle(l.product_name))?.id !== hit.id) l.renamed = true
    const row = ladderQuote(rows, store, hit?.id, l.product_name, normTitle)
    const usd = row?.price_usd
    if (!(usd && usd > 0)) {
      if (competitor.has(`${store}|${normTitle(l.product_name)}`)) {
        // Unquoted: its competitor-price ladder goes on to the same end price, the steps still to come on …4.95/…9.95
        // from the live price (owner, 21 Dec 2026: "all products should end on it"; they were +10% to the cent)
        const old = ladderStepsRounded(l.steps)
        const end = old[old.length - 1]
        const at = Math.min(l.current_step || 0, Math.max(old.length - 1, 0))
        if (hit && hit.price > 0 && end > hit.price + 0.005 && at < old.length - 1) {
          const steps = [...old.slice(0, at), hit.price, ...evenSteps(hit.price, end)]
          if (!same(steps, old)) {
            const { error } = await sb.from("price_ladders").update({ steps, updated_at: now }).eq("id", l.id)
            if (!error) l.steps = steps
          }
        }
        continue
      }
      if (comp.error) { notes.set(l.id, { hold: "Competitor prices could not be read: tried again on the next run" }); continue }
      notes.set(l.id, { hold: "No USAdrop price yet: no steps on an estimate. It steps to 28-32% COGS once USAdrop quotes it" })
      continue
    }
    if (!hit || !(hit.price > 0)) { notes.set(l.id, { hold: "Not live in the store (draft or renamed): no step" }); continue }
    const cur = STORE_CURRENCY[store] || "EUR"
    // A USD store needs no rate; any other store holds until the ECB rate is read
    if (cur !== "USD" && !fx) { notes.set(l.id, { hold: "ECB rate not read: no step on a guessed rate. Tried again on the next run" }); continue }
    const cogs = cur === "USD" ? Math.round(usd * 100) / 100 : Math.round(usd * (perEur(cur) / perEur("USD")) * 100) / 100
    const price = hit.price
    // Done only on a price inside 28-32% that ends in …4.95/…9.95 (owner, 21 Dec 2026: "all products should end on it";
    // W&F sweater and C&C trainers were marked done on their €61.11 / £42.38 middle steps on 19 Dec)
    if (inCogsBand(cogs, price) && onGrid(price)) {
      await sb.from("price_ladders").update({ status: "completed", updated_at: now, completed_at: now }).eq("id", l.id).then(() => {}, () => {})
      l.status = "completed"
      notes.set(l.id, { done: `Done: COGS ${cogsPctOf(cogs, price).toFixed(1)}% at the live price, inside 28-32%`, cogs_pct: cogsPctOf(cogs, price) })
      continue
    }
    // Inside 28-32% on another ending: one last step to the nearest …4.95/…9.95 that stays inside
    const target = inCogsBand(cogs, price) ? gridPrice(price, cogs) : cogsPrice(cogs, 0.30)
    const old = ladderStepsRounded(l.steps)
    const at = Math.min(l.current_step || 0, Math.max(old.length - 1, 0))
    const steps = [...old.slice(0, at), price, ...evenSteps(price, target)]
    notes.set(l.id, { cogs_pct: cogsPctOf(cogs, price) })
    if (same(steps, old) && Math.abs(Number(l.target_price) - target) < 0.005 && at === (l.current_step || 0)) continue
    const { error } = await sb.from("price_ladders").update({ steps, target_price: target, current_step: at, updated_at: now }).eq("id", l.id)
    if (error) { notes.set(l.id, { hold: `Could not save the new steps: ${error.message}` }); continue }
    l.steps = steps
    l.target_price = target
    l.current_step = at
  }
  return notes
}
