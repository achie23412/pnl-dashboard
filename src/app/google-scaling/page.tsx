"use client"
import { Fragment, useEffect, useState } from "react"
import { safeHref } from "@/lib/safe-href"
import { PageShell } from "@/components/PageShell"
import { Panel, Badge, Button, Loading, EmptyState, Notice, TH, TD, ROW_BORDER } from "@/components/ui"
import { FilterBar, PillSelect } from "@/components/PillSelect"
import { More, SelectionBar } from "@/components/Section"
import { ConfirmLine } from "@/components/ConfirmLine"
import { PickBox } from "@/components/motion"
import { ZoomThumb } from "@/components/PhotoZoom"
import type { ScalingData, StoreScaling, ProductRow, Level } from "@/lib/google-scaling"
import { COLOUR_SPEND_EUR } from "@/lib/scaling-marks"
import type { ExcludeAnswer } from "@/lib/google-exclude"
import { useLiveReload } from "@/lib/live"

// The OAK Media × Ascend "Scaling a Google Ads Account" SOP, per Google store. It tells you what to do. Two buttons in the
// Exclude list change something, after your yes (owner, 25 Dec 2026: "exclude/ draft button"): Exclude in Google Ads and
// Draft in Shopify. Every other change you make in Google Ads yourself.

const STEPS = [
  { n: 1, title: "Tracking", text: "WeTracked purchase is the main conversion. Check it with a 99% test order", video: "https://www.loom.com/share/3b1d687d0a47478f876ffec38844941d" },
  { n: 2, title: "Test campaign", text: "Run 2 full days. GMC must stay live", video: "https://www.loom.com/share/78e45e32b16c41f7acdd0828161988dd" },
  { n: 3, title: "PMax", text: "Launch on day 3 · days 1–4: change nothing · CPC above ~$1.50: talk to the coach", video: "https://www.loom.com/share/3b6f80f2eeb44347ba01cf95c4d9b4aa" },
  { n: 4, title: "Scale budget", text: "2–3 days at ROAS 2.5 or more → +20% (small: 50→80→120→180) · ROAS drops 50% → −15%" },
  { n: 5, title: "Exclude", text: "No sizes, only a whole colour with €40 or more ad spend and no sale (coach Kevin)" },
  { n: 6, title: "Re-check", text: "Excluded item back above target → add it back" },
  { n: 7, title: "Winners", text: "From ~€250/day · ROAS 2.2 or more · 14 days · 3+ conversions" },
  { n: 8, title: "Brand search", text: "For Google-only stores, from ~$400/day" },
]

const LEVEL: Record<Level, { tone: "green" | "red" | "amber" | "grey"; label: string }> = {
  do: { tone: "green", label: "Do" },
  warn: { tone: "red", label: "Check" },
  wait: { tone: "amber", label: "Wait" },
  ok: { tone: "grey", label: "OK" },
}

const eur = (n: number | null | undefined, d = 2) => (n == null ? "—" : `€${n.toFixed(d)}`)
const x = (n: number | null | undefined) => (n == null ? "—" : n.toFixed(2))
const roasColor = (r: number | null) => (r == null ? "var(--text-dim)" : r >= 2.5 ? "var(--green)" : r >= 1.8 ? "var(--orange)" : "var(--red)")

function brandPrompt(url: string | null) {
  return `Build a Google Ads Brand Search ad group for: ${url || "[URL]"}

STEP 1 - RESEARCH
Fetch the homepage and the returns/shipping pages. Find: the brand name exactly as written, the target country and language, the current offer (exact discount wording), free shipping (yes/no and where), the exact money-back or return window in days, the product categories, all collections with their URLs, and the URLs of the Contact, Track Your Order and About Us pages. Use only offers and policies stated on the site. Leave out heritage claims ("since...", "X years"), customer counts and testimonials.

STEP 2 - ASK ME BEFORE BUILDING
After the research, ask me which collections to feature in the sitelinks and ad copy, and list the collections you found.
- If the store sells to more than one gender, propose "Shop Men" / "Shop Women" (with their collection URLs) and ask me to confirm or change them.
- If it's a one-gender store, ask which collections perform best or are in season (for example coats and jackets), and propose "Shop [Collection]" options.
Wait for my answer before building. Use my answer for the collection sitelinks and give me the full sitelink  link  and the item types in the ad copy.

STEP 3 - OUTPUT (in the language of the target market, notes in English)

1. Campaign structure
- Campaign: Brand - [Brand]
- Ad group: Brand Terms - Exact/Phrase
- Bidding: Manual CPC
- Location and language
- Final URL (https, matching the site's canonical domain)

2. Keywords (keep it compact)
- Exact match, 3-4 only: the store name, the store name written as one word (or the spaced version, if the brand has a hyphen or space), and the store name + clothing
- Phrase match, 5-6 max: the domain (e.g. "brand.com"), the brand + men's / women's (only if the store sells that gender), and common misspellings (only if real ones exist)

3. Negative keywords
Check the brand name for overlap with unrelated brands, place names, famous people and common first or last names. Add negatives for each overlap, plus jobs/careers/hiring in the local language.

4. Responsive Search Ad
- 15 headlines, 30 characters max each. Headline 1 is the store name, to be pinned to position 1. The rest must not be too similar to each other and cover: the store, the offer, free shipping, the money-back guarantee, and the types of items sold. Do not mention Apple Pay, payment methods or secure checkout.
- 4 descriptions, 90 characters max each, simple and easy to read.
- Count the characters. Nothing over the limit.

5. Sitelinks (5-6 total)
- The standard three: Contact, Track Your Order, About Us (real URLs from the site)
- 2-3 collection sitelinks based on my answer in Step 2 (e.g. "Shop Women", "Shop Men", or "Shop Coats & Jackets"), each linking to the matching collection URL
- Link text 25 characters max. Each sitelink gets two 35-character description lines (optional) taken from the offer or the shipping and return policy.

6. Callouts (4)
Short callouts based on free shipping, the money-back guarantee, the offer and the items.

FORMAT
Plain text keywords with straight quotes (") and square brackets only, no curly quotes, so they paste into Google Ads without errors.`
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false)
  return (
    <Button
      size="sm"
      onClick={() => {
        navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500) }).catch(() => {})
      }}
    >
      {done ? "Copied" : label}
    </Button>
  )
}

type RowTools = {
  picked: Set<string>; pick: (ids: string[], on: boolean) => void
  buttons: (p: ProductRow) => React.ReactNode; under: (p: ProductRow) => React.ReactNode // under = the question or the answer of this row
}

function ProductTable({ rows, conv14 = false, tools }: { rows: ProductRow[]; conv14?: boolean; tools?: RowTools }) {
  const cols = 9 + (conv14 ? 1 : 0) + (tools ? 1 : 0)
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[12.5px] table-tight">
        <thead>
          <tr className="whitespace-nowrap" style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
            <th className={`${TH} text-left`}>
              <span className="inline-flex items-center gap-2.5">
                {tools && <PickBox label="Tick every product in this list" on={rows.every((p) => tools.picked.has(p.itemId))} mixed={rows.some((p) => tools.picked.has(p.itemId))} onChange={(on) => tools.pick(rows.map((p) => p.itemId), on)} />}
                Product · Item ID
              </span>
            </th>
            <th className={`${TH} text-right`}>Spend 30d</th>
            <th className={`${TH} text-right`}>ROAS 30d</th>
            <th className={`${TH} text-right`}>ROAS 14d</th>
            <th className={`${TH} text-right`}>ROAS 7d</th>
            <th className={`${TH} text-right`}>Spend 7d</th>
            <th className={`${TH} text-right`}>CPC</th>
            {conv14 && <th className={`${TH} text-right`}>Conv. 14d</th>}
            <th className={`${TH} text-right`} title="Units sold in Shopify in the last 30 days (whole product, all sizes and colours)">Shopify 30d</th>
            <th className={`${TH} text-left`}>Why</th>
            {tools && <th className={TH} aria-label="Exclude or draft" />}
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => {
            const under = tools?.under(p)
            return (
              <Fragment key={p.itemId}>
                <tr className="row-hover" style={ROW_BORDER}>
                  <td className={TD} style={{ color: "var(--text)" }}>
                    <div className="flex items-center gap-2.5">
                      {tools && <PickBox label={`Tick ${p.title}`} on={tools.picked.has(p.itemId)} onChange={(on) => tools.pick([p.itemId], on)} />}
                      <ZoomThumb images={p.image ? [p.image] : null} title={p.title} size="w-11 h-11" />
                      <div className="min-w-0 w-[170px] sm:w-[250px]">
                        <div className="truncate" title={p.title}>{p.title}</div>
                        {p.colour ? <div className="text-[11.5px] truncate" style={{ color: "var(--text-dim)" }} title={(p.items || []).join("\n")}>{p.colour}, all {plural(p.items?.length || 0, "size")}</div>
                          : <div className="font-mono text-[10.5px] truncate" style={{ color: "var(--text-dim)" }} title={p.itemId}>{p.itemId}</div>}
                      </div>
                    </div>
                  </td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(p.spend30)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: roasColor(p.roas30) }}>{x(p.roas30)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: roasColor(p.roas14) }} title={p.roas14 == null ? "No ad spend in the last 14 days" : `${eur(p.spend14)} spent in the last 14 days`}>{x(p.roas14)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: roasColor(p.roas7) }}>{x(p.roas7)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(p.spend7)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(p.cpc30)}</td>
                  {conv14 && <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{Math.round(p.conv14)}</td>}
                  <td className={`${TD} text-right tabular-nums`} style={{ color: p.shopifyUnits30 === 0 ? "var(--red)" : "var(--text-muted)" }}>{p.shopifyUnits30 ?? "—"}</td>
                  <td className={`${TD} text-[11.5px] min-w-[150px]`} style={{ color: "var(--text-muted)" }}>{p.reason}</td>
                  {tools && <td className={`${TD} text-right whitespace-nowrap`}>{tools.buttons(p)}</td>}
                </tr>
                {under && <tr><td colSpan={cols} style={{ padding: "0 16px" }}>{under}</td></tr>}
              </Fragment>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

const MAX_DRAFTS = 50 // Drafting SOP: at most 50 drafts per store per day
type Outcome = { id: string; ok: boolean; status: "applied" | "queued" | "failed"; msg: string }
type Ask = { at: string; text: string; yes: string; go: () => Promise<void> } // at = "bar" or the row's Item ID
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`
const idsOf = (p: ProductRow) => p.items || [p.itemId] // a colour's Item IDs: every size of it
async function send<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
  const j = await r.json().catch(() => null)
  if (!r.ok || !j || j.error) throw new Error(j?.error || `the server answered ${r.status}`)
  return j as T
}

// The Exclude list with its two buttons. Exclude = that colour, in all its sizes, gets no ads any more in Google Ads;
// Draft = the whole product offline in Shopify, through Product Actions' own step (feed limit, then read back).
function ExcludePanel({ s }: { s: StoreScaling }) {
  const rows = s.exclude
  const [picked, setPicked] = useState<Set<string>>(new Set())
  const [ask, setAsk] = useState<Ask | null>(null)
  const [working, setWorking] = useState<string | null>(null)
  const [done, setDone] = useState<{ tone: "success" | "warning" | "error"; text: string } | null>(null)
  const [state, setState] = useState<Record<string, string>>({}) // Item ID → what happened, until the list is read again
  const pick = (ids: string[], on: boolean) => { setAsk(null); setPicked((old) => { const n = new Set(old); ids.forEach((k) => (on ? n.add(k) : n.delete(k))); return n }) }
  const open = rows.filter((p) => !state[p.itemId])
  const ticked = open.filter((p) => picked.has(p.itemId))
  const products = (list: ProductRow[]) => Array.from(new Map(list.map((p) => [p.productId, p])).values())
  const toDraft = products(ticked)

  const exclude = async (list: ProductRow[]) => {
    setAsk(null); setDone(null); setWorking(`Excluding ${plural(list.length, "colour")} in Google Ads…`)
    try {
      const r = await send<ExcludeAnswer>("/api/google-scaling/exclude", { store: s.store, items: list.flatMap(idsOf) })
      // Done = every size of the colour was read back as excluded
      const ok = list.filter((p) => idsOf(p).every((id) => r.done.includes(id))).map((p) => p.itemId), left = list.length - ok.length
      setState((o) => ({ ...o, ...Object.fromEntries(ok.map((id) => [id, "Excluded"])) }))
      pick(ok, false)
      setDone({ tone: left || r.note ? "warning" : "success", text: [
        ok.length && `${plural(ok.length, "colour")} excluded in Google Ads${r.campaigns.length ? ` (${r.campaigns.join(", ")})` : ", already done"}.`,
        left && `${plural(left, "colour")} not fully excluded when read back: check in Google Ads.`, r.note,
      ].filter(Boolean).join(" ") })
    } catch (e) { setDone({ tone: "error", text: e instanceof Error ? e.message : String(e) }) }
    setWorking(null)
  }
  const draft = async (list: ProductRow[]) => {
    setAsk(null); setDone(null)
    const out: Outcome[] = []
    for (let i = 0; i < list.length; i += 5) { // five at a time, so the page can say how far it is
      setWorking(list.length > 1 ? `Drafting ${Math.min(i + 5, list.length)} of ${list.length}…` : "Drafting…")
      const part = list.slice(i, i + 5).map((p) => ({ id: p.productId, kind: "draft", store: s.store, product: p.title, product_ids: [p.productId], rule: "drafted by hand on Google Ads Scaling" }))
      try { out.push(...(await send<{ results: Outcome[] }>("/api/product-actions/apply", { items: part })).results) }
      catch (e) { out.push(...part.map((x) => ({ id: x.id, ok: false, status: "failed" as const, msg: e instanceof Error ? e.message : String(e) }))) }
    }
    const of = (status: Outcome["status"]) => out.filter((x) => x.status === status)
    const ok = of("applied"), wait = of("queued"), bad = of("failed")
    const items = (r: Outcome[]) => rows.filter((p) => r.some((x) => x.id === p.productId)).map((p) => p.itemId)
    setState((o) => ({ ...o, ...Object.fromEntries([...items(ok).map((id) => [id, "Draft"]), ...items(wait).map((id) => [id, "Draft waits"])]) }))
    pick(items([...ok, ...wait]), false)
    setDone({ tone: bad.length ? (ok.length ? "warning" : "error") : "success", text: [ok.length && `${ok.length} drafted in Shopify.`, wait.length && `${wait.length} waiting: today's feed changes are used up, they go when there is room.`, bad.length && `${bad.length} not drafted: ${bad[0].msg}`].filter(Boolean).join(" ") })
    setWorking(null)
  }

  const askExclude = (at: string, list: ProductRow[]) => setAsk({ at, yes: `Yes, exclude ${list.length}`, go: () => exclude(list),
    text: `Exclude ${list.length === 1 ? `${list[0].colour} of "${list[0].title}" (all ${plural(idsOf(list[0]).length, "size")})` : `${list.length} colours, in all their sizes,`} in Google Ads? ${list.length === 1 ? "It gets" : "They get"} no ads any more in the running Performance Max campaign of ${s.store}. ${list.length === 1 ? "It stays" : "They stay"} for sale in the store, and it is no feed change.` })
  const askDraft = (at: string, list: ProductRow[]) => {
    const sold = list.filter((p) => (p.shopifyUnits30 || 0) > 0), one = list.length === 1 ? list[0] : null
    setAsk({ at, yes: `Yes, draft ${list.length}`, go: () => draft(list), text: [
      one ? `Set "${one.title}" to draft in Shopify? The whole product goes offline${one.variants && one.variants > 1 ? `, all ${one.variants} sizes and colours` : ""}. It is one feed change.`
        : `Set ${list.length} products of ${s.store} to draft in Shopify? They go offline with all their sizes and colours. Each one is a feed change.`,
      sold.length && `${one ? `It sold ${sold[0].shopifyUnits30}` : `${sold.length} of them still sold`} in the last 30 days. Kevin's rule for products that still sell: change the price first; draft only when 7 and 14 days are both red on €30+ ad spend each.`,
    ].filter(Boolean).join(" ") })
  }

  const off = s.excludeOff
  const gone = off && [off.excluded && `${off.excluded} excluded in Google Ads`, off.offline && `${off.offline} not live in Shopify`].filter(Boolean).join(", ")
  return (
    <Panel
      title={`Exclude (${rows.length})`}
      sub={`Coach Kevin, 31 Dec 2026: no sizes, only a whole colour · €${COLOUR_SPEND_EUR} or more ad spend and no sale in any size, at Google or in Shopify · last 30 full days`}
      right={rows.length > 0 ? <CopyButton text={rows.flatMap(idsOf).join("\n")} label={`Copy ${rows.flatMap(idsOf).length} Item IDs`} /> : undefined}
      pad={false}
    >
      {/* The steps: the same folded "How …" link as every other block (owner, 17 Dec 2026: one format) */}
      <More label="How to exclude" className="px-4 pb-3">
        <p><b>Exclude</b> stops the ads of that colour, in all its sizes, in Google Ads. It stays for sale in the store. <b>Draft</b> takes the whole product offline in Shopify and is one feed change. What is excluded or offline already leaves this list by itself.</p>
        <p>By hand in Google Ads, also to put one back:</p>
        <ol className="list-decimal list-inside space-y-1">
          <li>Go to Campaigns → Products → All campaigns. Date range: last 30 days. Also check the last 7 days.</li>
          <li>Never one size: only a colour with €{COLOUR_SPEND_EUR} or more spent over all its sizes and no sale.</li>
          <li>Open the campaign in a new tab → Asset groups → View listing groups → subdivide by Item ID → Bulk add → paste the IDs (button above) → Save.</li>
          <li>Google adds them as Included. Select all → Exclude the pasted IDs → Include &quot;Everything else in All products&quot; → Save.</li>
        </ol>
      </More>
      <div style={{ padding: "0 var(--space-card)" }}>
        {done && <Notice tone={done.tone}>{done.text}</Notice>}
        {!!s.unmarked?.length && rows.length > 0 && <Notice tone="warning">{s.unmarked.join(" and ")} didn&apos;t answer just now, so {s.unmarked.includes("Shopify") ? "photos are missing and " : ""}this list can still show products that are off already.</Notice>}
        {rows.length > 0 && (
          <SelectionBar count={ticked.length} left={<>
            <Button size="sm" onClick={() => pick(open.map((p) => p.itemId), true)}>Select all {open.length}</Button>
            {ticked.length > 0 && <Button size="sm" variant="ghost" onClick={() => pick(rows.map((p) => p.itemId), false)}>Clear</Button>}
          </>}>
            {working ? <span style={{ color: "#cfe6ff" }}>{working}</span> : <>
              <Button size="sm" variant="primary" disabled={!ticked.length} title="No ads any more for the ticked colours; they stay for sale" onClick={() => askExclude("bar", ticked)}>Exclude {ticked.length}</Button>
              <Button size="sm" variant="danger" disabled={!toDraft.length || toDraft.length > MAX_DRAFTS} title={toDraft.length > MAX_DRAFTS ? `At most ${MAX_DRAFTS} drafts per store per day (Drafting SOP)` : "The whole product offline in Shopify"} onClick={() => askDraft("bar", toDraft)}>Draft {plural(toDraft.length, "product")}</Button>
            </>}
          </SelectionBar>
        )}
        {ask?.at === "bar" && <ConfirmLine {...ask} no={() => setAsk(null)} />}
      </div>
      {rows.length ? (
        <ProductTable rows={rows} tools={{
          picked, pick,
          buttons: (p) => state[p.itemId] ? <Badge tone="grey">{state[p.itemId]}</Badge> : (
            <span className="inline-flex gap-1.5">
              <Button size="sm" disabled={!!working} title="No ads any more for this colour; it stays for sale" onClick={() => askExclude(p.itemId, [p])}>Exclude</Button>
              <Button size="sm" variant="danger" disabled={!!working} title="The whole product offline in Shopify" onClick={() => askDraft(p.itemId, [p])}>Draft</Button>
            </span>
          ),
          under: (p) => ask?.at === p.itemId && <ConfirmLine {...ask} no={() => setAsk(null)} />,
        }} />
      ) : <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>Nothing to exclude right now.</div>}
      {gone && <div className="px-4 py-3 text-[12px]" style={{ color: "var(--text-dim)" }}>Left out: {gone}.</div>}
    </Panel>
  )
}

function StoreView({ s, th, today }: { s: StoreScaling; th: ScalingData["thresholds"]; today: string }) {
  const trackingBad = s.actions.some((a) => a.level === "warn" && a.rule.startsWith("SOP 1:"))
  return (
    <div className="space-y-4">
      {/* 1. What to do today */}
      <Panel title="Do this today" sub={`${s.store} · ${s.stage} · Exclude and Draft work from this page, the rest you change in Google Ads`}>
        <div>
          {s.actions.map((a, i) => (
            <div key={i} className="flex items-start gap-3 py-2.5" style={i ? ROW_BORDER : undefined} title={a.rule}>
              <span className="w-[58px] shrink-0 pt-[1px]"><Badge tone={LEVEL[a.level].tone}>{LEVEL[a.level].label}</Badge></span>
              <div className="min-w-0 flex-1">
                <span className="text-[13.5px] font-medium" style={{ color: "var(--text)" }}>{a.title}</span>
                <div className="text-[12.5px] mt-0.5" style={{ color: "var(--text-muted)" }}>{a.detail}</div>
              </div>
            </div>
          ))}
        </div>
      </Panel>

      {/* 2. Where you are in the SOP */}
      <Panel title="Where you are in the SOP">
        <div className="grid gap-2 grid-cols-2 lg:grid-cols-4">
          {STEPS.map((st) => {
            // Step 1 is only done when the tracking check passes, whatever stage the campaigns are in
            const failing = st.n === 1 && trackingBad
            const current = st.n === s.stageStep
            const done = st.n < s.stageStep && !failing
            return (
              <div key={st.n} className="rounded-xl p-3" style={{ border: `1px solid ${failing ? "rgba(255,69,58,0.5)" : current ? "rgba(10,132,255,0.6)" : "rgba(255,255,255,0.06)"}`, background: failing ? "rgba(255,69,58,0.1)" : current ? "rgba(10,132,255,0.12)" : "transparent", opacity: done ? 0.6 : 1 }}>
                <div className="text-[11.5px] font-semibold" style={{ color: failing ? "#ff453a" : current ? "#cfe6ff" : "var(--text)" }}>{failing ? "! " : done ? "✓ " : ""}{st.n}. {st.title}{failing ? ": not confirmed" : ""}</div>
                <div className="text-[10.5px] mt-1" style={{ color: "var(--text-dim)" }}>{st.text}</div>
                {st.video && <a href={safeHref(st.video)} target="_blank" rel="noreferrer" className="text-[10.5px] underline mt-1 inline-block" style={{ color: "var(--text-muted)" }}>Video ▶</a>}
              </div>
            )
          })}
        </div>
        <div className="text-[11.5px] mt-3" style={{ color: "var(--text-dim)" }}>
          Tracking check (last 3 full days): Google counted {s.tracking.googleConv} conversions, Shopify has {s.tracking.shopifyOrders} orders. Merchant Center: {s.gmc.error ? "last sync failed" : s.gmc.lastSync ? `synced ${new Date(s.gmc.lastSync).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}` : "not synced"} · {s.gmc.disapproved} disapproved item{s.gmc.disapproved === 1 ? "" : "s"} (see GMC Health).
        </div>
      </Panel>

      {/* 3. Last 14 days */}
      <Panel title="Last 14 days (whole account)" sub={`Target ROAS 2.5 · ROAS = Shopify revenue ÷ Google spend, same as the Daily Report · days on the store's own clock · for scaling we only count full days since the main campaign's last budget change · ${s.budgetHistory ? "Budget = the daily budget on that day (from Google Ads change history)" : "Budget history is not available right now. Only today's budget is shown"}`} pad={false}>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                {["Day", "Budget", "Spend", "Clicks", "CPC", "Conv. (Google)", "Revenue", "ROAS", "On target"].map((h, i) => (
                  <th key={h} className={`${TH} ${i === 0 ? "text-left" : "text-right"}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.days.slice().reverse().map((d) => (
                <tr key={d.date} className="row-hover" style={ROW_BORDER}>
                  <td className={TD} style={{ color: "var(--text)" }}>
                    {new Date(d.date + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" })}
                    {d.date === today && <span className="ml-1 text-[10.5px]" style={{ color: "var(--orange)" }}>(today, not complete)</span>}
                    {s.main?.lastChange === d.date && <span className="ml-1"><Badge tone="blue">budget changed</Badge></span>}
                    {s.main?.launchDay === d.date && s.main.launchKnown && <span className="ml-1"><Badge tone="accent">PMax launch</Badge></span>}
                  </td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>
                    {d.budget != null && d.prevBudget != null && Math.abs(d.budget - d.prevBudget) >= 0.5 && (
                      <span className="mr-1.5 text-[10.5px]" style={{ color: d.budget > d.prevBudget ? "var(--green)" : "var(--orange)" }}>
                        {d.budget > d.prevBudget ? "↑" : "↓"} from €{Math.round(d.prevBudget)}
                      </span>
                    )}
                    {d.budget ? `€${Math.round(d.budget)}` : "—"}
                  </td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(d.spend)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{d.clicks}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: d.cpc != null && d.cpc > th.cpcMax ? "var(--red)" : "var(--text-muted)" }}>{eur(d.cpc)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text)" }}>{Math.round(d.conversions)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(d.value)}</td>
                  <td className={`${TD} text-right tabular-nums font-medium`} style={{ color: roasColor(d.roas) }}>{x(d.roas)}</td>
                  <td className={`${TD} text-right`}>{d.date === today ? "" : d.onTarget ? <span style={{ color: "var(--green)" }}>✓</span> : <span style={{ color: "var(--text-dim)" }}>✗</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {/* 4. Campaigns */}
      <Panel title="Campaigns" sub='A name with "TEST" is the test campaign. But if it is the only PMax and ran more than 2 full days, it is the main campaign. "WINNER" = winner campaign. "BRAND" or Search = brand search. Any other PMax = main campaign.' pad={false}>
        <div className="overflow-x-auto">
          <table className="w-full text-[12.5px]">
            <thead>
              <tr style={{ color: "var(--text-dim)", borderBottom: "1px solid rgba(255,255,255,0.06)" }}>
                {["Campaign", "Role", "Status", "First spend", "Budget/day", "Spend 7d", "ROAS 7d"].map((h, i) => (
                  <th key={h} className={`${TH} ${i < 3 ? "text-left" : "text-right"}`}>{h}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {s.campaigns.map((c) => (
                <tr key={c.name} className="row-hover" style={ROW_BORDER}>
                  <td className={TD} style={{ color: "var(--text)" }}>{c.name}</td>
                  <td className={TD}><Badge tone={c.kind === "main" ? "accent" : c.kind === "test" ? "amber" : c.kind === "winner" ? "green" : "grey"}>{c.kind}</Badge>{c.namedTest && <span className="ml-1 text-[10.5px]" style={{ color: "var(--text-dim)" }}>(named TEST, running as main)</span>}</td>
                  <td className={TD} style={{ color: c.status === "ENABLED" ? "var(--green)" : "var(--text-dim)" }}>{c.status.toLowerCase()}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{c.firstDay}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{c.budget != null ? `€${Math.round(c.budget)}` : "—"}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: "var(--text-muted)" }}>{eur(c.spend7)}</td>
                  <td className={`${TD} text-right tabular-nums`} style={{ color: roasColor(c.roas7) }}>{x(c.roas7)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {/* 5. Exclude; a new store starts without ticks */}
      <ExcludePanel key={s.store} s={s} />

      {/* 5b. Optimise */}
      {s.optimise.length > 0 && (
        <Panel title={`Optimise first, don't exclude yet (${s.optimise.length})`} sub="SOP 5 · ROAS between 1.8 and 2.2 after €25+ spend. Give them a chance: improve title, images, price" pad={false}>
          <ProductTable rows={s.optimise} />
        </Panel>
      )}

      {/* 6. Re-check */}
      <Panel title={`Re-check exclusions (${s.recheck.length})`} sub="SOP 6 · Excluded in Google Ads, but ROAS 2.5 or more over 30 days: remove the exclusion" pad={false}>
        {s.recheck.length > 0 && <ProductTable rows={s.recheck} />}
        {(!s.recheck.length || s.recheckNote) && <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>{s.recheckNote || "Nothing to re-check right now."}</div>}
      </Panel>

      {/* 7. Winners */}
      <Panel
        title={`Winners (${s.winners.length})`}
        sub={`SOP 7 · ROAS 2.2 or more, last 14 days, 3+ conversions · winner campaign from ~€250/day. You spend €${Math.round(s.avgSpend3)}/day (3-day average) · add new winners every 4 days. Remove a SKU only with 2+ days of data`}
        right={
          <>
            <Badge tone={s.winnerReady ? "green" : "grey"}>{s.winnerReady ? "Ready for a winner campaign" : `Not yet: €${Math.round(s.avgSpend3)} of €250/day`}</Badge>
            {s.winners.length > 0 && <CopyButton text={s.winners.map((p) => p.itemId).join("\n")} label={`Copy ${s.winners.length} Item IDs`} />}
          </>
        }
        pad={false}
      >
        {s.winners.length ? <ProductTable rows={s.winners} conv14 /> : <div className="px-4 pb-4 text-[12.5px]" style={{ color: "var(--text-dim)" }}>No product has ROAS 2.2 or more with 3+ conversions over 14 days yet.</div>}
      </Panel>

      {/* 8. Brand search */}
      <Panel
        title="Brand search"
        sub={`SOP 8 · For a Google-only store, worth it from ~$400/day (≈ €${th.brandSpend}). You spend €${Math.round(s.avgSpend7)}/day on average over 7 days. 1. Copy the prompt. 2. Paste it into Claude. 3. Claude asks which collections to show, then builds it.`}
        right={
          <>
            <Badge tone={s.brandReady ? "green" : "grey"}>{s.brandReady ? "Ready" : "Not yet"}</Badge>
            <CopyButton text={brandPrompt(s.url)} label="Copy brand search prompt" />
          </>
        }
      >
        <div className="text-[11.5px]" style={{ color: "var(--text-dim)" }}>Store URL in the prompt: {s.url || "[URL] (fill it in yourself)"}</div>
      </Panel>
    </div>
  )
}

export default function GoogleScalingPage() {
  const [data, setData] = useState<ScalingData | null>(null)
  const [loading, setLoading] = useState(true)
  const [store, setStore] = useState<string>("")

  // silent = live reload: no spinner, and a failed reload keeps the data already on screen
  const load = (silent = false) => {
    if (!silent) setLoading(true)
    return fetch("/api/google-scaling")
      .then((r) => r.json())
      .then((d: ScalingData & { saved_at?: string }) => {
        if (silent && d.error && !d.stores?.length) return
        setData(d)
        setStore((cur) => cur || d.stores?.[0]?.store || "")
        // The hourly copy came back at once: get today's numbers from Windsor in the background and swap them in
        if (d.saved_at && Date.now() - Date.parse(d.saved_at) > 5 * 60_000) {
          fetch("/api/google-scaling?fresh=1").then((r) => r.json()).then((f: ScalingData) => { if (!f.error && f.stores?.length) setData(f) }).catch(() => {})
        }
      })
      .catch((e) => {
        if (!silent) setData({ today: "", usdPerEur: 0, thresholds: { excludeSpend: 0, cpcMax: 0, brandSpend: 0 }, stores: [], error: String(e) })
      })
      .finally(() => {
        if (!silent) setLoading(false)
      })
  }
  useEffect(() => {
    load()
  }, [])
  useLiveReload(() => load(true))

  const s = data?.stores.find((x) => x.store === store) || null
  const todo = (st: StoreScaling) => st.actions.filter((a) => a.level === "do" || a.level === "warn").length

  return (
    <PageShell
      title="Google Ads Scaling"
      breadcrumb="Front End → Google Ads Scaling"
      description="What to do today in each Google store's ad account. Follows the OAK Media × Ascend SOP: tracking, test campaign, PMax, budget, exclusions, winners and brand search. Data comes live from Google Ads, Shopify and Merchant Center. Exclude and Draft work from this page; every other change you make in Google Ads yourself."
      stats={s ? [
        // Losing money: the numbers go under it, so a phone shows them whole
        { label: "Stage", value: (s.losing ? s.stage.split(": ")[0] : s.stage) || "—", color: s.losing ? "var(--red)" : undefined, sub: s.stageStep ? `${s.losing ? `${s.stage.split(": ")[1]} · last 14 full days, fees included · ` : ""}SOP step ${s.stageStep} of 8${s.breakEvenUnread ? " · break-even not known" : ""}` : undefined },
        { label: "Main budget", value: s.main?.budget != null ? `€${Math.round(s.main.budget)}/day` : "—", sub: s.main?.nextBudget ? `Next step: €${s.main.nextBudget}` : undefined },
        { label: "On-target days", value: s.main ? `${s.main.streak} of 2–3` : "—", sub: "ROAS 2.5 or more, in a row", color: s.main && s.main.streak >= 2 ? "var(--green)" : undefined },
        { label: "Spend / day", value: `€${Math.round(s.avgSpend3)}`, sub: "3-day average" },
        { label: "CPC (3 days)", value: s.cpc3 != null ? `€${s.cpc3.toFixed(2)}` : "—", sub: data ? `limit €${data.thresholds.cpcMax.toFixed(2)} ($1.50)` : undefined, color: s.cpc3 != null && data && s.cpc3 > data.thresholds.cpcMax ? "var(--red)" : undefined },
      ] : undefined}
      actions={<Button size="sm" onClick={() => load()}>Refresh</Button>}
    >
      {/* one place: the plain links to Product Actions and Daily Report are in the sidebar (owner, 17 Dec 2026) */}
      {/* The store picker is a filter, so it sits in the filter row (owner, 17 Dec 2026); the count = things to do today */}
      {data && data.stores.length > 0 && (
        <FilterBar>
          <PillSelect label="Store" value={store} onChange={setStore} title="The number next to a store = things to do today"
            options={data.stores.map((st) => ({ value: st.store, count: todo(st) || undefined }))} />
        </FilterBar>
      )}
      {loading && !data ? (
        <Loading>Loading Google Ads, Shopify and Merchant Center data…</Loading>
      ) : data?.error && !data.stores.length ? (
        <Notice tone="error">Couldn&apos;t load the data: {data.error}{/Windsor/.test(data.error) ? ". Windsor (the Google Ads data) didn't answer after 3 tries; reload in a few minutes." : ""}</Notice>
      ) : !s ? (
        <EmptyState title="No Google stores found" />
      ) : (
        <>
          {data?.stale && (
            <Notice tone="warning">
              Windsor (the Google Ads data) didn&apos;t answer just now, so this is the last good data, from {new Date(data.stale.at).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" })}. It updates by itself once Windsor answers again. ({data.stale.error.slice(0, 160)})
            </Notice>
          )}
          <StoreView s={s} th={data!.thresholds} today={s.today} />
          {/* How the numbers are worked out: folded (owner, 17 Dec 2026: "to many text") */}
          <More label="How the numbers work" className="mt-4">
            The Google Ads accounts run in EUR. So the SOP&apos;s dollar amounts are converted at today&apos;s ECB rate (1 EUR = {data!.usdPerEur.toFixed(4)} USD). Spend, revenue and ROAS are the same numbers as the Daily Report and Main Hub: Shopify revenue ÷ Google spend, each day on the store's own clock (UK, US, IE or AU time). Conversions are Google's own count. Today never counts as a full day. Google data can be a few hours behind and conversions come in late. So ROAS of the last 1–2 days can still go up.
          </More>
        </>
      )}
    </PageShell>
  )
}
