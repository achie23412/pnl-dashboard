// Shared by the Approve and apply button (api/product-actions/apply) and the background job (api/product-actions/job).
// "Approve and apply" on Product Actions → To do: makes the approved fixes in Shopify in one go.
//  - draft:  product status → draft (Google stores go through requestChanges, so the 15%/20% feed rule counts it)
//  - price:  every variant to the new price; compare-at kept while higher, cleared once the new price reaches it
//            (moves with the price, same % off, max 70%: lib/sale-cap.ts); saved like Apply on the Prices tab (7-day wait, ladders)
//  - ladder: same price change to the ladder's next step, then the ladder moves one step
//  - variants: every variant to one price, compare-at lowered to max 70% off (owner, 11 Dec 2026)
//  - recheck: Google couldn't open the product page (landing_page_error): check every flagged variant's page live,
//             then send the product to Google again (tag added and removed in Shopify, which the feed app syncs)
//  - duplicate: a bestseller copied into a new DRAFT product at ~30% COGS (lib/product-duplicate.ts, Kevin)
// Owner only. Google rejections and listing fixes are not in here: those need a person.
import { shopify, requestChanges, feedRoom, logFeedChange, isGoogleStore, amsterdamDay } from "@/lib/gmc-health"
import { findProductIds, setPrice, applyLadderStep } from "@/lib/product-apply"
import { createBestsellerDuplicate } from "@/lib/product-duplicate"
import { publishInShopify, liveState } from "@/lib/listing-workflow"
import { publishEverywhere } from "@/lib/product-settings"
import { getServiceClient } from "@/lib/supabase"
import { isNewQuote } from "@/lib/sale-cap"
import { RECHECK_CODES, type ApplyPayload } from "@/lib/product-alerts"
import { ISSUE_DOMAINS } from "@/lib/supplier-issues"
import { gql } from "@/lib/variant-images"
import { SIZE_OPTION, sortSizes, sizeFixFor } from "@/lib/size-format"
import { relabelChart } from "@/lib/size-chart"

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

export async function applyOne(ctx: ApplyCtx, it: ApplyItem): Promise<ApplyResult> {
  if (it.kind === "duplicate") {
    if (!isGoogleStore(it.store) || !it.product || !(Number(it.new_price) > 0)) return { id: it.id, ok: false, status: "failed", msg: "Duplicates are for Google store products with a price" }
    const ids0 = await findProductIds(it.store, it.product, [])
    if (ids0.length) {
      const room = await feedRoom(it.store, ids0[0], "publish", "target")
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
      return { id: it.id, ok: false, status: "failed", msg: `Draft made but NOT live: ${e instanceof Error ? e.message : String(e)} · ${d.url}` }
    }
    await logFeedChange({ store: it.store, product_id: dpid, title: d.title, kind: "publish", old_value: null, new_value: String(it.new_price), reason: "Bestseller duplicate made and published" }, BY).catch(() => {})
    return { id: it.id, ok: true, status: "applied", msg: `Live (${live}): ${d.title}${d.aiPhotos ? ` · + ${d.aiPhotos} new angle${d.aiPhotos === 1 ? "" : "s"} by ${d.aiBy}` : ""}${d.aiNote ? ` · ${d.aiNote}` : ""} · ${d.url}` }
  }
  const ids = await findProductIds(it.store, it.product, it.product_ids || [])
  if (!ids.length) return { id: it.id, ok: false, status: "failed", msg: "Product not found in Shopify by its title" }
  const google = isGoogleStore(it.store)

  if (it.kind === "draft") {
    if (google) {
      const r = await requestChanges(ids.map((pid) => ({ store: it.store, product_id: pid, title: it.product, kind: "draft" as const, reason: `Product Actions: ${it.rule || "draft"}` })), BY)
      const bad = r.find((x) => x.status === "failed")
      if (bad) return { id: it.id, ok: false, status: "failed", msg: bad.error || "Draft failed" }
      if (r.some((x) => x.status === "queued")) return { id: it.id, ok: true, status: "queued", msg: `Feed room used: queued for ${r[0].planned_for}` }
      return { id: it.id, ok: true, status: "applied", msg: "Set to draft" }
    }
    for (const pid of ids) await shopify(it.store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), status: "draft" } } })
    return { id: it.id, ok: true, status: "applied", msg: "Set to draft" }
  }

  // Back live (drafted while still selling): the 30% COGS price first when there is one, then status → active.
  // Google stores go through requestChanges, so the 15%/20% feed rule counts the publish (and the price change).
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
    await publishInShopify(it.store, gid)
    const st = await liveState(it.store, gid)
    if (st.status !== "ACTIVE" || !st.channels.length) return { id: it.id, ok: false, status: "failed", msg: `Read back: ${st.status.toLowerCase()}, on ${st.channels.length} channels` }
    await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "publish", old_value: "draft", new_value: "active", reason: "Product Actions: duplicate put live" }, BY).catch(() => {})
    return { id: it.id, ok: true, status: "applied", msg: `Live on ${st.channels.join(", ")}` }
  }
  if (it.kind === "republish") {
    const pid = ids[0]
    let note = ""
    const oldP = Number(it.old_price), newP = Number(it.new_price)
    if (oldP > 0 && newP > 0) {
      if (google) {
        const room = await feedRoom(it.store, pid, "price", "target")
        if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
      }
      note = await setPrice(it.store, pid, oldP, newP)
      await internal(ctx, "/api/price-suggestions", "POST", { product_name: it.product, store: it.store, old_price: oldP, new_price: newP, change_pct: Math.round(((newP - oldP) / oldP) * 1000) / 10, rule: it.rule_id || "manual" })
      if (google) await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "price", old_value: oldP.toFixed(2), new_value: newP.toFixed(2), reason: `Back live: ${it.rule || it.rule_id}` }, BY)
    }
    if (google) {
      const r = await requestChanges([{ store: it.store, product_id: pid, title: it.product, kind: "publish" as const, reason: "Product Actions: back live (drafted while selling)" }], BY)
      const bad = r.find((x) => x.status === "failed")
      if (bad) return { id: it.id, ok: false, status: "failed", msg: `${newP > 0 ? `Price ${oldP} → ${newP} done, but ` : ""}publish failed: ${bad.error || "unknown"}` }
      if (r.some((x) => x.status === "queued")) return { id: it.id, ok: true, status: "queued", msg: `${newP > 0 ? `Price ${oldP} → ${newP}${note}; ` : ""}live again on ${r[0].planned_for} (feed room used today)` }
    } else {
      // Live again = every sales channel and every catalog (owner, 17 Dec 2026)
      await publishEverywhere(it.store, pid)
    }
    return { id: it.id, ok: true, status: "applied", msg: `${newP > 0 ? `Price ${oldP} → ${newP}${note} · ` : ""}live again` }
  }

  if (it.kind === "recheck") return recheckPage(it, ids[0])
  if (it.kind === "sizes") return renameSizes(it, ids[0], google)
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
    const { data: ladder } = await getServiceClient().from("price_ladders").select("*").eq("id", it.ladder_id).single()
    if (!ladder) return { id: it.id, ok: false, status: "failed", msg: "Ladder not found" }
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
    const extra = await setPrice(it.store, pid, Number(it.old_price) || target, target, it.compare_at)
    if (google) await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "price", old_value: it.old_price ? Number(it.old_price).toFixed(2) : null, new_value: target.toFixed(2), reason: "One price for every variant, max 70% off" }, BY)
    return { id: it.id, ok: true, status: "applied", msg: `All variants → ${target}${extra}` }
  }

  const oldP = Number(it.old_price), newP = Number(it.new_price)
  if (!(oldP > 0) || !(newP > 0)) return { id: it.id, ok: false, status: "failed", msg: "Old and new price needed" }
  // A page opened before the 18 Dec 2026 change still showed "COGS above 32%: straight to 30%" raises for products that
  // sold (owner: "if they got sales it should be price ladder right??"). Those now go in steps of max 10%, and a product
  // on a Price Ladder gets its next step from the ladder (07:45, by itself), so an old big raise is refused here.
  if (google && it.rule_id === "cogs_target") {
    const { data: onLadder } = await getServiceClient().from("price_ladders").select("id").eq("store", it.store).eq("product_name", it.product || "").eq("status", "active").limit(1)
    if (onLadder?.length) return { id: it.id, ok: false, status: "failed", msg: "Not changed: it's on a Price Ladder, its next step goes to Shopify by itself (07:45, after 7 days if orders held). Reload Product Actions." }
    if (Math.abs(newP / oldP - 1) > 0.105) return { id: it.id, ok: false, status: "failed", msg: "Not changed: this is an old one-change raise. It sold, so it now goes in steps of max 10%. Reload Product Actions for step 1." }
  }
  // Owner, 18 Dec 2026 ("Only new quotes get repriced"): the 28-32% fix is only for a first USAdrop price from 18 Dec on.
  // A card from a page opened before that (e.g. C&C Slim Fit Everyday Jeans, quoted 13 Dec) is refused here.
  if (google && (it.rule_id === "cogs_target" || it.rule_id === "no_sales")) {
    const { data: q } = await getServiceClient().from("usadrop_prices").select("product_id, updated_at, updated_by").eq("store", it.store).in("product_id", ids.length ? ids : ["-"])
    const row = (q || []).find((r) => r.product_id === ids[0]) || (q || [])[0]
    // Owner, 18 Dec 2026 evening ("ok do what kevin said"): an older quote may go UP (COGS above 32%), never down
    if (row && !isNewQuote(row) && !(newP > oldP)) return { id: it.id, ok: false, status: "failed", msg: "Not changed: a price cut for a product quoted before 18 Dec (the price stays; Kevin never said to lower prices). Reload Product Actions." }
  }
  const pid = ids[0]
  if (google) {
    // Batches never go over the store's 15% target (owner, 10 Dec 2026), not even up to the 20% maximum
    const room = await feedRoom(it.store, pid, "price", "target")
    if (!room.ok) return { id: it.id, ok: false, status: "failed", msg: room.error }
  }
  const extra = await setPrice(it.store, pid, oldP, newP)
  {
    const multi = (it.all_steps?.length || 0) > 1 && it.target_price
    await internal(ctx, "/api/price-suggestions", "POST", {
      product_name: it.product, store: it.store, old_price: oldP, new_price: newP,
      change_pct: Math.round(((newP - oldP) / oldP) * 1000) / 10, rule: it.rule_id || "manual",
      ...(it.urgent ? { urgent: true } : {}),
      ...(it.no_sales ? { no_sales: true } : {}),
      ...(multi ? { target_price: it.target_price, all_steps: it.all_steps } : {}),
    })
  }
  if (google) await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "price", old_value: oldP.toFixed(2), new_value: newP.toFixed(2), reason: `Price Suggestions: ${it.rule || it.rule_id}` }, BY)
  return { id: it.id, ok: true, status: "applied", msg: `Price ${oldP} → ${newP}${extra}` }
}


// "Product page unavailable" in Google (owner, 15 Dec 2026). Nothing is sent unless every flagged variant's page works
// now: it loads (200), stays on the product (no redirect to another page) and the variant is in stock. Then the
// product is touched in Shopify (a tag added and removed again, nothing else changes) so the feed app sends it to
// Google again and Google re-crawls the page. Not a feed change (no price, title, photo or status changes).
async function recheckPage(it: ApplyItem, pid: string): Promise<ApplyResult> {
  const fail = (msg: string): ApplyResult => ({ id: it.id, ok: false, status: "failed", msg })
  const domain = ISSUE_DOMAINS[it.store]
  if (!domain) return fail("Not a Google store")
  const { data: rows } = await getServiceClient().from("gmc_issues").select("offer_id,issue_code").eq("store", it.store).eq("product_id", pid)
    .eq("severity", "DISAPPROVED").is("resolved_on", null)
  const vids = Array.from(new Set((rows || []).filter((r) => RECHECK_CODES.has(r.issue_code)).map((r) => String(r.offer_id).split("_").pop() || "").filter(Boolean)))
  if (!vids.length) return fail("Google no longer lists a page error for this product: nothing to send")
  const { product } = await shopify<{ product: { handle: string; status: string; tags: string; variants: { id: number }[] } }>(it.store, `products/${pid}.json?fields=handle,status,tags,variants`)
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
  const tags = product.tags || ""
  await shopify(it.store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), tags: [tags, "gmc-recheck"].filter(Boolean).join(", ") } } })
  await shopify(it.store, `products/${pid}.json`, { method: "PUT", body: { product: { id: Number(pid), tags } } })
  return { id: it.id, ok: true, status: "applied", msg: `All ${vids.length} flagged page${vids.length === 1 ? "" : "s"} load and are in stock; sent to Google again for a re-crawl (usually 1–3 days)` }
}

// A Shopify DRAFT's sizes in the store's one format (owner, 17 Dec 2026: the Product Importer's drafts kept the
// competitor's XXL / "S (UK 36)" / L, M, S order; the rule is "import right first time"). Only drafts: a live product's
// size change is a feed change and goes through Product Actions. Same rename as below (variant IDs kept, chart relabelled,
// read back). Nothing to do = ok.
export async function fixDraftSizes(store: string, pid: string, title: string | null): Promise<{ ok: boolean; changed: boolean; msg: string }> {
  const gid = `gid://shopify/Product/${pid}`
  const d = (await gql(store, `query($id: ID!) { product(id: $id) { status options { name values } } }`, { id: gid })) as { product: { status: string; options: { name: string; values: string[] }[] } | null }
  if (!d.product) return { ok: false, changed: false, msg: "product not found in Shopify" }
  if (d.product.status !== "DRAFT") return { ok: true, changed: false, msg: `not a draft (${d.product.status.toLowerCase()}): size changes go through Product Actions` }
  const fix = sizeFixFor(d.product.options)
  if (!fix) return { ok: true, changed: false, msg: "Sizes already in the store's format (or not letter sizes)" }
  const r = await renameSizes({ id: `sizes|${store}|${pid}`, store, product: title, product_ids: [pid], kind: "sizes", size_map: fix.map, rule: "One size format" } as ApplyItem, pid, false)
  return { ok: r.ok, changed: r.ok, msg: r.msg }
}

// One size format per store (owner, 15 Dec 2026): renames the size option's values (e.g. XXL → 2XL, "8/10 (S)" → S),
// puts them in the standard order (S, M, L, XL, 2XL…) and relabels the size chart rows ("S (UK 8/10)"). Variant IDs
// stay the same, so Google keeps each offer and its history; the size Google sees changes: 1 feed change.
async function renameSizes(it: ApplyItem, pid: string, google: boolean): Promise<ApplyResult> {
  const fail = (msg: string): ApplyResult => ({ id: it.id, ok: false, status: "failed", msg })
  const map = it.size_map || {}
  const gid = `gid://shopify/Product/${pid}`
  const Q = `query($id: ID!) { product(id: $id) { options { id name optionValues { id name } } } }`
  type Opt = { id: string; name: string; optionValues: { id: string; name: string }[] }
  const read = async () => ((await gql(it.store, Q, { id: gid })) as { product: { options: Opt[] } | null }).product?.options || []
  const all = await read()
  const opt = all.find((o) => SIZE_OPTION.test(o.name))
  if (!opt) return fail("The product has no size option")
  const names = opt.optionValues.map((v) => map[v.name] || v.name)
  if (new Set(names).size !== names.length) return fail("Two sizes would get the same name: change by hand")
  const upd = opt.optionValues.filter((v) => map[v.name] && map[v.name] !== v.name).map((v) => ({ id: v.id, name: map[v.name] }))
  const order = sortSizes(names)
  let reorderSaid = ""
  const reorder = order.some((n, i) => n !== names[i])
  if (upd.length || reorder) {
    if (google) {
      const room = await feedRoom(it.store, pid, "title", "target")
      if (!room.ok) return fail(room.error)
    }
    if (upd.length) {
      const M = `mutation($pid: ID!, $o: OptionUpdateInput!, $v: [OptionValueUpdateInput!]) { productOptionUpdate(productId: $pid, option: $o, optionValuesToUpdate: $v) { userErrors { field message } } }`
      const r = (await gql(it.store, M, { pid: gid, o: { id: opt.id }, v: upd })) as { productOptionUpdate: { userErrors: { message: string }[] } }
      const err = r.productOptionUpdate.userErrors
      if (err.length) return fail(`Shopify: ${err.map((e) => e.message).join("; ")}`)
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
  const now = (await read()).find((o) => o.id === opt.id)?.optionValues.map((v) => v.name) || []
  if (now.join("|") !== order.join("|")) return fail(`Read-back: sizes are ${now.join(", ")}, expected ${order.join(", ")}${reorderSaid ? ` · reorder: ${reorderSaid}` : ""}`)
  let chart = ""
  try {
    const c = await relabelChart(it.store, gid)
    chart = c.length ? `; size chart: ${c.map((x) => x.to.join(", ")).join(" / ")}` : "; size chart already in format (or none)"
  } catch (e) {
    chart = `; size chart NOT relabelled: ${e instanceof Error ? e.message : String(e)}`.slice(0, 200)
  }
  const from = opt.optionValues.map((v) => v.name)
  if (google && (upd.length || reorder)) await logFeedChange({ store: it.store, product_id: pid, title: it.product, kind: "title", old_value: from.join(", "), new_value: now.join(", "), reason: "Size labels to the store's one size format" }, BY)
  return { id: it.id, ok: true, status: "applied", msg: (upd.length || reorder ? `Sizes ${from.join(", ")} → ${now.join(", ")}` : "Sizes already in the store's format") + chart }
}
