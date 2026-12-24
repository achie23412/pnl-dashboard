// Out of stock at the supplier, by itself (server only). Owner, 24 Dec 2026: "make it a automation … we turn off continue
// when selling out of stock on that exact variation size or color. then once its out of stock we sent a message in slack
// for the supplier we turned it off. and then later we ask the supplier to check if its in stock again. supplier says yes
// or no and if its yes we then also turn it on in the store again."
// Runs in every 15-minute case run (case-run.ts), in this order:
//   1. what the supplier answered: "yes, back in stock" → on sale again; "sorry, still out" right after → off again
//   2. what was turned off without a message yet (approved on Product Actions or USAdrop Issues, or a run that was
//      stopped halfway; stock-memory.ts keeps it) → its message
//   3. what the supplier says is out of stock and we still sell (supplier-stock.ts) → off, with its message
//   4. seven days later: "Is it back in stock?" in that message's thread
// One message ("stock" case in slack_cases) per product and colour or size; the answers are read by slack-cases.ts with
// the word rules of stock-auto-rules.ts. What isn't clear is never guessed: it waits for Keano on Supplier chats.
// Every change is read back from Shopify and counts as one feed change (never over the 20% maximum).
import { ISSUE_DOMAINS } from "./supplier-issues"
import { SHOPIFY_STORES, STOPPED_STORES, storeLabel } from "./constants"
import { switchOff, switchOn, type Switched } from "./issue-fix-apply"
import { getCaseById, loadHolidays, openCase, patchCase, type Case, type Supplier } from "./slack-cases"
import { itemKey, readProduct, readStatements } from "./supplier-stock"
import { colourOf } from "./supplier-stock-words"
import { caseMoments, forgetOff, loadStockState, offsOf, pendingOffs, rememberOff, saveStockState, stockCases, switchRows, type Pending, type StockState, type SwitchRow } from "./stock-memory"
import { hasSwitched, loadUsadropSwitch } from "./usadrop-switch"
import { ASK_NOTE, askLine, DELETED_NOTE, groupOf, MAX_AGE_DAYS, nextAsk, NOT_LIVE_NOTE, offNote, offReason, onLine, ON_NOTE, onReason, stockFields, titlesIn, usedUp, WHOLE, workDay, type Days, type OffStore, type StockData } from "./stock-auto-rules"

const BY = "Out of stock (automatic)"
const DAY = 86400000
const WAIT_MS = 3 * 60_000 // "Yes" is often followed by "only size M": a yes waits this long for a second message
const now = () => new Date().toISOString()
const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))
const dataOf = (c: Case) => c.data as unknown as StockData
const DOMAINS: Record<string, string> = { ...ISSUE_DOMAINS, LUMEGLASSES: "lumeglasses.com" }
const urlOf = (store: string, handle: string) => (DOMAINS[store] && handle ? `https://${DOMAINS[store]}/products/${handle}` : null)

export type AutoStock = { off: string[]; on: string[]; asked: string[]; waiting: string[]; errors: string[] }

// paused: Slack posting is off. Shopify still follows; the messages wait in the table, and nothing is asked meanwhile
export async function autoStock({ paused, until }: { paused: boolean; until: number }): Promise<AutoStock> {
  const out: AutoStock = { off: [], on: [], asked: [], waiting: [], errors: [] }
  const time = () => Date.now() < until
  const [state, sw, holidays] = await Promise.all([loadStockState(), loadUsadropSwitch(), loadHolidays()])
  const supplierOf = (store: string): Supplier => (hasSwitched(sw, store) ? "usadrop" : "shipgoods")
  const days = (s: Supplier): Days => holidays.filter((h) => h.supplier === "all" || h.supplier === s)
  // One case or product that fails never stops the others
  const each = async <T,>(list: T[], name: (x: T) => string, run: (x: T) => Promise<void>) => {
    for (const x of list) {
      if (!time()) return
      try { await run(x) } catch (e) { out.errors.push(`${name(x)}: ${msg(e)}`) }
    }
  }
  const label = (c: Case) => `${c.product || c.title} ${dataOf(c).value}`
  try {
    // 1. The supplier's answers
    const answered = (await stockCases()).filter((c) => dataOf(c).off_again_at || (dataOf(c).back_at && mayGoOn(c)))
    await each(answered, label, async (c) => { await (dataOf(c).off_again_at ? offAgain(c, out) : backOn(c, out)) })
    // 2 + 3. What was turned off without a message, then what is still on sale
    const cases = await stockCases()
    const add = async (x: NewOff) => { const c = await addOff(x, cases, days(x.supplier)); if (!cases.some((k) => k.id === c.id)) cases.unshift(c) }
    await each(await pendingOffs(), (p) => `${storeLabel(p.store)} ${p.title}`, async (p) => { const x = await unfinished(p, cases, supplierOf); if (x) { await add(x); await forgetOff(p) } })
    await each((await switchRows()).off, (r) => `${storeLabel(r.store)} ${r.title}`, async (r) => { const x = await adopt(r, cases, state, supplierOf); if (x) await add(x) })
    if (time()) {
      const { items, settled, errors } = await readStatements(MAX_AGE_DAYS)
      out.errors.push(...errors)
      for (const k of settled) state.done[k] = now()
      await each(items, (i) => `${storeLabel(i.store)} ${i.title}`, async (i) => {
        const key = itemKey(i), before = state.failed[key], what = `${storeLabel(i.store)}: ${i.title}, ${i.value}`
        // Shopify kept selling it: put back, and not tried (and logged) again on every run
        if (before?.stuck && Date.now() - Date.parse(before.at) < DAY) { out.waiting.push(`${what}: ${before.why}`); return }
        const colour = i.scope === "colour"
        const r = await switchOff(i.store, i.product_id, (v) => i.variant_ids.includes(v.id), offReason(i.value), BY, (x) => rememberOff({ store: i.store, product_id: i.product_id, value: i.value, colour, ...x, variants: x.changed, at: now() }))
        if (!r.ok) {
          state.failed[key] = { why: r.error, at: now(), stuck: r.why === "stuck" }
          out.waiting.push(`${what}: ${r.error}`)
          return
        }
        delete state.failed[key]
        if (!r.changed.length) return
        out.off.push(what)
        await add({ supplier: i.supplier, title: i.title, value: i.value, colour, off: offOf(i.store, i.product_id, r) })
        await forgetOff(i)
      })
    }
    // 4. Ask again
    if (!paused) await each((await stockCases()).filter((c) => !c.closed_at && c.status === "checking"), label, (c) => ask(c, days(c.supplier), out))
  } finally {
    await saveStockState(state, { off: out.off, on: out.on, asked: out.asked, waiting: out.waiting, errors: out.errors.slice(0, 10) })
  }
  return out
}

const offOf = (store: string, product_id: string, r: Extract<Switched, { ok: true }>): OffStore =>
  ({ store, product_id, url: urlOf(store, r.handle), variants: r.changed, off_at: now(), on_at: null })

// ---- The message ----
type NewOff = { supplier: Supplier; title: string; value: string; colour: boolean; off: OffStore }
// Same product and colour or size, still off: the store joins that message. Else a new one
async function addOff(x: NewOff, cases: Case[], holidays: Days): Promise<Case> {
  const group = groupOf(x.supplier, x.title, x.value)
  const old = cases.find((c) => dataOf(c).group === group && !c.closed_at)
  const open = old && await getCaseById(old.id)
  if (open && !open.closed_at && !dataOf(open).back_at && !offsOf(open).some((o) => o.on_at)) {
    const offs = offsOf(open), i = offs.findIndex((o) => o.store === x.off.store && o.product_id === x.off.product_id)
    const more = x.off.variants.filter((v) => !offs[i]?.variants.some((o) => o.id === v.id))
    const next = i < 0 ? [...offs, x.off] : offs.map((o, k) => (k === i ? { ...o, off_at: x.off.off_at, variants: [...o.variants, ...more] } : o))
    const c = await patchCase(open, { fields: stockFields(x.value, x.colour, next, storeLabel), data: { offs: next }, log: `turned off in ${storeLabel(x.off.store)}: ${x.off.variants.map((v) => v.title).join(", ")}` })
    cases.splice(cases.findIndex((k) => k.id === c.id), 1, c)
    return c
  }
  const ask_at = nextAsk(x.off.off_at, now(), holidays)
  const data: StockData = { group, value: x.value, colour: x.colour, offs: [x.off], ask_at }
  const { case: c } = await openCase({
    kind: "stock", key: `${group}|${x.off.off_at}`, supplier: x.supplier, store: x.off.store, product: x.title, title: x.title.replace(/ — /g, " – "),
    fields: stockFields(x.value, x.colour, [x.off], storeLabel), status: "checking", data: { ...data, note: offNote(ask_at) },
  })
  return c
}

// Written down right before Shopify changed, and still without a message. Not off in Shopify after all = nothing to tell.
async function unfinished(p: Pending, cases: Case[], supplierOf: (s: string) => Supplier): Promise<NewOff | null> {
  const drop = async () => { await forgetOff(p); return null }
  if (!SHOPIFY_STORES[p.store] || STOPPED_STORES[p.store] || Date.now() - Date.parse(p.at) > 60 * DAY) return drop()
  if (usedUp({ store: p.store, product_id: p.product_id, at: p.at, variant_ids: p.variants.map((v) => v.id), variants: [] }, caseMoments(cases))) return drop()
  const q = await readProduct(p.store, p.product_id)
  if (q && q.status !== "ACTIVE") return null // a draft now: looked at again next run
  const vs = p.variants.filter((v) => q?.variants.nodes.some((x) => x.id === v.id && !x.availableForSale))
  if (!vs.length) return drop()
  return { supplier: supplierOf(p.store), title: p.title, value: p.value, colour: p.colour, off: { store: p.store, product_id: p.product_id, url: urlOf(p.store, p.handle), variants: vs, off_at: p.at, on_at: null } }
}

// Turned off earlier without a message: approved by Keano (Product Actions, USAdrop Issues), or this run was stopped
// between Shopify and the message. Sizes the Drafting SOP took out are not the supplier's and never asked about.
const OURS = /^(?:Supplier out of stock: (.+)|USAdrop issue #\d+: (?:no supplier|size not available)\b.*)$/
async function adopt(r: SwitchRow, cases: Case[], state: StockState, supplierOf: (s: string) => Supplier): Promise<NewOff | null> {
  const m = (r.reason || "").match(OURS), key = `row:${r.id}`
  if (!m || state.done[key] || !SHOPIFY_STORES[r.store] || STOPPED_STORES[r.store]) return null
  // 5 minutes: the message is written right after the change
  const at = new Date(Date.parse(r.applied_at) - 5 * 60_000).toISOString()
  const covered = (titles: string[]) => usedUp({ store: r.store, product_id: r.product_id, at, variant_ids: [], variants: titles }, caseMoments(cases))
  if (covered(r.new_value.replace(/^sold out:\s*/i, "").split(", "))) { state.done[key] = now(); return null }
  const p = await readProduct(r.store, r.product_id)
  if (p && p.status !== "ACTIVE") return null // a draft: nothing to tell the supplier now, looked at again next run
  const named = new Set(titlesIn(r.new_value, (p?.variants.nodes || []).map((v) => v.title)))
  const vs = (p?.variants.nodes || []).filter((v) => named.has(v.title) && !v.availableForSale)
  // Deleted, on sale again already, or its sizes have other names now
  if (!p || !vs.length || covered(vs.map((v) => v.title))) { state.done[key] = now(); return null }
  const colours = Array.from(new Set(vs.map((v) => colourOf(v.selectedOptions)?.value)))
  const wholeColour = colours.length === 1 && !!colours[0] && vs.length > 1 && p.variants.nodes.every((v) => colourOf(v.selectedOptions)?.value !== colours[0] || !v.availableForSale) ? colours[0] : null
  const value = m[1] || wholeColour || vs.map((v) => v.title).join(", ")
  return {
    supplier: supplierOf(r.store), title: p.title, value, colour: value === WHOLE || p.variants.nodes.some((v) => colourOf(v.selectedOptions)?.value === value),
    off: { store: r.store, product_id: r.product_id, url: urlOf(r.store, p.handle || ""), variants: vs.map((v) => ({ id: v.id, title: v.title })), off_at: r.applied_at, on_at: null },
  }
}

// ---- The supplier's answer ----
// A yes with an answer next to it that nobody could read ("Yes" + "only size M") waits for Keano's click. on_error: our own
// "Shopify said no", which is tried again.
const mayGoOn = (c: Case) => {
  const d = dataOf(c)
  return !!d.back_by || ((!c.needs_look || !!c.data.on_error) && Date.now() - Date.parse(d.back_at!) >= WAIT_MS)
}
// Back in stock → on sale again in every store we turned it off in
async function backOn(first: Case, out: AutoStock) {
  const c = (await getCaseById(first.id)) || first // the newest answer
  if (dataOf(c).back_at !== dataOf(first).back_at || !mayGoOn(c)) return
  const d = dataOf(c), problems: string[] = []
  let offs = offsOf(c), look = false, live = false
  const todo = offs.filter((x) => !x.on_at)
  for (const o of todo) {
    const r = await switchOn(o.store, o.product_id, o.variants, onReason(d.value), BY)
    if (r.ok) {
      live ||= r.live
      if (r.changed.length) out.on.push(`${storeLabel(o.store)}: ${r.title}, ${d.value}`)
      offs = offs.map((x) => (x === o ? { ...x, on_at: now(), on_said_at: d.back_at, live: r.live } : x))
    } else if (r.why === "gone") offs = offs.filter((x) => x !== o)
    else { problems.push(`${storeLabel(o.store)}: ${r.error}`); look ||= r.why !== "room" }
  }
  live ||= offs.some((o) => o.on_at && o.live)
  // The supplier can have changed their mind in these seconds: then only what was done is saved, the next run does the rest
  const cur = (await getCaseById(c.id)) || c
  if (problems.length || dataOf(cur).back_at !== d.back_at || dataOf(cur).off_again_at || (cur.needs_look && !c.needs_look)) {
    out.waiting.push(...problems.map((p) => `${c.title} back on: ${p}`))
    const text = problems.join("; ")
    await patchCase(cur, { data: { offs, on_error: text || null }, ...(look && cur.data.on_error !== text ? { needs_look: true, log: `couldn't turn it on again: ${text}` } : {}) })
    return
  }
  await patchCase(cur, {
    status: "resolved", note: !offs.length ? DELETED_NOTE : live ? ON_NOTE : NOT_LIVE_NOTE, needs_look: false,
    // A message that never went out gets no line either, and nothing is said twice
    ...(live && cur.ts && todo.length ? { line: onLine(d.value, !d.back_by) } : {}), log: live ? "on sale again in our store" : "back in stock, not live in our store",
    data: { offs, back_at: null, ask_at: null, on_error: null },
  })
}

// "Sorry, still out of stock" after it went on sale again → off again, asked again later
async function offAgain(c: Case, out: AutoStock) {
  const d = dataOf(c)
  let offs = offsOf(c)
  for (const o of offs.filter((x) => x.on_at)) {
    const ids = new Set(o.variants.map((v) => v.id))
    const r = await switchOff(o.store, o.product_id, (v) => ids.has(v.id), offReason(d.value), BY)
    if (!r.ok && r.why !== "gone") { out.waiting.push(`${c.title} off again: ${storeLabel(o.store)}: ${r.error}`); continue }
    if (!r.ok) { offs = offs.filter((x) => x !== o); continue }
    if (r.changed.length) out.off.push(`${storeLabel(o.store)}: ${r.title}, ${d.value}`)
    offs = offs.map((x) => (x === o ? { ...x, off_at: now(), on_at: null, on_said_at: null } : x))
  }
  const ask_at = d.ask_at || nextAsk(now(), now())
  const cur = (await getCaseById(c.id)) || c
  // Closed by Keano meanwhile: it goes off, and nobody is asked again
  if (cur.closed_at && !offs.some((o) => o.on_at)) { await patchCase(cur, { data: { offs, off_again_at: null, ask_at: null }, log: "off again in our store" }); return }
  await patchCase(cur, offs.some((o) => o.on_at) ? { data: { offs } }
    : { status: "checking", note: offNote(ask_at), data: { offs, ask_at, off_again_at: null }, log: "off again in our store" })
}

// ---- Later: is it back? ----
async function ask(c: Case, holidays: Days, out: AutoStock) {
  const d = dataOf(c)
  if (d.back_at || d.off_again_at || !d.ask_at) return
  const day = workDay(d.ask_at, holidays)
  const later = (ask_at: string, log: string) => patchCase(c, { note: offNote(ask_at), data: { ask_at }, log })
  // Their holiday was added after we named the day
  if (day !== d.ask_at) { await later(day, "their holiday: asked on the first working day after it"); return }
  if (Date.parse(d.ask_at) > Date.now()) return
  // Not posted yet (Slack was paused or the chat was full): the day in it is over, so it moves on
  if (!c.ts) { await later(nextAsk(now(), now(), holidays), "not posted yet: asked later"); return }
  // The run is late and it's their weekend or holiday now
  const today = workDay(now(), holidays)
  if (today.slice(0, 10) !== now().slice(0, 10)) { await later(today, "asked on their next working day"); return }
  // Someone put it back on sale by hand, or the product isn't in the store now: nothing to ask
  let offs = offsOf(c), live = false
  for (const o of offs.filter((x) => !x.on_at)) {
    const p = await readProduct(o.store, o.product_id)
    if (!p) { offs = offs.filter((x) => x !== o); continue }
    const vs = p.variants.nodes.filter((v) => o.variants.some((x) => x.id === v.id))
    if (!vs.length) { offs = offs.filter((x) => x !== o); continue }
    if (vs.every((v) => v.availableForSale)) offs = offs.map((x) => (x === o ? { ...x, on_at: now(), live: p.status === "ACTIVE" } : x))
    else live ||= p.status === "ACTIVE"
  }
  if (!offs.length || offs.every((o) => o.on_at)) {
    await patchCase(c, { status: "resolved", note: offs.length ? ON_NOTE : DELETED_NOTE, data: { offs, ask_at: null }, log: offs.length ? "put back on sale by hand" : "not in our store any more" })
    return
  }
  if (!live) { await later(nextAsk(now(), now(), holidays), "not live in our store now: asked later"); return }
  await patchCase(c, { status: "waiting_supplier", note: ASK_NOTE, line: askLine(d.value), log: "asked if it's back in stock", reminders: 0, overdue: false, needs_look: false, data: { offs, asked_at: now(), base_at: now(), ask_at: null } })
  out.asked.push(`${c.title}, ${d.value}`)
}
