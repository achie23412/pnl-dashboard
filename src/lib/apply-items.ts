// Shared by the Approve and apply button (api/product-actions/apply) and the background job (api/product-actions/job).
// "Approve and apply" on Product Actions → To do: makes the approved fixes in Shopify in one go.
//  - draft:  product status → draft (Google stores go through requestChanges, so the 15%/20% feed rule counts it)
//  - price:  every variant to the new price; compare-at kept while higher, cleared once the new price reaches it
//            (moves with the price, same % off, max 70%: lib/sale-cap.ts); saved like Apply on the Prices tab (7-day wait, ladders)
//  - ladder: same price change to the ladder's next step, then the ladder moves one step
//  - variants: every variant to one price, compare-at lowered to max 70% off (owner, 11 Dec 2026)
//  - recheck: Google couldn't open the product page (landing_page_error): check every flagged variant's page live,
//             then send the product to Google again (tag added and removed in Shopify, which the feed app syncs)
//  - draft_price: a draft gets the price of USAdrop's quote; it stays a draft, so no feed change (owner, 23 Dec 2026)
//  - exclude: a colour, in all its sizes, gets no ads any more in Google Ads, the product stays for sale; no feed change (owner, 31 Dec 2026)
//  - product_type: a missing or copied product type → the type the title says (lib/product-type.ts); 1 feed change
//  - duplicate: a bestseller copied into a new DRAFT product at ~30% COGS (lib/product-duplicate.ts, Kevin)
// Owner only. Google rejections and listing fixes are not in here: those need a person.
import { shopify, requestChanges, feedRoom, logFeedChange, isGoogleStore, amsterdamDay } from "@/lib/gmc-health"
import { switchOff, takeOffline, type V as OfflineVariant } from "@/lib/issue-fix-apply"
import { offReason } from "@/lib/stock-auto-rules"
import { rememberOff } from "@/lib/stock-memory"
import { findProductIds, setPriceLogged, applyLadderStep } from "@/lib/product-apply"
import { copyAddsMargin, priceWait, WAIT_DAYS, type Who } from "@/lib/product-match"
import { copyMadeOn, laddersOf, priceMoves, weekAgo } from "@/lib/product-match-server"
import { feedOutcome, unsureSizes } from "@/lib/apply-queue"
import { excluder } from "@/lib/exclude-apply"
import { stepAsked } from "@/lib/price-ladder-check"
import { ladderStepsRounded } from "@/lib/price-ladder-steps"
import { createBestsellerDuplicate } from "@/lib/product-duplicate"
import { publishInShopify, liveState } from "@/lib/listing-workflow"
import { publishEverywhere } from "@/lib/product-settings"
import { getServiceClient } from "@/lib/supabase"
import { stepAllowed } from "@/lib/sale-cap"
import { RECHECK_CODES, RIGHT_NUMBER, WAIT_RULES, PRICE_WAIT_DAYS, type ApplyPayload } from "@/lib/product-alerts"
import { RECRAWL_REASON, TYPE_REASON } from "@/lib/backcheck-rules"
import { typeFix, typeFromTitle } from "@/lib/product-type"
import { fixDraftType, priceBeforeLive, pricedText, type Priced } from "@/lib/draft-finish"
import { ISSUE_DOMAINS } from "@/lib/supplier-issues"
import { gql } from "@/lib/variant-images"
import { SIZE_OPTION, sortSizes, sizeFixFor } from "@/lib/size-format"
import { relabelChart } from "@/lib/size-chart"
import { checkSource, productSources } from "@/lib/source-sizes"
import { numberSizes } from "@/lib/shoe-size"
import { sizeTodoFor } from "@/lib/size-todo"

export interface ApplyItem extends ApplyPayload { id: string; store: string; product: string | null; product_ids: string[] }
export interface ApplyResult { id: string; ok: boolean; status: "applied" | "queued" | "failed"; msg: string }

const BY = "Product Actions (approved)"

// How to call the dashboard's own API: the owner's cookie (button click) or the CRON_SECRET bearer (background job)
export type ApplyCtx = { origin: string; auth: Record<string, string> }
async function internal(ctx: ApplyCtx, path: string, method: string, body: unknown) {
  const res = await fetch(`${ctx.origin}${path}`, {
    method, headers: { "Content-Type": "application/json", ...ctx.auth }, body: JSON.stringify(body), cache: "no-store",
  })
  const j = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(j.error || `${path} ${res.status}`)
  return j
}

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const dayText = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })

// The 7-day wait, checked before Shopify is touched (audit, 22 Dec 2026: it was only checked when saving, so an old page
// changed a price twice in a week). By product id, so a rename doesn't hide the last change. Not readable = not changed.
// repeat = the last change was this same one: finishing it is allowed. skip = urgent or no sales: no wait (owner).
async function waitCheck(p: Who, newPrice: number, skip: boolean): Promise<{ stop: string | null; repeat: boolean }> {
  try {
    const w = priceWait(await priceMoves(weekAgo(), p.store), p, newPrice)
    if (w.state !== "wait" || skip) return { stop: null, repeat: w.state === "repeat" }
    const at = Date.parse(w.at)
    return { stop: `Not changed: its price changed on ${dayText(at)}. A price waits ${WAIT_DAYS} days after a change, so this one can go on ${dayText(at + WAIT_DAYS * 86400000)}.`, repeat: false }
  } catch (e) {
    return { stop: skip ? null : `Not changed: its last price changes couldn't be read (${errText(e)}). Try again.`, repeat: false }
  }
}

// Saving a price that is already live in Shopify (7-day wait, ladder): when the save fails the price change still stands,
// so it's a note, not a failed item (audit, 20 Dec 2026: the item showed red "failed" while the new price was live)
async function savePrice(ctx: ApplyCtx, body: unknown): Promise<string> {
  try {
    await internal(ctx, "/api/price-suggestions", "POST", body)
    return ""
  } catch (e) {
    return ` · price changed; log failed: ${e instanceof Error ? e.message : String(e)}`
  }
}

// A draft gets the price of USAdrop's quote (owner, 23 Dec 2026). The change itself is the one of "Check all quotes" on
// Product Launch (quote_resync: price + compare-at on every variant, the quote as its cost, read back from Shopify), so
// there is one way to do it. First a look without changing anything: still a draft, and still the price that was approved.
async function draftPrice(ctx: ApplyCtx, it: ApplyItem): Promise<ApplyResult> {
  const no = (msg: string): ApplyResult => ({ id: it.id, ok: false, status: "failed", msg })
  const job = Number(it.job_id), price = Number(it.new_price)
  if (!(job > 0) || !(price > 0)) return no("Not changed: the listing or the new price is missing. Reload Product Actions.")
  type Row = { id: number; live: boolean; new_price: number | null; status: string; error?: string; done?: string }
  const ask = async (extra: object) => ((await internal(ctx, "/api/listing-workflow", "PATCH", { action: "quote_resync", only: [job], ...extra })).rows as Row[] | undefined)?.find((r) => r.id === job)
  const now = await ask({})
  if (!now || now.live) return no("Not changed: it isn't a draft from Product Launch any more. Reload Product Actions.")
  if (now.error) return no(`Not changed: ${now.error}`)
  if (now.status === "matches the quote") return { id: it.id, ok: true, status: "applied", msg: `Already ${price.toFixed(2)} in Shopify` }
  if (now.status !== "change") return no(`Not changed: ${now.status}`)
  if (now.new_price == null || Math.abs(now.new_price - price) >= 0.005) return no(`Not changed: the quote gives ${now.new_price?.toFixed(2) ?? "no price"} now, not ${price.toFixed(2)}. Reload Product Actions.`)
  const r = await ask({ apply: [job] })
  if (!r || r.error || r.status !== "changed") return no(r?.error || r?.status || "No answer: reload Product Actions to see its price")
  return { id: it.id, ok: true, status: "applied", msg: `Draft price ${r.done || `set to ${price.toFixed(2)}`}` }
}

export async function applyOne(ctx: ApplyCtx, it: ApplyItem): Promise<ApplyResult> {
  if (it.kind === "draft_price") return draftPrice(ctx, it)
  if (it.kind === "exclude") return excluder()(it) // the job does a whole store at once
  if (it.kind === "duplicate") {
    if (!isGoogleStore(it.store) || !it.product || !(Number(it.new_price) > 0)) return { id: it.id, ok: false, status: "failed", msg: "Duplicates are for Google store products with a price" }
    const ids0 = await findProductIds(it.store, it.product, [])
    // One copy per product, ever: a run that stopped halfway, or a second click, made another one (audit, 22 Dec 2026)
    let copied: string | null
    try { copied = await copyMadeOn({ store: it.store, name: it.product, ids: ids0 }) }
    catch (e) { return { id: it.id, ok: false, status: "failed", msg: `Not copied: couldn't check if a copy exists already (${errText(e)}). Try again.` } }
    if (copied) return { id: it.id, ok: false, status: "failed", msg: `Not copied: a copy of this product already exists (made ${dayText(Date.parse(copied))})` }
    if (ids0.length) {
      // The list can be 30 minutes behind a raise of the original
      const { product: now } = await shopify<{ product: { variants: { price: string }[] } }>(it.store, `products/${ids0[0]}.json?fields=id,variants`)
      const live = Math.min(...(now.variants || []).map((v) => Number(v.price)).filter((x) => x > 0))
      if (Number.isFinite(live) && !copyAddsMargin(Number(it.new_price), live)) return { id: it.id, ok: false, status: "failed", msg: `Not copied: the original is at ${live.toFixed(2)} now, so a copy at ${Number(it.new_price).toFixed(2)} adds nothing. Reload Product Actions.` }
      // The copy is a new product, so it always needs a free place in the 15%. Asked with the original's id, an original
      // that already changed today let the copy through on a full day (31 Dec 2026)
      const room = await feedRoom(it.store, `copy:${ids0[0]}`, "publish", "target")
      if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
    }
    const d = await createBestsellerDuplicate(it.store, it.product, Number(it.new_price))
    // Owner, 16 Dec 2026: "they should have been put live ... automatic when I approved". Approve and apply on a
    // duplicate = made AND live (status active + every sales channel), read back from Shopify. A duplicate takes
    // 1 place in the day's 15% (owner): logged, so the batch is rebuilt with the room that's left.
    const dpid = d.url.split("/").pop() || it.id
    let live = ""
    try {
      await publishInShopify(it.store, d.gid)
      const st = await liveState(it.store, d.gid)
      if (st.status !== "ACTIVE" || !st.channels.length) throw new Error(`read back: ${st.status.toLowerCase()}, ${st.channels.length} channels`)
      live = `live on ${st.channels.join(", ")}`
    } catch (e) {
      await logFeedChange({ store: it.store, product_id: dpid, title: d.title, kind: "publish", old_value: null, new_value: String(it.new_price), reason: "Bestseller duplicate made (draft; publishing failed)" }, BY).catch(() => {})
      return { id: it.id, ok: false, status: "failed", msg: `Draft made but NOT live: ${e instanceof Error ? e.message : String(e)}${d.aiNote ? ` · ${d.aiNote}` : ""} · ${d.url}` }
    }
    await logFeedChange({ store: it.store, product_id: dpid, title: d.title, kind: "publish", old_value: null, new_value: String(it.new_price), reason: "Bestseller duplicate made and published" }, BY).catch(() => {})
    return { id: it.id, ok: true, status: "applied", msg: `Live (${live}): ${d.title}${d.aiPhotos ? ` · + ${d.aiPhotos} new angle${d.aiPhotos === 1 ? "" : "s"} by ${d.aiBy}` : ""}${d.aiNote ? ` · ${d.aiNote}` : ""} · ${d.url}` }
  }
  const ids = await findProductIds(it.store, it.product, it.product_ids || [])
  if (!ids.length) return { id: it.id, ok: false, status: "failed", msg: "Product not found in Shopify by its title" }
  const google = isGoogleStore(it.store)

  if (it.kind === "draft") {
    if (google && WAIT_RULES.has(it.rule || "")) {
      // Kevin's own drafts (season over; 7 and 14 days red) wait 7 days after the product's last price change. Checked again here: the page's list of
      // price changes may not have loaded, or the price changed after the page was built (audit, 20 Dec 2026)
      const { data: recent, error } = await getServiceClient().from("feed_changes").select("created_at,old_value,new_value")
        .eq("store", it.store).in("product_id", ids).eq("kind", "price").eq("status", "applied")
        .gte("created_at", new Date(Date.now() - PRICE_WAIT_DAYS * 86400000).toISOString()).order("created_at", { ascending: false })
      if (error) return { id: it.id, ok: false, status: "failed", msg: `Not drafted: its price changes couldn't be read (${error.message}). Try again.` }
      // Same price before and after = a variant or compare-at fix, not a new price (as on the page)
      const moved = (recent || []).find((c) => !(c.old_value != null && c.new_value != null && Number(c.old_value) === Number(c.new_value)))
      if (moved) return { id: it.id, ok: false, status: "failed", msg: `Not drafted: its price changed on ${new Date(moved.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "Europe/Amsterdam" })}. This kind of draft waits 7 days after a price change (Kevin's price test).` }
    }
    if (google) {
      const r = await requestChanges(ids.map((pid) => ({ store: it.store, product_id: pid, title: it.product, kind: "draft" as const, reason: `Product Actions: ${it.rule || "draft"}` })), BY)
      const bad = r.find((x) => x.status === "failed")
      if (bad) return { id: it.id, ok: false, status: "failed", msg: bad.error || "Draft failed" }
      const later = r.find((x) => x.status === "queued")
      if (later) return { id: it.id, ok: true, status: "queued", msg: `Feed room used: queued for ${later.planned_for}` }
      // In the queue from an earlier click: still live until there is room (audit, 22 Dec 2026: it said "Set to draft")
      if (feedOutcome(r) === "waiting") return { id: it.id, ok: true, status: "queued", msg: "Already queued: goes when there is feed room" }
      // Off the store before this click (owner, 23 Dec 2026): done, nothing changed
      const off = r.length && r.every((x) => x.status === "already") ? r[0].error : null
      return { id: it.id, ok: true, status: "applied", msg: off || "Set to draft" }
    }
    for (const pid of ids) await shopify(it.store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), status: "draft" } } })
    return { id: it.id, ok: true, status: "applied", msg: "Set to draft" }
  }

  // Back live (drafted while still selling): USAdrop's 28-32% COGS price first when there is one, then status → active.
  // Google stores go through requestChanges, so the 15%/20% feed rule counts the publish.
  // A bestseller duplicate that was made as a draft → live on every channel (owner, 16 Dec 2026), read back
  if (it.kind === "republish" && it.dup_live) {
    const pid = ids[0]
    const gid = `gid://shopify/Product/${pid}`
    const before = await liveState(it.store, gid)
    if (before.status === "ACTIVE" && before.channels.length) return { id: it.id, ok: true, status: "applied", msg: `Already live on ${before.channels.join(", ")}` }
    if (before.status !== "DRAFT") return { id: it.id, ok: false, status: "failed", msg: `Not a draft (status ${before.status.toLowerCase()}): left alone` }
    if (google) {
      const room = await feedRoom(it.store, pid, "publish", "target")
      if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
    }
    const sz = await fixDraftSizes(it.store, pid, it.product || null, true)
    if (!sz.ok) return { id: it.id, ok: false, status: "failed", msg: `Sizes not right, so it stays a draft: ${sz.msg}` }
    let priced: Priced | null = null
    if (google) {
      try { priced = await priceBeforeLive(it.store, pid) } catch (e) { return { id: it.id, ok: false, status: "failed", msg: `Not put live: ${errText(e)}` } }
    }
    await publishInShopify(it.store, gid)
    const st = await liveState(it.store, gid)
    if (st.status !== "ACTIVE" || !st.channels.length) return { id: it.id, ok: false, status: "failed", msg: `Read back: ${st.status.toLowerCase()}, on ${st.channels.length} channels` }
    await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "publish", old_value: "draft", new_value: "active", reason: "Product Actions: duplicate put live" }, BY).catch(() => {})
    return { id: it.id, ok: true, status: "applied", msg: `${priced ? `P${pricedText(priced).slice(1)} · l` : "L"}ive on ${st.channels.join(", ")}` }
  }
  if (it.kind === "republish") {
    const pid = ids[0]
    let note = ""
    // Wrong sizes are put right while it is still a draft (19 Dec 2026): no extra feed change, never live with them again
    const sz = await fixDraftSizes(it.store, pid, it.product || null, true)
    if (!sz.ok) return { id: it.id, ok: false, status: "failed", msg: `Sizes not right, so it stays a draft: ${sz.msg}` }
    // USAdrop priced it: the 28-32% COGS price first, in one change and whatever the page showed (owner, 24 Dec 2026: "if we
    // have usadrop quote we always need to reprice the product before putting it live"). It is still a draft, so there are no
    // steps, no 7-day wait and no feed change for the price; the going live is the one feed change.
    if (google) {
      let priced: Priced | null
      try { priced = await priceBeforeLive(it.store, pid) } catch (e) { return { id: it.id, ok: false, status: "failed", msg: `Not put live: ${errText(e)}` } }
      if (priced) note = `P${pricedText(priced).slice(1)}${await savePrice(ctx, { product_name: it.product, store: it.store, product_id: pid, price_live: true, old_price: priced.from, new_price: priced.to, change_pct: Math.round(((priced.to - priced.from) / priced.from) * 1000) / 10, rule: "back_live" })}`
      await fixDraftType(it.store, pid).catch(() => null)
    }
    if (google) {
      const r = await requestChanges([{ store: it.store, product_id: pid, title: it.product, kind: "publish" as const, reason: "Product Actions: back live (drafted while selling)" }], BY)
      const bad = r.find((x) => x.status === "failed")
      if (bad) return { id: it.id, ok: false, status: "failed", msg: `${note ? `${note} done, but ` : ""}publish failed: ${bad.error || "unknown"}` }
      if (r.some((x) => x.status === "queued")) return { id: it.id, ok: true, status: "queued", msg: `${note ? `${note}; ` : ""}live again on ${r[0].planned_for} (feed room used today)` }
      if (feedOutcome(r) === "waiting") return { id: it.id, ok: true, status: "queued", msg: `${note ? `${note}; ` : ""}live again: already queued, goes when there is feed room` }
    } else {
      // Live again = every sales channel and every catalog (owner, 17 Dec 2026)
      await publishEverywhere(it.store, pid)
    }
    return { id: it.id, ok: true, status: "applied", msg: `${note ? `${note} · ` : ""}live again` }
  }

  if (it.kind === "recheck") return recheckPage(it, ids[0])
  if (it.kind === "product_type") return setProductType(it, ids[0], google)
  if (it.kind === "sizes") return renameSizes(it, ids[0], google)
  if (it.kind === "remove_sizes") return removeSizes(it, ids[0], google)
  // Supplier out of stock (owner, 21 and 24 Dec 2026): the colour in every size, or the one variant, stops selling and
  // shows sold out; the product stays live. Normally stock-auto.ts did it already; approved here, its next run tells the
  // supplier in Slack and asks again later. A size the Drafting SOP takes out (its own reason) can draft the product.
  if (it.kind === "stock_offline") {
    const st = it.stock
    if (!st) return { id: it.id, ok: false, status: "failed", msg: "No colour or variant given" }
    const same = (a: string, b: string) => a.toLowerCase().replace(/\s+/g, " ").trim() === b.toLowerCase().replace(/\s+/g, " ").trim()
    const only = st.variant_ids?.length ? new Set(st.variant_ids) : null
    const pick = only ? (v: OfflineVariant) => only.has(v.id.split("/").pop() || "")
      : st.scope === "colour" && st.option
      ? (v: OfflineVariant) => v.selectedOptions.some((o) => o.name === st.option && o.value === st.value)
      : st.scope === "colour" ? () => true // no colour option: one colour only, so the whole product
      : (v: OfflineVariant) => same(v.title, st.value)
    if (!st.reason) {
      const r = await switchOff(it.store, ids[0], pick, offReason(st.value), BY, (x) => rememberOff({ store: it.store, product_id: ids[0], value: st.value, colour: st.scope === "colour", ...x, variants: x.changed, at: new Date().toISOString() }))
      if (!r.ok) return { id: it.id, ok: false, status: "failed", msg: r.error }
      const what = r.changed.map((v) => v.title).join(", ")
      return { id: it.id, ok: true, status: "applied", msg: what ? `Sold out in Shopify (read back): ${what}. The supplier hears it in Slack and is asked again later.` : "Already sold out in Shopify" }
    }
    const r = await takeOffline(it.store, ids[0], pick, st.reason, BY)
    return r.ok ? { id: it.id, ok: true, status: "applied", msg: r.what } : { id: it.id, ok: false, status: "failed", msg: r.error }
  }
  if (it.kind === "chart") {
    const gid = `gid://shopify/Product/${ids[0]}`
    const done = await relabelChart(it.store, gid)
    const left = await relabelChart(it.store, gid, true) // read back: nothing left to change
    if (left.length) return { id: it.id, ok: false, status: "failed", msg: `Read-back: chart still shows ${left.map((x) => x.from.join(", ")).join(" / ")}` }
    // Count today's chart fixes per store (owner, 15 Dec 2026: spread over a few days, CHARTS_PER_DAY a day)
    if (done.length) {
      const db = getServiceClient()
      const key = `charts-applied:${it.store}`
      const { data: row } = await db.from("sync_status").select("result").eq("key", key).maybeSingle()
      const r = (row?.result || {}) as { day?: string; n?: number; items?: { id: string; title: string; to: string }[] }
      const day = amsterdamDay()
      // Which products, so the Back-check can read their charts live again (owner, 15 Dec 2026)
      const items = [...(r.day === day ? r.items || [] : []).filter((x) => x.id !== ids[0]), { id: ids[0], title: it.product || ids[0], to: done.map((x) => x.to.join(", ")).join(" / ") }]
      await db.from("sync_status").upsert({ key, ran_at: new Date().toISOString(), ok: true, result: { day, n: (r.day === day ? r.n || 0 : 0) + 1, items } }, { onConflict: "key" })
    }
    return { id: it.id, ok: true, status: "applied", msg: done.length ? `Size chart: ${done.map((x) => x.to.join(", ")).join(" / ")}` : "Size chart already in format (or none)" }
  }

  if (it.kind === "ladder") {
    const { data: ladder, error } = await getServiceClient().from("price_ladders").select("*").eq("id", it.ladder_id).maybeSingle()
    if (error) return { id: it.id, ok: false, status: "failed", msg: `No step made: the ladder couldn't be read (${error.message}). Try again.` }
    if (!ladder) return { id: it.id, ok: false, status: "failed", msg: "Ladder not found" }
    // Only the step the page showed: the 07:45 run can have made it already (audit, 22 Dec 2026: two steps in one day)
    const asked = stepAsked(ladderStepsRounded(ladder.steps), ladder.current_step || 0, it.new_price)
    if (asked === "done") return { id: it.id, ok: true, status: "applied", msg: `Already done: the ladder is at ${Number(it.new_price).toFixed(2)} now` }
    if (asked === "changed") return { id: it.id, ok: false, status: "failed", msg: "No step made: the next step changed. Reload the page" }
    const r = await applyLadderStep(ladder, BY, "target")
    return { id: it.id, ok: r.ok, status: r.ok ? "applied" : "failed", msg: r.msg }
  }

  if (it.kind === "variants") {
    const target = Number(it.new_price)
    if (!(target > 0)) return { id: it.id, ok: false, status: "failed", msg: "No price to set" }
    const pid = ids[0]
    if (google) {
      // Fixing a broken live price (mixed variants / over 70% off) may use the room up to the 20% maximum
      // (owner, 11 Dec 2026: "add more"); every other batch change stays within the 15% target
      const room = await feedRoom(it.store, pid, "price", "hard")
      if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
    }
    const log = () => logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "price", old_value: it.old_price ? Number(it.old_price).toFixed(2) : null, new_value: target.toFixed(2), reason: "One price for every variant, max 70% off" }, BY)
    const extra = await setPriceLogged(it.store, pid, Number(it.old_price) || target, target, log, it.compare_at)
    if (google) await log()
    return { id: it.id, ok: true, status: "applied", msg: `All variants → ${target}${extra}` }
  }

  const oldP = Number(it.old_price), newP = Number(it.new_price)
  if (!(oldP > 0) || !(newP > 0)) return { id: it.id, ok: false, status: "failed", msg: "Old and new price needed" }
  // A page opened before the 18 Dec 2026 change still showed "COGS above 32%: straight to 30%" raises for products that
  // sold (owner: "if they got sales it should be price ladder right??"). Those now go in steps of max 10%, and a product
  // on a Price Ladder gets its next step from the ladder (07:45, by itself), so an old big raise is refused here.
  const pid = ids[0]
  const who: Who = { store: it.store, name: it.product || "", ids: [pid] }
  if (google && it.rule_id === "cogs_target") {
    // Also a ladder saved under the product's old name (audit, 22 Dec 2026)
    let onLadder: unknown[]
    try { onLadder = await laddersOf(who, ["active"]) }
    catch (e) { return { id: it.id, ok: false, status: "failed", msg: `Not changed: the running Price Ladders couldn't be read (${errText(e)}). Try again.` } }
    if (onLadder.length) return { id: it.id, ok: false, status: "failed", msg: "Not changed: it's on a Price Ladder, its next step goes to Shopify by itself (07:45, after 7 days if orders held). Reload Product Actions." }
    // One step to the next …4.95/…9.95 (at most 5.00) can be over 10% on a cheap product: allowed (21 Dec 2026)
    if (!stepAllowed(oldP, newP)) return { id: it.id, ok: false, status: "failed", msg: "Not changed: this is an old one-change raise. It sold, so it now goes in steps of max 10%. Reload Product Actions for step 1." }
  }
  // Owner, 18 Dec 2026 late ("Yes, cut them too"): the 28-32% fix goes both ways whatever the quote date, so a cut on a
  // product quoted before 18 Dec is no longer refused here
  const wait = await waitCheck(who, newP, !!it.urgent || !!it.no_sales)
  if (wait.stop) return { id: it.id, ok: false, status: "failed", msg: wait.stop }
  if (google) {
    // Batches never go over the store's 15% target (owner, 10 Dec 2026), not even up to the 20% maximum
    const room = await feedRoom(it.store, pid, "price", "target")
    if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
  }
  const log = () => logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "price", old_value: oldP.toFixed(2), new_value: newP.toFixed(2), reason: `Price Suggestions: ${it.rule || it.rule_id}` }, BY)
  const extra = await setPriceLogged(it.store, pid, oldP, newP, log)
  // Feed log straight after Shopify has it, so the feed % counts it whatever happens next (audit, 20 Dec 2026)
  if (google) await log()
  const multi = (it.all_steps?.length || 0) > 1 && it.target_price
  const saved = await savePrice(ctx, {
    product_name: it.product, store: it.store, product_id: pid, price_live: true, repeat: wait.repeat, old_price: oldP, new_price: newP,
    change_pct: Math.round(((newP - oldP) / oldP) * 1000) / 10, rule: it.rule_id || "manual",
    ...(it.urgent ? { urgent: true } : {}),
    ...(it.no_sales ? { no_sales: true } : {}),
    ...(multi ? { target_price: it.target_price, all_steps: it.all_steps } : {}),
  })
  return { id: it.id, ok: true, status: "applied", msg: `Price ${oldP} → ${newP}${extra}${saved}` }
}


// A missing or copied product type → the type the product's own title says (owner, 23 Dec 2026: full batches). Read again
// first: the title still says this type, nobody gave it a type of ours since, and no collection holds the product because
// of its old type (it would drop out of it). Only the type changes; read back from Shopify before it counts as done.
async function setProductType(it: ApplyItem, pid: string, google: boolean): Promise<ApplyResult> {
  const no = (msg: string): ApplyResult => ({ id: it.id, ok: false, status: "failed", msg })
  const to = (it.product_type || "").trim()
  if (!to) return no("Not changed: no product type given. Reload Product Actions.")
  type P = { title: string; status: string; productType: string; collections: { nodes: { title: string; ruleSet: { rules: { column: string }[] } | null }[] } }
  const { product: p } = (await gql(it.store, `query($id: ID!) { product(id: $id) { title status productType collections(first: 100) { nodes { title ruleSet { rules { column } } } } } }`, { id: `gid://shopify/Product/${pid}` })) as { product: P | null }
  if (!p) return no("Not changed: not found in Shopify. Reload Product Actions.")
  const from = p.productType.trim()
  if (from === to) return { id: it.id, ok: true, status: "applied", msg: `Already ${to} in Shopify` }
  if (p.status !== "ACTIVE") return no(`Not changed: the product is ${p.status.toLowerCase()} in Shopify. Reload Product Actions.`)
  if (typeFromTitle(p.title, it.store) !== to) return no("Not changed: its title is different now. Reload Product Actions.")
  if (!typeFix(p, it.store)) return no(`Not changed: its product type is ${from} now. Reload Product Actions.`)
  const by = p.collections.nodes.find((c) => c.ruleSet?.rules.some((r) => /TYPE|CATEGORY/.test(r.column)))
  if (by) return no(`Not changed: the collection "${by.title}" looks at the product type, so it could drop out of it.`)
  if (google) {
    const room = await feedRoom(it.store, pid, "settings", "target")
    if (!room.ok) return no(room.error)
  }
  await shopify(it.store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), product_type: to } } })
  if (google) await logFeedChange({ store: it.store, product_id: pid, title: p.title, kind: "settings", old_value: from || null, new_value: to, reason: `${TYPE_REASON}${from ? "copied from the competitor" : "missing"}, set from the title` }, BY)
  const { product: read } = await shopify<{ product: { product_type: string } }>(it.store, `products/${pid}.json?fields=id,product_type`)
  if (read.product_type !== to) return no(`Read back from Shopify: the product type is "${read.product_type || "empty"}", not "${to}"`)
  return { id: it.id, ok: true, status: "applied", msg: `Product type ${from ? `${from} → ` : ""}${to}` }
}

// "Product page unavailable" in Google (owner, 15 Dec 2026). Nothing is sent unless every flagged variant's page works
// now: it loads (200), stays on the product (no redirect to another page) and the variant is in stock. Then the
// product is touched in Shopify (a tag added and removed again, nothing else changes) so the feed app sends it to
// Google again and Google re-crawls the page. That is a feed change: the batch gives it a place in the store's 15%, so
// it's checked against the 20% maximum first and logged after, like every other change (owner, 19 Dec 2026: "feed &
// change is not working", the bar said 0 after 4 of these in Walsh & Farley).
async function recheckPage(it: ApplyItem, pid: string): Promise<ApplyResult> {
  const fail = (msg: string): ApplyResult => ({ id: it.id, ok: false, status: "failed", msg })
  const domain = ISSUE_DOMAINS[it.store]
  if (!domain) return fail("Not a Google store")
  const { data: rows } = await getServiceClient().from("gmc_issues").select("offer_id,issue_code").eq("store", it.store).eq("product_id", pid)
    .eq("severity", "DISAPPROVED").is("resolved_on", null)
  const vids = Array.from(new Set((rows || []).filter((r) => RECHECK_CODES.has(r.issue_code)).map((r) => String(r.offer_id).split("_").pop() || "").filter(Boolean)))
  if (!vids.length) return fail("Google no longer lists a page error for this product: nothing to send")
  const { product } = await shopify<{ product: { handle: string; status: string; tags: string; variants: { id: number }[] } }>(it.store, `products/${pid}.json?fields=handle,status,tags,variants`)
  if (product.status === "draft" || product.status === "archived") return { id: it.id, ok: true, status: "applied", msg: `Already ${product.status === "draft" ? "a draft" : "archived"} in Shopify: nothing to check` }
  if (product.status !== "active") return fail(`The product is ${product.status} in Shopify: put it live first, or leave it drafted`)
  const UA = { "User-Agent": "Mozilla/5.0 (compatible; pnl-dashboard page check)" }
  const js = await fetch(`https://${domain}/products/${product.handle}.js`, { headers: UA, cache: "no-store", signal: AbortSignal.timeout(20000) })
  if (!js.ok) return fail(`The product page doesn't load on ${domain} (HTTP ${js.status})`)
  const live = (await js.json()) as { variants: { id: number; available: boolean; title: string }[] }
  const problems: string[] = []
  for (const v of vids) {
    const sv = live.variants.find((x) => String(x.id) === v)
    if (!sv) { problems.push(`variant ${v} is no longer in the product`); continue }
    if (!sv.available) problems.push(`${sv.title} is out of stock`)
    const r = await fetch(`https://${domain}/products/${product.handle}?variant=${v}`, { headers: UA, cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(20000) })
    if (!r.ok) problems.push(`${sv.title}: page answers HTTP ${r.status}`)
    else if (!new URL(r.url).pathname.endsWith(`/products/${product.handle}`)) problems.push(`${sv.title}: page sends shoppers to ${new URL(r.url).pathname}`)
  }
  if (problems.length) return fail(`Not sent to Google, the page still has a problem: ${problems.join("; ")}`)
  const room = await feedRoom(it.store, pid, "settings", "hard")
  if (!room.ok) return fail(room.error)
  const tags = product.tags || ""
  await shopify(it.store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), tags: [tags, "gmc-recheck"].filter(Boolean).join(", ") } } })
  await shopify(it.store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), tags } } })
  await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "settings", old_value: `${vids.length} page${vids.length === 1 ? "" : "s"} unavailable in Google`, new_value: "sent to Google again (re-crawl)", reason: `${RECRAWL_REASON}${it.rule || "re-check product page with Google"}` }, BY)
  return { id: it.id, ok: true, status: "applied", msg: `All ${vids.length} flagged page${vids.length === 1 ? "" : "s"} load and are in stock; sent to Google again for a re-crawl (usually 1–3 days)` }
}

// A Shopify DRAFT's sizes in the store's one format (owner, 17 Dec 2026: the Product Importer's drafts kept the
// competitor's XXL / "S (UK 36)" / L, M, S order; the rule is "import right first time"). Only drafts: a live product's
// size change is a feed change and goes through Product Actions. Same rename as below (variant IDs kept, chart relabelled,
// read back). Nothing to do = ok.
export async function fixDraftSizes(store: string, pid: string, title: string | null, backLive = false): Promise<{ ok: boolean; changed: boolean; msg: string }> {
  const gid = `gid://shopify/Product/${pid}`
  const d = (await gql(store, `query($id: ID!) { product(id: $id) { title status options { name values } } }`, { id: gid })) as { product: { title: string; status: string; options: { name: string; values: string[] }[] } | null }
  if (!d.product) return { ok: false, changed: false, msg: "product not found in Shopify" }
  if (d.product.status !== "DRAFT") return { ok: true, changed: false, msg: `not a draft (${d.product.status.toLowerCase()}): size changes go through Product Actions` }
  let fix: { map: Record<string, string> } | null = sizeFixFor(d.product.options, store)
  const known = sizeTodoFor(store, pid, d.product.options)
  if (known?.kind === "numbers" && !known.optional) fix = { map: known.map }
  if (!fix) {
    // Shoes and other numbers: the store's own country, proven with the sizes of the product this one was copied from
    // (a label that already says AU can still be a UK number: 5 Dec 2026, 25 Helen Downey shoes)
    const src = (await productSources(store, [pid])).get(pid) || null
    const titles = [title || "", d.product.title, src?.title || ""]
    const c = await checkSource(store, titles, d.product.options, src)
    if (c?.v === "wrong" && !(c.foreign && backLive)) fix = { map: c.map }
    // A person named the country on the sizes (what the message below asks for), or it was live before: that stands
    else if (c?.v === "unsure" && !backLive && numberSizes(store, titles, d.product.options, {})) return { ok: false, changed: false, msg: unsureSizes(c) }
  }
  if (!fix) return { ok: true, changed: false, msg: "Sizes already in the store's format" }
  const r = await renameSizes({ id: `sizes|${store}|${pid}`, store, product: title, product_ids: [pid], kind: "sizes", size_map: fix.map, rule: "One size format" } as ApplyItem, pid, false)
  return { ok: r.ok, changed: r.ok, msg: r.msg }
}

// Takes sizes the competitor doesn't sell off a live product (owner, 19 Dec 2026). Shopify can't undo it, so first the
// removed variants are saved (sync_status "removed-sizes:<store>:<product>"), and a size that was bought in the last 60
// days stays: the supplier does deliver it, or the order still has to ship. Read back; 1 feed change.
async function removeSizes(it: ApplyItem, pid: string, google: boolean): Promise<ApplyResult> {
  const fail = (msg: string): ApplyResult => ({ id: it.id, ok: false, status: "failed", msg })
  const gid = `gid://shopify/Product/${pid}`
  type V = { id: string; title: string; price: string; compareAtPrice: string | null; sku: string | null; selectedOptions: { name: string; value: string }[] }
  type P = { options: { id: string; name: string; optionValues: { id: string; name: string }[] }[]; variants: { nodes: V[] } }
  const read = async () => ((await gql(it.store, `query($id: ID!) { product(id: $id) { options { id name optionValues { id name } } variants(first: 250) { nodes { id title price compareAtPrice sku selectedOptions { name value } } } } }`, { id: gid })) as { product: P | null }).product
  const p = await read()
  const opt = p?.options.find((o) => SIZE_OPTION.test(o.name))
  if (!p || !opt) return fail("The product has no size option")
  const before = opt.optionValues.map((v) => v.name)
  const off = new Set(it.remove || [])
  const keep = before.filter((x) => !off.has(x))
  const gone = p.variants.nodes.filter((v) => v.selectedOptions.some((o) => o.name === opt.name && off.has(o.value)))
  if (!gone.length) return { id: it.id, ok: true, status: "applied", msg: `Sizes already ${before.join(", ")}` }
  if (keep.length < 2) return fail("Fewer than 2 sizes would be left: change by hand")
  const ids = new Map(gone.map((v) => [v.id, v.title]))
  const bought: string[] = []
  type O = { orders: { nodes: { name: string; cancelledAt: string | null; lineItems: { nodes: { variant: { id: string } | null }[] } }[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } }
  for (let after: string | null = null, page = 0; page < 60; page++) {
    const d = (await gql(it.store, `query($q: String!, $a: String) { orders(first: 25, query: $q, after: $a) { nodes { name cancelledAt lineItems(first: 15) { nodes { variant { id } } } } pageInfo { hasNextPage endCursor } } }`, { q: `created_at:>=${new Date(Date.now() - 59 * 86400000).toISOString().slice(0, 10)}`, a: after })) as O
    for (const o of d.orders.nodes) if (!o.cancelledAt) for (const li of o.lineItems.nodes) if (li.variant && ids.has(li.variant.id)) bought.push(`${ids.get(li.variant.id)} in ${o.name}`)
    if (!d.orders.pageInfo.hasNextPage) break
    if (page === 59) return fail("Too many orders to check if these sizes were bought: nothing removed")
    after = d.orders.pageInfo.endCursor
  }
  if (bought.length) return fail(`Not removed, customers bought it in the last 60 days: ${bought.slice(0, 5).join(", ")}`)
  if (google) {
    const room = await feedRoom(it.store, pid, "title", "target")
    if (!room.ok) return fail(room.error)
  }
  const { error } = await getServiceClient().from("sync_status").upsert({ key: `removed-sizes:${it.store}:${pid}`, ran_at: new Date().toISOString(), ok: true, result: { title: it.product, before, variants: gone.map(({ id: _id, ...v }) => v) } }, { onConflict: "key" })
  if (error) return fail(`Nothing removed, the backup of these sizes couldn't be saved: ${error.message}`)
  const r = (await gql(it.store, `mutation($pid: ID!, $v: [ID!]!) { productVariantsBulkDelete(productId: $pid, variantsIds: $v) { userErrors { message } } }`, { pid: gid, v: gone.map((v) => v.id) })) as { productVariantsBulkDelete: { userErrors: { message: string }[] } }
  if (r.productVariantsBulkDelete.userErrors.length) return fail(`Shopify: ${r.productVariantsBulkDelete.userErrors.map((e) => e.message).join("; ")}`)
  // A size name without variants left on the option goes too
  let now = (await read())?.options.find((o) => o.id === opt.id)
  const empty = (now?.optionValues || []).filter((v) => off.has(v.name))
  if (empty.length) {
    await gql(it.store, `mutation($pid: ID!, $o: OptionUpdateInput!, $d: [ID!]) { productOptionUpdate(productId: $pid, option: $o, optionValuesToDelete: $d) { userErrors { message } } }`, { pid: gid, o: { id: opt.id }, d: empty.map((v) => v.id) }).catch(() => null)
    now = (await read())?.options.find((o) => o.id === opt.id)
  }
  const left = (now?.optionValues || []).map((v) => v.name)
  if (google) await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "title", old_value: before.join(", "), new_value: keep.join(", "), reason: "Size labels: sizes the competitor doesn't sell removed" }, BY)
  if (left.join("|") !== keep.join("|")) return fail(`Read-back: sizes are ${left.join(", ")}, expected ${keep.join(", ")}`)
  return { id: it.id, ok: true, status: "applied", msg: `Removed ${before.filter((x) => off.has(x)).join(", ")}; sizes are now ${left.join(", ")}` }
}

// One size format per store (owner, 15 Dec 2026): renames the size option's values (e.g. XXL → 2XL, "8/10 (S)" → S),
// puts them in the standard order (S, M, L, XL, 2XL…) and relabels the size chart rows ("S (UK 8/10)"). Variant IDs
// stay the same, so Google keeps each offer and its history; the size Google sees changes: 1 feed change.
// The new names are live before the order and the read-back: when one of those fails, the change still counts toward the
// 15% (31 Dec 2026: it was only logged at the very end, so a full day could go over the limit unseen).
async function renameSizes(it: ApplyItem, pid: string, google: boolean): Promise<ApplyResult> {
  const live: { count?: () => Promise<void> } = {}
  try {
    const r = await renameSizesIn(it, pid, google, live)
    if (!r.ok) await live.count?.()
    return r
  } catch (e) { await live.count?.(); throw e }
}
async function renameSizesIn(it: ApplyItem, pid: string, google: boolean, live: { count?: () => Promise<void> }): Promise<ApplyResult> {
  const fail = (msg: string): ApplyResult => ({ id: it.id, ok: false, status: "failed", msg })
  const map = it.size_map || {}
  const gid = `gid://shopify/Product/${pid}`
  const Q = `query($id: ID!) { product(id: $id) { options { id name optionValues { id name } } } }`
  type Opt = { id: string; name: string; optionValues: { id: string; name: string }[] }
  const read = async () => ((await gql(it.store, Q, { id: gid })) as { product: { options: Opt[] } | null }).product?.options || []
  const all = await read()
  const opt = all.find((o) => SIZE_OPTION.test(o.name))
  if (!opt) return fail("The product has no size option")
  // A number rename whose new names are also old names (AU 3 → AU 5, AU 5 → AU 7): only from exactly the checked sizes,
  // so running it twice never moves them twice
  const moves = Object.values(map).some((v) => map[v])
  if (moves && !opt.optionValues.every((v) => map[v.name])) {
    const done = new Set(Object.values(map))
    return opt.optionValues.every((v) => done.has(v.name)) ? { id: it.id, ok: true, status: "applied", msg: `Sizes already ${opt.optionValues.map((v) => v.name).join(", ")}` } : fail("The sizes changed since this was checked: change by hand")
  }
  const names = opt.optionValues.map((v) => map[v.name] || v.name)
  if (new Set(names).size !== names.length) return fail("Two sizes would get the same name: change by hand")
  const upd = opt.optionValues.filter((v) => map[v.name] && map[v.name] !== v.name).map((v) => ({ id: v.id, name: map[v.name] }))
  const order = sortSizes(names)
  let reorderSaid = ""
  const from = opt.optionValues.map((v) => v.name)
  const count = (sizes: string[]) => logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "title", old_value: from.join(", "), new_value: sizes.join(", "), reason: it.rule === RIGHT_NUMBER ? "Size labels: the right size numbers for this store's country" : "Size labels to the store's one size format" }, BY)
  const sizesNow = async () => (await read()).find((o) => o.id === opt.id)?.optionValues.map((v) => v.name) || []
  const reorder = order.some((n, i) => n !== names[i])
  if (upd.length || reorder) {
    if (google) {
      const room = await feedRoom(it.store, pid, "title", "target")
      if (!room.ok) return fail(room.error)
    }
    if (upd.length) {
      const M = `mutation($pid: ID!, $o: OptionUpdateInput!, $v: [OptionValueUpdateInput!]) { productOptionUpdate(productId: $pid, option: $o, optionValuesToUpdate: $v) { userErrors { field message } } }`
      const send = async (v: typeof upd) => ((await gql(it.store, M, { pid: gid, o: { id: opt.id }, v })) as { productOptionUpdate: { userErrors: { message: string }[] } }).productOptionUpdate.userErrors
      let err = await send(upd)
      if (err.length && moves) {
        // Shopify refuses a name another size still has: one at a time, starting at the end the numbers move to
        const at = new Map(opt.optionValues.map((v) => [v.name, v.id]))
        const left = [...upd]
        const moved: typeof upd = []
        for (err = []; left.length && !err.length;) {
          const taken = new Set(left.map((v) => v.id))
          const k = left.findIndex((v) => !at.has(v.name) || !taken.has(at.get(v.name)!))
          if (k < 0) { err = [{ message: "sizes swap names: change by hand" }]; break }
          const [v] = left.splice(k, 1)
          err = await send([v])
          if (!err.length) moved.push(v)
        }
        // Stopped halfway: put the moved ones back, last one first
        if (err.length) for (const v of moved.reverse()) await send([{ id: v.id, name: opt.optionValues.find((x) => x.id === v.id)!.name }])
      }
      if (err.length) return fail(`Shopify: ${err.map((e) => e.message).join("; ")}`)
      // With the sizes in the order Shopify has them now: the hourly back-check compares them in that order
      if (google) live.count = async () => { const now = await sizesNow().catch(() => [] as string[]); await count(now.length ? now : names) }
    }
    if (reorder) {
      const ids = order.map((n) => opt.optionValues[names.indexOf(n)].id)
      const R = `mutation($pid: ID!, $o: [OptionReorderInput!]!) { productOptionsReorder(productId: $pid, options: $o) { userErrors { field message } product { options { name optionValues { name } } } } }`
      // Shopify needs every option in the call: the others keep their own order
      // By name (ids alone are accepted but ignored by Shopify); the renamed sizes are read again first
      const cur = await read()
      const byId = new Map(cur.flatMap((x) => x.optionValues.map((v) => [v.id, v.name] as [string, string])))
      const o = cur.map((x) => ({ name: x.name, values: (x.id === opt.id ? ids.map((id) => byId.get(id) || "") : x.optionValues.map((v) => v.name)).map((name) => ({ name })) }))
      const r = (await gql(it.store, R, { pid: gid, o })) as { productOptionsReorder: { userErrors: { message: string }[]; product: { options: { name: string; optionValues: { name: string }[] }[] } | null } }
      const err = r.productOptionsReorder.userErrors
      if (err.length) return fail(`Shopify reorder: ${err.map((e) => e.message).join("; ")}`)
      reorderSaid = JSON.stringify({ sent: o, got: r.productOptionsReorder.product?.options.map((x) => [x.name, x.optionValues.map((v) => v.name)]) }).slice(0, 600)
      // Where the size order follows the variants' positions, the options call is ignored: put the variants in
      // order too (sizes S → 5XL, colour order kept within each size). Same variants and IDs, only positions move.
      const V = `query($id: ID!) { product(id: $id) { variants(first: 250) { nodes { id position selectedOptions { name value } } } } }`
      const vs = ((await gql(it.store, V, { id: gid })) as { product: { variants: { nodes: { id: string; position: number; selectedOptions: { name: string; value: string }[] }[] } } }).product.variants.nodes
      // Size first: Shopify lists each value where it first appears, so a size missing in the first colour (no Blue / L)
      // would otherwise end up last. The colour order stays as it is.
      const ranked = [...cur.filter((x) => x.id === opt.id), ...cur.filter((x) => x.id !== opt.id)]
      const rankOf = (v: (typeof vs)[number]) => ranked.map((x) => {
        const val = v.selectedOptions.find((so) => so.name === x.name)?.value || ""
        return x.id === opt.id ? order.indexOf(val) : x.optionValues.findIndex((ov) => ov.name === val)
      })
      const sorted = [...vs].sort((a, b) => { const ra = rankOf(a), rb = rankOf(b); for (let k = 0; k < ra.length; k++) if (ra[k] !== rb[k]) return ra[k] - rb[k]; return 0 })
      if (sorted.some((v, k) => v.id !== vs[k].id)) {
        const BR = `mutation($pid: ID!, $p: [ProductVariantPositionInput!]!) { productVariantsBulkReorder(productId: $pid, positions: $p) { userErrors { field message } } }`
        const br = (await gql(it.store, BR, { pid: gid, p: sorted.map((v, k) => ({ id: v.id, position: k + 1 })) })) as { productVariantsBulkReorder: { userErrors: { message: string }[] } }
        if (br.productVariantsBulkReorder.userErrors.length) return fail(`Shopify variant reorder: ${br.productVariantsBulkReorder.userErrors.map((e) => e.message).join("; ")}`)
      }
    }
  }
  // Read back from the live store before calling it done
  const now = await sizesNow()
  if (now.join("|") !== order.join("|")) return fail(`Read-back: sizes are ${now.join(", ")}, expected ${order.join(", ")}${reorderSaid ? ` · reorder: ${reorderSaid}` : ""}`)
  let chart = ""
  try {
    const c = await relabelChart(it.store, gid, false, map)
    chart = c.length ? `; size chart: ${c.map((x) => x.to.join(", ")).join(" / ")}` : "; size chart already in format (or none)"
  } catch (e) {
    chart = `; size chart NOT relabelled: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200)
  }
  live.count = undefined // counted here, once
  if (google && (upd.length || reorder)) await count(now)
  // A chart that still has the old numbers would point to the wrong size: never shown as done
  if (moves && chart.includes("NOT relabelled")) return fail(`Sizes ${from.join(", ")} → ${now.join(", ")}${chart}: change the chart by hand`)
  return { id: it.id, ok: true, status: "applied", msg: (upd.length || reorder ? `Sizes ${from.join(", ")} → ${now.join(", ")}` : "Sizes already in the store's format") + chart }
}
