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
import { STATUS_LABEL } from "@/lib/season-keywords"
import { GENDER_LABEL } from "@/lib/sales-mix"
import { SalesMixTable } from "@/components/SalesMixTable"
import { Section } from "@/components/Section"
import { Button, Notice } from "@/components/ui"
import { pickLine } from "@/lib/competitor-rules"
import { PLANNER_STORES, PUBLISH_PER_DAY, eur, pickChecked, publishDates, spreadOver, type Plan, type PlannerOpp } from "@/lib/upload-plan"

const dayLabel = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" })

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
