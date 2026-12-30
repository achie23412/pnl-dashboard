"use client"
// Upload batch planner for Product Opportunities.
// Answers, per Google store: how many products to upload next, and which mix of
// categories / products, using only data the dashboard already has:
//  - capacity: Ascend Drafting SOP (publish 10 per store per day) minus what is already in the pipeline
//  - what may be picked: only top-20 bestsellers of strong competitors (high visits or real growth), from every
//    English-speaking market (lib/competitor-rules.ts; owner, 22 Dec 2026)
//  - demand: those ideas' scores (evidence = the store's visits and growth + the product's place; commercial = timing, gap)
//  - your own results per category (Google ad spend + sales, last 30 days)
//  - coverage: how many live products you already have per category
//  - deadlines: season/event launch-by dates inside the upload window go first
//  - season: the clothing type's season this month (Seasons page, same rule): in season → more, off-season → fewer
//  - what sells: units sold per gender + product type in this store (src/lib/sales-mix.ts) → more of what
//    sells hard, and inside a type the gender that sells goes first (Kevin, 15 Dec 2026)
import { storeLabel } from "@/lib/constants"
import { useEffect, useState } from "react"
import { PillSelect } from "@/components/PillSelect"
import { tokenize, detectCategory, signature, catalogueMatch, type OppStatus } from "@/lib/opportunity-engine"
import { seasonWeight, STATUS_LABEL, type CategorySeason } from "@/lib/season-keywords"
import { salesMix, exactType, productGender, GENDER_LABEL, type SalesMix, type MixGender } from "@/lib/sales-mix"
import { SalesMixTable } from "@/components/SalesMixTable"
import { seasonFit, unclearSet, type SearchKind, type SeasonDates } from "@/lib/launch-fit"
import { scheduleFor } from "@/lib/season-schedule"
import { loadSeason, NO_SEASON_DATA } from "@/lib/season-hold"
import { Section } from "@/components/Section"
import { Button, Notice } from "@/components/ui"
import { completeSales } from "@/lib/sales-complete"
import { alreadyListed } from "@/lib/already-listed"
import { inEnglish, isFashion, isStrongPick, pickLine, pickRank } from "@/lib/competitor-rules"

export type PlannerOpp = {
  id: number
  title: string
  category: string | null
  gender: string | null
  status: OppStatus
  priority: "high" | "medium" | "low" | null
  priority_reason?: string | null // "Bestseller #3 at …": which strong competitor it comes from
  evidence_score: number | null
  commercial_score: number | null
  competitor_count: number
  launch_by: string | null
  event_label: string | null
  markets: string[]
  target_store: string | null
  catalogue_match: string | null
  source_url?: string | null
  first_source_url?: string | null
}

export const PLANNER_STORES: Record<string, string[]> = {
  "Walsh & Farley": ["IE"],
  "Carter & Collins": ["UK", "GB"],
  "Susan & Allen": ["US"],
  "Helen Downey": ["AU"],
}
export const PUBLISH_PER_DAY = 10 // Ascend Drafting SOP
export const PIPELINE: OppStatus[] = ["approved", "queued", "importing", "imported", "adapting", "ready_for_review", "ready_to_publish"]
const TARGET_ROAS = 2.5 // OAK Google Ads SOP
const LOSS_SPEND = 100 // EUR in 30 days

type CatPlan = {
  category: string
  gender?: MixGender // set when the batch is split by gender first
  slots: number
  candidates: number
  urgent: number
  demand: number
  ownSpend: number
  ownRevenue: number
  ownRoas: number | null
  live: number
  soldShare: number // share of the store's units sold (last 30 days), 0 = under 3 units
  season: CategorySeason | null
  cap: number
  why: string[]
}

type Plan = {
  store: string
  days: number
  capacity: number
  pipeline: number
  available: number
  amount: number
  cats: CatPlan[]
  picks: PlannerOpp[]
  notes: string[]
  mix: SalesMix
}

const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })
// The publishing days: from start, the first n days whose weekday is ticked
export function publishDates(start: string, n: number, weekdays: number[]): string[] {
  const out: string[] = []
  for (let i = 0; out.length < n && i < 400; i++) {
    const d = addDays(start, i)
    if (weekdays.includes(new Date(`${d}T12:00:00Z`).getUTCDay())) out.push(d)
  }
  return out
}
// Spread the picks over the days, max PUBLISH_PER_DAY each. Products already approved but not live fill the first
// days; season deadlines go first (earliest first); the rest take turns by type so each day is a mix.
export function spreadOver(picks: PlannerOpp[], dates: string[], pipeline: number) {
  const days = dates.map((date) => ({ date, pipeline: 0, items: [] as PlannerOpp[] }))
  let p = pipeline
  for (const d of days) { const t = Math.min(PUBLISH_PER_DAY, p); d.pipeline = t; p -= t }
  // Owner, 16 Dec 2026: a season deadline that has already passed goes LAST, not first
  const first = dates[0] || ""
  const dl = picks.filter((o) => o.launch_by && o.launch_by >= first).sort((x, y) => String(x.launch_by).localeCompare(String(y.launch_by)))
  const passed = picks.filter((o) => o.launch_by && o.launch_by < first).sort((x, y) => String(y.launch_by).localeCompare(String(x.launch_by)))
  const rest = picks.filter((o) => !o.launch_by)
  const byCat = new Map<string, PlannerOpp[]>()
  for (const o of rest) { const k = o.category || "Other"; byCat.set(k, [...(byCat.get(k) || []), o]) }
  const turns: PlannerOpp[] = []
  while (Array.from(byCat.values()).some((l) => l.length)) for (const l of Array.from(byCat.values())) if (l.length) turns.push(l.shift()!)
  let i = 0
  for (const o of [...dl, ...turns, ...passed]) {
    while (i < days.length && days[i].pipeline + days[i].items.length >= PUBLISH_PER_DAY) i++
    if (i >= days.length) break
    days[i].items.push(o)
  }
  return { days: days.filter((d) => d.items.length || d.pipeline) }
}
const addDays = (d: string, n: number) => new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10)
const eur = (n: number) => `€${Math.round(n).toLocaleString("en-IE")}`

export function UploadPlanner({ opps, onApply, initialStore, focusCategory }: { opps: PlannerOpp[]; onApply: (ids: number[], store: string, picks?: PlannerOpp[]) => void; initialStore?: string | null; focusCategory?: string | null }) {
  const [open, setOpen] = useState(false)
  const [store, setStore] = useState("Walsh & Farley")
  // Deep link from Seasons: ?plan=<store> opens the planner for that store
  useEffect(() => { if (initialStore && PLANNER_STORES[initialStore]) { setStore(initialStore); setOpen(true) } }, [initialStore])
  const [days, setDays] = useState(7)
  // Owner, 16 Dec 2026: "make me choose the days myself and you then spread it over when what goes live".
  // days = how many publishing days; only the ticked weekdays count; start = the first day
  const weekdays = [0, 1, 2, 3, 4, 5, 6]
  const [start] = useState(() => new Date().toISOString().slice(0, 10))
  const [saved, setSaved] = useState<string | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [busy, setBusy] = useState(false)
  const [busyText, setBusyText] = useState("")
  const [err, setErr] = useState<string | null>(null)

  const build = async () => {
    setBusy(true)
    setBusyText("Reading your data… (~20s)")
    setErr(null)
    try {
      const dates = publishDates(start, days, weekdays)
      const p = await pickChecked({ opps, store, days, windowEnd: dates[dates.length - 1], onStep: setBusyText })
      setPlan(p)
      setSaved(null)
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    }
    setBusy(false)
  }

  const box = { background: "rgba(255,255,255,0.03)", border: "1px solid rgba(255,255,255,0.06)" }

  return (
    <div className="glass rounded-2xl mb-4" style={{ padding: "14px var(--space-card)" }}>
      <button onClick={() => setOpen(!open)} className="w-full flex items-center justify-between text-left" aria-expanded={open}>
        <div>
          <div className="text-[14px] font-medium" style={{ color: "var(--text)" }}>Plan the next upload</div>
          <div className="text-[12px]" style={{ color: "var(--text-dim)" }}>
            Picks the bestsellers of validated competitors that fit your sales and the season. Nothing is approved until you click Approve.
          </div>
        </div>
        <span className="text-[12.5px]" style={{ color: "#64b5ff" }}>{open ? "Hide" : "Open"}</span>
      </button>

      {open && (
        <div className="mt-3 text-[12.5px]" style={{ color: "var(--text)" }}>
          <div className="flex flex-wrap items-center gap-2 mb-3">
            <PillSelect label="Store" value={store} onChange={(v) => { setStore(v); setPlan(null) }} options={Object.keys(PLANNER_STORES)} />
            {/* Owner, 16 Dec 2026: "just 2/3/4/10 batches, this is too complicated". 1 batch = 1 day of 10, from today, every day. */}
            <div className="flex items-center gap-1">
              <span style={{ color: "var(--text-dim)" }}>Batches:</span>
              {[1, 2, 3, 4, 5, 7, 10, 14].map((n) => (
                <button type="button" className="chip" aria-pressed={days === n} key={n} onClick={() => { setDays(n); setPlan(null) }}>
                  {n}
                </button>
              ))}
              <span className="text-[11.5px]" style={{ color: "var(--text-dim)" }} title="One batch a day from today">× {PUBLISH_PER_DAY} a day</span>
            </div>
            <Button size="sm" variant="primary" onClick={build} disabled={busy}>
              {busy ? busyText || "Reading your data… (~20s)" : "Build batch"}
            </Button>
          </div>
          {err && <div className="mt-3"><Notice tone="error">{err}</Notice></div>}

          {plan && (
            <>
              <div className="grid gap-2 md:grid-cols-4 mb-3">
                {[
                  { l: "Upload now", v: String(plan.amount), s: `products for ${plan.store}` },
                  { l: "Capacity", v: String(plan.capacity), s: `${plan.days} × ${PUBLISH_PER_DAY} a day` },
                  { l: "Already in progress", v: String(plan.pipeline), s: "approved, not live yet" },
                  { l: "Good candidates", v: String(plan.available), s: "not in the store yet" },
                ].map((k) => (
                  <div key={k.l} className="rounded-lg p-3" style={box}>
                    <div className="text-[10.5px] uppercase tracking-wider" style={{ color: "var(--text-dim)" }}>{k.l}</div>
                    <div className="text-[18px] font-bold">{k.v}</div>
                    <div className="text-[10.5px]" style={{ color: "var(--text-dim)" }}>{k.s}</div>
                  </div>
                ))}
              </div>

              <SalesMixTable mix={plan.mix} />

              {plan.cats.length > 0 && (
                <Section title="Upload per type" sub="Hover a type to see why it got this many" moreLabel="Why these numbers"
                  more={<>
                    {plan.cats.filter((c) => c.slots > 0).map((c) => (
                      <div key={`why|${c.category}|${c.gender || ""}`}><b style={{ color: "var(--text-muted)" }}>{c.category}{c.gender && c.gender !== "unknown" ? ` (${GENDER_LABEL[c.gender].toLowerCase()})` : ""}:</b> {c.why.join(" · ")}</div>
                    ))}
                    {plan.cats.some((c) => c.slots === 0) && <div>Not picked this time (weaker demand or results): {plan.cats.filter((c) => c.slots === 0).map((c) => `${c.category} (${c.candidates})`).join(", ")}</div>}
                    {plan.notes.map((n, i) => <div key={`note${i}`}>{n}</div>)}
                    <div>Sales per product: Shopify orders, last 30 days. Ad spend: Google Ads per product. Rules: ROAS 2.5 or more (OAK target) → more. Spend but no sales → fewer. No live products in a category → a few more. First the batch is split men / women like the store&apos;s units (last 30 days); too few candidates of one gender → its places go to the other. Then per gender, slots per type: half competitor demand (with the rules above), half that gender&apos;s own sales (the type&apos;s share of that gender&apos;s units, 3+ units, same season factor). Unisex / unknown only fill what&apos;s left. Category above 30% of the store → fewer. Season (same rule as Seasons): list now ×1.6, push budget ×1.4, at peak ×0.7, off-season ×0.4, phase out ×0.3. Max 40% of the batch per category; 15% target, max 20% for a type that is at peak, phasing out or off-season.</div>
                  </>}>
                  <table className="w-full">
                    <thead>
                      <tr style={{ color: "var(--text-dim)" }}>
                        <th className="text-left font-medium pb-1">Type</th>
                        <th className="text-left font-medium pb-1 px-2">Season</th>
                        <th className="text-right font-medium pb-1 px-2">Upload</th>
                        <th className="text-right font-medium pb-1 px-2">Candidates</th>
                        <th className="text-right font-medium pb-1 px-2">Live now</th>
                        <th className="text-right font-medium pb-1 pl-2">Ad spend → sales (30d)</th>
                      </tr>
                    </thead>
                    <tbody>
                      {plan.cats.filter((c) => c.slots > 0).map((c) => (
                        <tr key={`${c.category}|${c.gender || ""}`} title={c.why.join(" · ")} style={{ borderTop: "1px solid rgba(255,255,255,0.05)" }}>
                          <td className="py-1.5 pr-2 font-medium" style={focusCategory === c.category ? { color: "#64b5ff" } : undefined}>{c.category}{c.gender && c.gender !== "unknown" ? ` (${GENDER_LABEL[c.gender].toLowerCase()})` : ""}</td>
                          <td className="py-1.5 px-2" style={{ color: c.season?.inSeason ? "#30d158" : "var(--text-dim)" }}>{c.season ? STATUS_LABEL[c.season.status] : "—"}</td>
                          <td className="py-1.5 px-2 text-right font-bold" style={{ color: c.slots ? "#30d158" : "var(--text-dim)" }}>{c.slots}</td>
                          <td className="py-1.5 px-2 text-right">{c.candidates}{c.urgent ? <span style={{ color: "#f97316" }}> ({c.urgent} deadline)</span> : ""}</td>
                          <td className="py-1.5 px-2 text-right">{c.live}</td>
                          <td className="py-1.5 pl-2 text-right">{c.ownSpend > 0 ? `${eur(c.ownSpend)} → ${eur(c.ownRevenue)}${c.ownRoas !== null ? ` (${c.ownRoas.toFixed(1)}x)` : ""}` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </Section>
              )}

              {plan.picks.length > 0 && (() => {
                const sched = spreadOver(plan.picks, publishDates(start, days, weekdays), plan.pipeline)
                return (
                  <Section title={`Go-live days (${PUBLISH_PER_DAY} a day max)`}
                    more={<>Upcoming season deadlines go first, then the types take turns so every day is a mix; products whose deadline has already passed go last. Products already approved but not live fill the first days. Nothing goes live by itself: the Product Importer shows each product&apos;s day, and you click Publish.</>}>
                    <table className="w-full">
                      <tbody>
                        {sched.days.map((d) => (
                          <tr key={d.date} style={{ borderTop: "1px solid rgba(255,255,255,0.05)" }}>
                            <td className="py-1.5 pr-3 align-top whitespace-nowrap font-medium">{dayLabel(d.date)}</td>
                            <td className="py-1.5 pr-3 align-top text-right whitespace-nowrap" style={{ color: "var(--text-dim)" }}>{d.items.length + d.pipeline}</td>
                            <td className="py-1.5 align-top" style={{ color: "var(--text-muted)" }}>
                              {d.pipeline > 0 && <span style={{ color: "#facc15" }}>{d.pipeline} already approved, not live yet{d.items.length ? " · " : ""}</span>}
                              {d.items.map((o, i) => (
                                <span key={o.id} title={pickLine(o.priority_reason)}>{i ? " · " : ""}{o.title.split(/\s+[–—-]\s+/)[0].slice(0, 45)}{o.launch_by && o.launch_by < d.date ? <span style={{ color: "#ff453a" }}> (after its season deadline {o.launch_by})</span> : o.launch_by && o.launch_by <= sched.days[sched.days.length - 1].date ? <span style={{ color: "#f97316" }}> (deadline {o.launch_by})</span> : null}</span>
                              ))}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </Section>
                )
              })()}

              {plan.picks.length > 0 ? (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="primary" onClick={async () => {
                    onApply(plan.picks.map((p) => p.id), plan.store, plan.picks)
                    const sched = spreadOver(plan.picks, publishDates(start, days, weekdays), plan.pipeline)
                    const items = sched.days.flatMap((d) => d.items.map((o) => ({ opp_id: o.id, title: o.title, date: d.date })))
                    const r = await fetch("/api/upload-schedule", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ store: plan.store, items }) }).then((x) => x.json()).catch((e) => ({ error: String(e) }))
                    setSaved(r.error ? `Schedule not saved: ${r.error}` : `Saved: ${r.saved} products, ${dayLabel(sched.days[0].date)} to ${dayLabel(sched.days[sched.days.length - 1].date)}.`)
                  }} title="Shows only this batch in the list below, with the store filled in. Untick any you don't want, then click Approve and open Product Importer in the bar above the list.">
                    Select these {plan.picks.length} + save the days
                  </Button>
                  {saved && <span style={{ color: saved.startsWith("Schedule not") ? "#ff453a" : "#30d158" }}>{saved}</span>}
                </div>
              ) : (
                <div style={{ color: "var(--text-dim)" }}>Nothing to upload right now for {plan.store}.</div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}

type CatalogRow = { product_name: string; store: string; ad_spend: number | null; sales_revenue: number; units_sold: number; eur?: { revenue: number; ad_spend: number | null; profit: number | null } | null }
type LiveRow = { store: string; title: string; productType: string }
type JobBrief = { store: string; source_url: string; status: string; title: string | null }
export const normUrl = (u: string | null | undefined) => (u || "").trim().toLowerCase().replace(/[?#].*$/, "").replace(/\/+$/, "").replace(/^https?:\/\/(www\.)?/, "")

// The planner's picks for one store, every pick's product page checked live (owner, 17 Dec 2026: "why did you choose
// these two if they're unavailable"). A product no competitor sells any more is set to Rejected on the server and the
// next best candidate takes its place; repeated until every pick is checked. amount: exactly this many (Refill in the
// Product Importer: "add the rest till we have enough for the batches we wanted"), else the days' capacity.
// shared (owner + Kevin, 18 Dec 2026: "if a product is good for multiple stores list them on multiple if it makes
// sense"; Kevin: "why list 10 other products on Walsh than US, a cardigan is a cardigan"): ideas already picked for
// another store in this run. They may go in this store too, when this store's own plan gives their type and gender a
// place and the store doesn't have the product yet; inside a type they go first. One USAdrop quote then covers every
// store (the quote is per product, with a price per country). checked: links already checked live in this run.
// The store's sales, asked twice when Shopify was too busy for all of them
async function usableSales(store: string) {
  const ask = () => fetch(`/api/product-catalog?store=all`).then((r) => r.json()).catch(() => null).then((d) => completeSales<CatalogRow>(d))
  const first = await ask()
  if (first.loaded && !first.missing.includes(store)) return first
  await new Promise((r) => setTimeout(r, 4000))
  return ask()
}

// listings: /api/listings already read for this run (the Full process reads it once for all stores, not once per store).
// skip: ideas not to pick (the Full process: picked for an earlier store but not sent).
// sent: just sent for this store in this run, no listing yet: counts as already in the store.
export async function pickChecked(a: { opps: PlannerOpp[]; store: string; days: number; windowEnd?: string; amount?: number; onStep?: (t: string) => void; shared?: Map<number, string>; checked?: Set<number>; listings?: unknown; skip?: Set<number>; sent?: { url: string; title: string }[] }): Promise<Plan> {
  const { store, days } = a
  const step = a.onStep || (() => {})
  const to = new Date().toISOString().slice(0, 10)
  // Last 30 days: the catalog's default window, kept warm by the hourly job (was 31 days, a separate ~30 s build)
  const [catRes, liveRes, seasonRes, jobRes, ownRes] = await Promise.all([
    usableSales(store),
    a.listings !== undefined ? Promise.resolve(a.listings as { listings?: LiveRow[] } | null) : fetch(`/api/listings`).then((r) => r.json()).catch(() => null),
    loadSeason(PLANNER_STORES[store][0]),
    // Always (audit, 20 Dec 2026): the first store of a Full process and every Refill were planned without the Product
    // Importer's list, so a product already a Shopify draft there (under another idea or link) was picked again
    fetch(`/api/listing-workflow?brief=1`).then((r) => r.json()).catch(() => null),
    // This store's own top ideas (audit, 20 Dec 2026): the list given holds the top 1,000 of every market together
    fetch(`/api/opportunities?store=${encodeURIComponent(store)}`, { cache: "no-store" }).then((r) => r.json()).catch(() => null),
  ])
  // Without the Product Importer's list, a draft in this store can't be ruled out
  if (!Array.isArray(jobRes?.jobs)) throw new Error("The Product Importer's list didn't load, so it can't be checked which products this store already has. Nothing was picked; try again.")
  // Without the season data, a product whose season is over can't be told apart (owner, 30 Dec 2026)
  if (!seasonRes) throw new Error("The season data didn't load, so it can't be checked what is in season. Nothing was picked; try again in a minute.")
  if (!seasonRes.kinds.length) throw new Error(`Nothing was picked: ${NO_SEASON_DATA}.`)
  const have = new Set(a.opps.map((o) => o.id))
  const opps = [...a.opps, ...(Array.isArray(ownRes?.opportunities) ? (ownRes.opportunities as PlannerOpp[]).filter((o) => !have.has(o.id) && !a.skip?.has(o.id)) : [])]
  const base = { store, days, today: to, windowEnd: a.windowEnd || to, amount: a.amount, catalog: catRes.products, salesMissing: !catRes.loaded || catRes.missing.includes(store), live: liveRes?.listings || [], seasons: seasonRes.categories, kinds: seasonRes.kinds, dates: scheduleFor(PLANNER_STORES[store][0]) as SeasonDates, shared: a.shared, jobs: [...(jobRes.jobs as JobBrief[]), ...(a.sent || []).map((x) => ({ store, source_url: x.url, status: "working", title: x.title }))] }
  const gone = new Map<number, string>()
  const ok = new Set<number>(a.checked || [])
  let unclear = 0
  let p = makePlan({ opps, ...base })
  for (let round = 0; round < 6; round++) {
    const ids = p.picks.filter((o) => !ok.has(o.id)).map((o) => o.id)
    if (!ids.length) break
    step(`Checking ${ids.length} product link${ids.length === 1 ? "" : "s"} at the competitors…`)
    const r = await fetch("/api/opportunities/check-links", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ids }) }).then((x) => x.json()).catch((e) => ({ error: String(e) }))
    if (!Array.isArray(r.results)) throw new Error(`The product links couldn't be checked: ${r.error || "no answer"}. Nothing was picked; try again.`)
    let dead = 0
    for (const c of r.results as { id: number; title: string; state: string }[]) {
      if (c.state === "gone") { gone.set(c.id, c.title); dead++ } else { ok.add(c.id); if (c.state === "unknown") unclear++ }
    }
    if (!dead) break
    p = makePlan({ opps: opps.filter((o) => !gone.has(o.id)), ...base })
  }
  const unchecked = p.picks.filter((o) => !ok.has(o.id)).length
  if (unchecked) throw new Error(`${unchecked} picked products couldn't be checked at the competitor. Nothing was picked; try again.`)
  if (gone.size) p.notes.unshift(`Left out ${gone.size} product${gone.size === 1 ? "" : "s"} no competitor sells any more (every product link is offline, checked just now; set to Rejected): ${Array.from(gone.values()).map((t) => t.slice(0, 40)).join(" · ")}.`)
  if (p.picks.length) p.notes.unshift(`Every product below was checked at the competitor just now: the page is there.${unclear ? ` ${unclear} store${unclear === 1 ? "" : "s"} didn't answer clearly; the Product Importer checks those again and reads the product from another competitor if needed.` : ""}`)
  return p
}

// Is this product in season in this store on that day? hold = its own season says no; far = a bestseller from the other
// half of the world that isn't searched for here now
const SOUTH = "Helen Downey"
const isSouth = (m: string) => m === "AU" || m === "NZ"
export function seasonHere(o: { title: string; markets: string[] | null }, a: { store: string; kinds: SearchKind[]; dates: SeasonDates; day: string }) {
  const fit = seasonFit({ title: o.title, kinds: a.kinds, dates: a.dates, today: a.day })
  const m = o.markets || []
  const away = a.store === SOUTH ? !m.some(isSouth) : m.length > 0 && m.every(isSouth)
  return { fit, far: away && !(fit && fit.mult >= 1) }
}

// Sent to the Product Importer before, but no listing was ever written: counted as "coming", never made (owner, 22 Dec
// 2026: "if i press run all get pushed"). The Full process writes them too: only validated bestsellers in season here.
export async function sentBefore(store: string, waiting: { id: number; url: string }[], ideas: PlannerOpp[]): Promise<{ write: { id: number; url: string; title: string }[]; left: number; unread?: boolean }> {
  if (!waiting.length) return { write: [], left: 0 }
  const country = PLANNER_STORES[store][0]
  const s = await loadSeason(country)
  if (!s?.kinds.length) return { write: [], left: waiting.length, unread: true } // season not known: none written
  const by = new Map(ideas.map((o) => [o.id, o]))
  const links = new Set<string>()
  const write = waiting.flatMap((w) => {
    const o = by.get(w.id)
    if (!o || !isStrongPick(o.priority_reason) || unclearSet(o.title) || links.has(normUrl(w.url))) return []
    const { fit, far } = seasonHere(o, { store, kinds: s.kinds, dates: scheduleFor(country) as SeasonDates, day: new Date().toISOString().slice(0, 10) })
    if (fit?.hold || far) return []
    links.add(normUrl(w.url))
    return [{ id: w.id, url: w.url, title: o.title }]
  })
  return { write, left: waiting.length - write.length }
}

// Exported for npm test
export function makePlan(a: { opps: PlannerOpp[]; store: string; days: number; today: string; windowEnd: string; amount?: number; catalog: CatalogRow[]; salesMissing?: boolean; live: LiveRow[]; seasons: CategorySeason[]; kinds: SearchKind[]; dates: SeasonDates; shared?: Map<number, string>; jobs?: JobBrief[] }): Plan {
  const seasonOf = new Map(a.seasons.map((x) => [x.category, x]))
  const notes0: string[] = []
  if (!a.seasons.length) notes0.push("No season data for this market (upload a Keyword Planner file on Seasons). Season timing is not used this time.")
  const { store, days, today } = a
  // A "launch by" date is worked out for the idea's own market: it says nothing on the other side of the world
  const south = (s: string | null) => s === "Helen Downey"
  const opps = a.opps.map((o) => (o.launch_by && south(o.target_store) !== south(store) ? { ...o, launch_by: null, event_label: null } : o))
  const windowEnd = a.windowEnd // the last publishing day you picked
  const notes: string[] = [...notes0]
  const catOf = (title: string, pt = "") => { const t = exactType(title); return t !== "Other" ? t : detectCategory(tokenize(title), pt || null) || "Other" }

  // Capacity vs pipeline
  const capacity = PUBLISH_PER_DAY * days
  const pipeline = opps.filter((o) => o.target_store === store && PIPELINE.includes(o.status)).length

  // Candidates: open, for this store (or unassigned but in its market), not already in the store. Plus the ideas picked
  // for another store in this run (shared) that this store doesn't have yet (same similarity check as Product Ideas,
  // against this store's products in Shopify)
  // This store's products: live (public feed) + every listing in the Product Importer (drafts, being written), by link
  // and by title
  const storeJobs = (a.jobs || []).filter((j) => j.store === store && j.status !== "rejected" && j.status !== "error")
  const jobLinks = new Set(storeJobs.map((j) => normUrl(j.source_url)))
  const inStore = [
    ...a.live.filter((l) => l.store === store).map((l) => ({ store, shopify_product_id: "", title: l.title, product_type: l.productType || null })),
    ...storeJobs.filter((j) => j.title).map((j) => ({ store, shopify_product_id: "", title: j.title!, product_type: null })),
  ]
  const listed = { links: jobLinks, norm: normUrl, similar: (title: string, category: string | null) => !!catalogueMatch(signature(title), category, inStore, store) }
  const isShared = (o: PlannerOpp) => !!a.shared?.has(o.id)
  const sharedIn = opps.filter((o) => isShared(o) && !!o.category && isFashion(o.category) && !jobLinks.has(normUrl(a.shared!.get(o.id))) && !catalogueMatch(signature(o.title), o.category, inStore, store))
  const fits = [...sharedIn, ...opps.filter((o) =>
    !isShared(o) &&
    (o.status === "new" || o.status === "under_review") &&
    isStrongPick(o.priority_reason) &&
    (o.target_store === store || inEnglish(o.markets)) &&
    // Looks like a product of the store it was first meant for: that says nothing about this one (checked below)
    !(o.catalogue_match || "").startsWith(`${store}:`) &&
    !!o.category && isFashion(o.category) &&
    (o.priority === "high" || o.priority === "medium") &&
    // Not one the store already has as a draft or listing (audit, 22 Dec 2026). Last: it compares with every product.
    !alreadyListed(o, listed),
  )]
  // Each product on its own season, not only its type's (lib/launch-fit.ts, owner, 22 Dec 2026: linen summer trousers were
  // picked in December because trousers sell all year). Judged on the last publishing day; the type comes from the product
  // itself (a dress + jacket set is a dress)
  const outOfSeason: string[] = []
  const unclear: string[] = [] // a set that doesn't say what it is: its season can't be checked
  // A bestseller from the other half of the world is in ITS season (a US wool coat in December for Helen Downey): only
  // when the searches here say this product is in season or sells all year. No search data = not picked.
  let otherSeason = 0
  const seasonOfIdea = new Map<number, number>() // in season ×1.4, starting ×1.6, searches falling ×0.7
  const cands: PlannerOpp[] = []
  for (const o of fits) {
    if (unclearSet(o.title)) { unclear.push(o.title.slice(0, 40)); continue }
    const { fit: f, far } = seasonHere(o, { store, kinds: a.kinds, dates: a.dates, day: windowEnd })
    if (f?.hold) outOfSeason.push(`${o.title.slice(0, 40)} (${f.tag.toLowerCase()})`)
    else if (far) otherSeason++
    else {
      seasonOfIdea.set(o.id, f?.mult ?? 1)
      cands.push({ ...o, category: catOf(o.title) === "Other" ? o.category : catOf(o.title) })
    }
  }
  // One number per product: its score, high priority ×1.5, its own searches this month
  const worth = (o: PlannerOpp) => ((o.commercial_score || 0) / 100) * ((o.evidence_score || 0) / 100) * (o.priority === "high" ? 1.5 : 1) * (seasonOfIdea.get(o.id) ?? 1)
  const noneRead = !opps.some((o) => isStrongPick(o.priority_reason))
  if (noneRead) notes.push("The bestsellers of the validated competitors aren't read yet, so there is nothing to pick. Click Scan all competitors now on Product Ideas; it also runs every morning at 06:30.")
  if (otherSeason) notes.push(`Left out ${otherSeason} bestseller${otherSeason === 1 ? "" : "s"} from the other half of the world: not searched for more here now.`)
  if (outOfSeason.length) notes.push(`Left out ${outOfSeason.length} product${outOfSeason.length === 1 ? "" : "s"} out of season: ${outOfSeason.slice(0, 5).join(" · ")}${outOfSeason.length > 5 ? ` and ${outOfSeason.length - 5} more` : ""}.`)
  if (unclear.length) notes.push(`Left out ${unclear.length} set${unclear.length === 1 ? "" : "s"} with a title that doesn't say what it is, so the season can't be checked: ${unclear.slice(0, 5).join(" · ")}${unclear.length > 5 ? ` and ${unclear.length - 5} more` : ""}.`)
  const available = cands.length
  const amount = a.amount != null ? Math.max(0, Math.min(a.amount, available)) : Math.max(0, Math.min(capacity - pipeline, available))
  if (noneRead) { /* said above, once */ }
  else if (a.amount != null) { if (available < a.amount) notes.push(`Only ${available} strong candidates for ${storeLabel(store)}, ${a.amount} wanted. Only bestsellers of validated competitors count; add more of those to get more.`) }
  else if (pipeline >= capacity) notes.push(`${pipeline} products for ${storeLabel(store)} are approved but not live yet. That fills the next ${days} day${days === 1 ? "" : "s"} at ${PUBLISH_PER_DAY}/day. Finish those first.`)
  if (!noneRead && a.amount == null && available < capacity - pipeline) notes.push(`Only ${available} strong candidates for ${storeLabel(store)}. Only bestsellers of validated competitors count. Add more of those to get more.`)

  // Your own results per category, and per gender + category (last 30 days, EUR)
  const own = new Map<string, { spend: number; revenue: number }>()
  for (const p of a.catalog.filter((p) => p.store === store)) {
    const c = catOf(p.product_name)
    for (const k of [c, `${productGender(p.product_name)}|${c}`]) {
      const o = own.get(k) || { spend: 0, revenue: 0 }
      o.spend += p.eur?.ad_spend ?? p.ad_spend ?? 0
      o.revenue += p.eur?.revenue ?? p.sales_revenue ?? 0
      own.set(k, o)
    }
  }
  if (a.salesMissing) notes.push(`Shopify didn't give all sales of ${storeLabel(store)} just now, so your own results and "what sells" are not used this time. Plan again in a minute to use them.`)
  else if (!a.catalog.some((p) => p.store === store && (p.ad_spend || 0) > 0)) notes.push("No ad data per product came back for this store. So your own results are not used this time.")
  // Live coverage per category
  const liveCount = new Map<string, number>()
  const liveStore = a.live.filter((l) => l.store === store)
  for (const l of liveStore) liveCount.set(catOf(l.title, l.productType), (liveCount.get(catOf(l.title, l.productType)) || 0) + 1)
  const liveTotal = liveStore.length || 1

  // What sells: units per gender + type, and per type over all genders
  const mix = salesMix(a.catalog, store, exactType)
  const mixRow = new Map(mix.rows.map((r) => [`${r.gender}|${r.category}`, r]))
  const typeSold = new Map<string, { units: number; share: number }>()
  for (const r of mix.rows) {
    const t = typeSold.get(r.category) || { units: 0, share: 0 }
    t.units += r.units
    t.share += r.share
    typeSold.set(r.category, t)
  }
  const genderOf = (o: PlannerOpp): MixGender => (o.gender === "men" || o.gender === "women" ? o.gender : "unknown")
  if (a.salesMissing) { /* said above */ }
  else if (!mix.units) notes.push(`No sales in ${storeLabel(store)} in the last 30 days, so "what sells" is not used this time.`)
  else {
    const top = mix.rows.filter((r) => r.units >= 3).slice(0, 3).map((r) => `${GENDER_LABEL[r.gender].toLowerCase()} ${r.category.toLowerCase()} (${Math.round(r.share * 100)}%)`)
    const g = mix.genders.filter((x) => x.gender !== "unknown").map((x) => `${GENDER_LABEL[x.gender]} ${Math.round(x.share * 100)}%`).join(" · ")
    notes.push(`What sells in ${storeLabel(store)} (units, last 30 days): ${g || "gender not in titles"}${top.length ? `. Top: ${top.join(", ")}` : ""}. The batch is first split between men and women like these sales; then each gender's places go over its types (half competitor demand, half that gender's own sales).`)
  }

  // One run: share `amount` places over the product types of `pool`. g = one gender (owner, 16 Dec 2026: the batch is
  // split men / women like the store's sales FIRST, then each gender's places go over its types), or null = all genders.
  const runPool = (pool: PlannerOpp[], amount: number, g: MixGender | null) => {
  const gUnits = g ? mix.genders.find((x) => x.gender === g)?.units || 0 : 0
  const byCat = new Map<string, PlannerOpp[]>()
  for (const o of pool) byCat.set(o.category!, [...(byCat.get(o.category!) || []), o])
  const cats: CatPlan[] = []
  byCat.forEach((list, category) => {
    const demand = list.reduce((s, o) => s + ((o.commercial_score || 0) / 100) * ((o.evidence_score || 0) / 100) * (o.priority === "high" ? 1.5 : 1), 0)
    // This gender's own results when it has enough spend, else the type's
    const og = g ? own.get(`${g}|${category}`) : undefined
    const ow = (og && og.spend >= 20 ? og : own.get(category)) || { spend: 0, revenue: 0 }
    const roas = ow.spend > 0 ? ow.revenue / ow.spend : null
    const live = liveCount.get(category) || 0
    const why: string[] = []
    let mult = 1
    if (ow.spend >= 20) {
      if (roas !== null && roas >= TARGET_ROAS) { mult *= 1.4; why.push(`your ROAS ${roas.toFixed(1)}x ≥ ${TARGET_ROAS} target → more`) }
      else if (ow.revenue === 0) { mult *= 0.4; why.push(`${eur(ow.spend)} spent, no sales → fewer`) }
      else if (roas !== null && roas < 1.8) { mult *= 0.5; why.push(`your ROAS ${roas.toFixed(1)}x below 1.8 → fewer`) }
      else why.push(`your ROAS ${roas?.toFixed(1)}x, ok`)
    } else why.push("not enough of your own data yet")
    // what sells: for one gender, this type's share of THAT gender's units (e.g. men trousers 54 of 245 men units)
    const gRow = g ? mixRow.get(`${g}|${category}`) : null
    const sold = g ? (gRow ? { units: gRow.units, share: gUnits ? gRow.units / gUnits : 0 } : undefined) : typeSold.get(category)
    const soldShare = sold && sold.units >= 3 ? sold.share : 0
    if (soldShare > 0) why.push(`sells: ${sold!.units} units (${Math.round(soldShare * 100)}% of ${g ? `${GENDER_LABEL[g].toLowerCase()}'s units` : "the store"})`)
    const sea = seasonOf.get(category)
    const sw = seasonWeight(sea)
    if (a.seasons.length) { mult *= sw.mult; why.push(sw.why) }
    if (live === 0) { mult *= 1.2; why.push("none live yet → a few more") }
    else if (live / liveTotal >= 0.3) { mult *= 0.8; why.push(`already ${Math.round((live / liveTotal) * 100)}% of the store → fewer`) }
    const urgent = list.filter((o) => o.launch_by && o.launch_by >= today && o.launch_by <= windowEnd).length
    if (urgent) why.push(`${urgent} with a launch deadline in this period`)
    const comp = list.reduce((s, o) => s + o.competitor_count, 0)
    why.unshift(`${comp} competitor listings`)
    cats.push({ category, gender: g || undefined, slots: 0, candidates: list.length, urgent, soldShare, demand: demand * mult, ownSpend: ow.spend, ownRevenue: ow.revenue, ownRoas: roas, live, season: sea || null, cap: 0, why })
  })

  // Allocate slots by weight (largest remainder), max 40% per category; deadline items first inside each type
  // Max 40% of the batch per type. A type that is late or out of season (at peak, phase out,
  // off-season) gets at most 15%: listing it now means it shows up when searches are going down.
  const cap = Math.max(2, Math.ceil(amount * 0.4))
  const lateCap = Math.max(1, Math.ceil(amount * 0.1))
  for (const c of cats) {
    const late = !!c.season && !c.season.inSeason && c.season.status !== "evergreen"
    c.cap = late ? lateCap : cap
    if (late) c.why.push(`max ${lateCap} (late in the season)`)
    // A type this store clearly loses money on: at most 10% of the batch, also when it sells a lot (half the weight is
    // units sold, which says nothing about profit). Under LOSS_SPEND is too little to call it (our own number)
    if (c.ownSpend >= LOSS_SPEND && c.ownRoas !== null && c.ownRoas < 1.8) { c.cap = Math.min(c.cap, lateCap); c.why.push(`max ${lateCap} (loses money here)`) }
  }
  // Slots per type follow demand × your results × what sells × season. Deadline items no longer get
  // a slot up front (that used the whole batch on seasonal types and left the best sellers out,
  // 15 Dec 2026); inside each type they still go first.
  let left = amount
  // Weight = half competitor demand (with your ROAS, season and coverage rules), half your own sales:
  // a type's share of the store's units, with the same season factor. A big pool of ideas no longer
  // outweighs the type that sells most (Kevin, 15 Dec 2026). No sales yet in this store → demand only.
  const dSum = cats.reduce((n, c) => n + c.demand, 0) || 1
  const sSum = cats.reduce((n, c) => n + c.soldShare * (a.seasons.length ? seasonWeight(c.season || undefined).mult : 1), 0)
  for (const c of cats) {
    const dShare = c.demand / dSum
    const sShare = sSum > 0 ? (c.soldShare * (a.seasons.length ? seasonWeight(c.season || undefined).mult : 1)) / sSum : 0
    c.demand = sSum > 0 ? 0.5 * dShare + 0.5 * sShare : dShare
  }
  const totalW = cats.reduce((s, c) => s + c.demand, 0) || 1
  const base = cats.map((c) => ({ c, exact: (amount * c.demand) / totalW }))
  for (const b of base) {
    const add = Math.max(0, Math.min(Math.floor(b.exact) - b.c.slots, b.c.candidates - b.c.slots, b.c.cap - b.c.slots, left))
    b.c.slots += add
    left -= add
  }
  base.sort((x, y) => (y.exact % 1) - (x.exact % 1) || y.c.demand - x.c.demand)
  while (left > 0) {
    // fill the rest: in-season and evergreen types first, then the others up to their cap
    const next = base.find((b) => b.c.slots < b.c.candidates && b.c.slots < b.c.cap && b.c.cap === cap)
      || base.find((b) => b.c.slots < b.c.candidates && b.c.slots < b.c.cap)
      || base.find((b) => b.c.slots < b.c.candidates && b.c.cap === cap)
    if (!next) break
    next.c.slots++
    left--
  }

  // Pick the best products inside each category
  const picks: PlannerOpp[] = []
  for (const c of cats) {
    const ranked = (byCat.get(c.category) || []).slice().sort((x, y) => {
      // upcoming deadline in this period first, then the rest, then deadlines that have already passed
      const rk = (o: PlannerOpp) => (!o.launch_by ? 1 : o.launch_by < today ? 2 : o.launch_by <= windowEnd ? 0 : 1)
      const ux = rk(x)
      const uy = rk(y)
      return ux - uy
        || (isShared(y) ? 1 : 0) - (isShared(x) ? 1 : 0) // already picked for another store: one quote for both
        || worth(y) - worth(x)
        || (pickRank(x.priority_reason) ?? 99) - (pickRank(y.priority_reason) ?? 99)
        || y.competitor_count - x.competitor_count
    })
    // Split the type's slots between men / women / unisex like the store's own sales of that type
    // (e.g. W&F coats: men 30 units, women 23 → about 57% men). No sales of the type (under 3
    // units) → best candidates first, as before. A gender without candidates leaves its slots to the others.
    const genders: MixGender[] = ["men", "women", "unknown"]
    const sold = Object.fromEntries(genders.map((g) => [g, mixRow.get(`${g}|${c.category}`)?.units || 0])) as Record<MixGender, number>
    const soldTotal = sold.men + sold.women + sold.unknown
    if (g || soldTotal < 3) { picks.push(...ranked.slice(0, c.slots)); continue }
    const queues = Object.fromEntries(genders.map((g) => [g, ranked.filter((o) => genderOf(o) === g)])) as Record<MixGender, PlannerOpp[]>
    const taken: Record<MixGender, number> = { men: 0, women: 0, unknown: 0 }
    for (let k = 0; k < c.slots; k++) {
      let best: MixGender | null = null
      let bestGap = -Infinity
      for (const g of genders) {
        if (!queues[g].length) continue
        const gap = (sold[g] / soldTotal) * (k + 1) - taken[g]
        if (gap > bestGap) { bestGap = gap; best = g }
      }
      if (!best) break
      picks.push(queues[best].shift()!)
      taken[best]++
    }
    const split = genders.filter((g) => taken[g]).map((g) => `${taken[g]} ${GENDER_LABEL[g].toLowerCase()}`).join(" / ")
    if (split) c.why.push(`split like your sales: ${split}`)
  }
  return { cats, picks }
  }

  // Owner, 16 Dec 2026: split the whole batch men / women like the store's own sales first (W&F: 76% men), then the
  // types inside each gender. Too few candidates of one gender → its places go to the other, and the plan says so.
  // Unisex / unknown candidates only fill what's left. No gendered sales yet → one pool, as before.
  const menU = mix.genders.find((x) => x.gender === "men")?.units || 0
  const womenU = mix.genders.find((x) => x.gender === "women")?.units || 0
  const cats: CatPlan[] = []
  const picks: PlannerOpp[] = []
  if (menU + womenU >= 3) {
    const pools = { men: cands.filter((o) => genderOf(o) === "men"), women: cands.filter((o) => genderOf(o) === "women"), unknown: cands.filter((o) => genderOf(o) === "unknown") }
    const menTarget = Math.round((amount * menU) / (menU + womenU))
    let m = Math.min(menTarget, pools.men.length)
    const w = Math.min(amount - m, pools.women.length)
    m = Math.min(pools.men.length, amount - w)
    for (const [g, n] of [["men", m], ["women", w]] as [MixGender, number][]) {
      if (!n) continue
      const r = runPool(pools[g], n, g)
      cats.push(...r.cats); picks.push(...r.picks)
    }
    const short = amount - picks.length
    if (short > 0) {
      const taken = new Set(picks.map((p) => p.id))
      const r = runPool(cands.filter((o) => !taken.has(o.id)), short, null)
      for (const c of r.cats) { const same = cats.find((x) => x.category === c.category && !x.gender); if (same) same.slots += c.slots; else cats.push(c) }
      picks.push(...r.picks)
    }
    const pct = Math.round((menU / (menU + womenU)) * 100)
    notes.push(`Men / women: your sales are ${pct}% men, so the target is ${menTarget} men · ${amount - menTarget} women. Picked ${picks.filter((p) => genderOf(p) === "men").length} men · ${picks.filter((p) => genderOf(p) === "women").length} women · ${picks.filter((p) => genderOf(p) === "unknown").length} unisex/unknown.`)
    if (pools.men.length < menTarget) notes.push(`Only ${pools.men.length} strong men's candidates for ${menTarget} men's places: the other ${menTarget - pools.men.length} went to women's products. Find more men's competitors (Find Competitors) to fill them next time.`)
    if (pools.women.length < amount - menTarget) notes.push(`Only ${pools.women.length} strong women's candidates for ${amount - menTarget} women's places: the rest went to men's products.`)
  } else {
    const r = runPool(cands, amount, null)
    cats.push(...r.cats); picks.push(...r.picks)
  }
  cats.sort((x, y) => y.slots - x.slots || y.demand - x.demand)

  const women = picks.filter((p) => p.gender === "women").length
  const men = picks.filter((p) => p.gender === "men").length
  const sharedPicks = picks.filter(isShared).length
  if (a.shared?.size) notes.push(`${sharedPicks} of ${picks.length} are products already picked for another store in this run (${sharedIn.length} of ${a.shared.size} fit ${storeLabel(store)}: not in the store yet, and their type has a place here). One USAdrop quote covers them in every store.`)
  if (picks.length) notes.push(`Mix: ${women} women · ${men} men · ${picks.length - women - men} unisex/unknown. ${picks.filter((p) => p.launch_by && p.launch_by >= today && p.launch_by <= windowEnd).length} have a season deadline in this period (they go first inside their type).`)

  return { store, days, capacity, pipeline, available, amount, cats, picks, notes, mix }
}
