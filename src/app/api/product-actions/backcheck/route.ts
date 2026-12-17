// Back-check (owner, 15 Dec 2026: "a section that backchecks if everything went through and it's all good"). Reads
// every product changed today (feed_changes, applied, today's Amsterdam day) live from the Shopify Admin API and checks
// that the change is really there:
//   price   every variant has the new price, one compare-at for all variants, at most 70% off
//   title   (size format) the size option shows exactly the new sizes, in that order
//   draft   the product is a draft
//   publish the product is live (also an approved bestseller duplicate since 16 Dec 2026; older ones were drafts)
//   chart   (size chart labels, from sync_status "charts-applied:<store>") the chart rows show S (UK 8/10) / S (US 4-6):
//           read again live, nothing left to relabel
//   listing every checked product: the title and description must be clean (no "**", "Title:", "File Names", empty
//           description): a duplicate went out titled "**" on 16 Dec 2026 and the check still said OK
//   apply   (owner, 16 Dec 2026: "make it bulletproof") approved fixes of today's Approve-and-apply jobs that FAILED or
//           never finished are problems too: before, only changes that went through were checked, so two failed S&A
//           raises still showed "all OK"
// Anything that can't be checked (Shopify not readable, no product id) is a problem, never silently skipped.
// Read only: nothing in Shopify is changed.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { amsterdamDay, shopifyGql } from "@/lib/gmc-health"
import { SIZE_OPTION, sizeFixFor } from "@/lib/size-format"
import { MAX_OFF } from "@/lib/sale-cap"
import { relabelChart } from "@/lib/size-chart"
import { fixDraftSizes } from "@/lib/apply-items"

export const dynamic = "force-dynamic"
export const maxDuration = 60

type Change = { store: string; product_id: string; title: string | null; kind: string; new_value: string | null; reason: string | null; applied_at: string | null; created_by?: string | null }
type Live = { id: string; title: string; status: string; onlineStoreUrl: string | null; descriptionHtml: string | null; options: { name: string; values: string[] }[]; variants: { nodes: { price: string; compareAtPrice: string | null }[] } }
export type BackcheckRow = { store: string; product_id: string; title: string; kind: string; want: string; ok: boolean; problem: string | null; live: string }

const num = (v: unknown) => Number(v) || 0
const money = (n: number) => n.toFixed(2)

function check(c: Change, p: Live | null): { ok: boolean; problem: string | null; live: string } {
  if (!p) return { ok: false, problem: "product not found in Shopify", live: "-" }
  const vs = p.variants.nodes
  const prices = Array.from(new Set(vs.map((v) => money(num(v.price)))))
  const cmps = Array.from(new Set(vs.map((v) => (num(v.compareAtPrice) > 0 ? money(num(v.compareAtPrice)) : "none"))))
  const status = p.status.toLowerCase()
  if (c.kind === "price") {
    const want = money(num(c.new_value))
    const live = `${prices.join(" / ")}${cmps[0] !== "none" || cmps.length > 1 ? ` (compare-at ${cmps.join(" / ")})` : ""} · ${status}`
    if (prices.length > 1) return { ok: false, problem: `variants have different prices: ${prices.join(", ")}`, live }
    if (prices[0] !== want) return { ok: false, problem: `live price ${prices[0]}, expected ${want}`, live }
    if (cmps.length > 1) return { ok: false, problem: `variants have different compare-ats: ${cmps.join(", ")}`, live }
    const c0 = num(cmps[0])
    if (c0 > 0 && c0 <= num(want) + 0.005) return { ok: false, problem: `compare-at ${money(c0)} is not above the price ${want}`, live }
    if (c0 > 0 && 1 - num(want) / c0 > MAX_OFF + 0.005) return { ok: false, problem: `${Math.round((1 - num(want) / c0) * 100)}% off, more than 70%`, live }
    return { ok: true, problem: null, live }
  }
  if (c.kind === "title") {
    const o = p.options.find((x) => SIZE_OPTION.test(x.name))
    const want = (c.new_value || "").split(",").map((x) => x.trim()).filter(Boolean)
    const live = o ? o.values.join(", ") : "no size option"
    if (!o) return { ok: false, problem: "no size option", live }
    if (o.values.join("|") !== want.join("|")) return { ok: false, problem: `sizes are ${live}, expected ${want.join(", ")}`, live }
    return { ok: true, problem: null, live }
  }
  if (c.kind === "draft") return status === "draft" ? { ok: true, problem: null, live: status } : { ok: false, problem: `status is ${status}, expected draft`, live: status }
  if (c.kind === "publish") {
    // Old duplicates (before 16 Dec 2026) were made as drafts on purpose; from now on an approved duplicate must be live
    if (/duplicate made \(draft\)$/i.test(c.reason || "")) return { ok: true, problem: null, live: `${status} (duplicate, made as draft)` }
    if (status !== "active") return { ok: false, problem: `status is ${status}, expected live`, live: status }
    if (!p.onlineStoreUrl) return { ok: false, problem: "active but not on the Online Store sales channel", live: status }
    return { ok: true, problem: null, live: status }
  }
  return { ok: true, problem: null, live: status }
}

// A clean title and description (AI listing text that was not read right shows up as "**", "Title:", "File Names")
function listingProblem(p: Live): string | null {
  const t = p.title || ""
  const d = (p.descriptionHtml || "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
  if (!/[a-z]{3}/i.test(t)) return `title is "${t}"`
  if (/\*\*|^title:/i.test(t)) return `title has leftover AI text: "${t}"`
  if (!d) return "description is empty"
  if (/\*\*/.test(d)) return "description has ** (leftover AI formatting)"
  if (/file names:|^title:|^description:/i.test(d)) return "description has leftover AI text (Title / Description / File Names)"
  return null
}

export async function GET(_req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  const { data, error } = await getServiceClient().from("feed_changes")
    .select("store,product_id,title,kind,new_value,reason,applied_at,created_by")
    .eq("status", "applied").eq("planned_for", amsterdamDay()).order("applied_at", { ascending: true }).limit(2000)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // The last change of each kind per product is the one that must be live now
  const last = new Map<string, Change>()
  // Changes made in Shopify itself (found by the hourly check) aren't dashboard fixes: nothing to check
  const rows: BackcheckRow[] = []
  for (const c of (data || []) as Change[]) {
    if (/outside dashboard/i.test(c.created_by || "") || /hourly check/i.test(c.reason || "")) continue
    if (!c.product_id || !/^\d+$/.test(String(c.product_id))) {
      rows.push({ store: c.store, product_id: String(c.product_id || "-"), title: c.title || "-", kind: c.kind, want: c.new_value || c.kind, ok: false, problem: "no Shopify product id saved, so it can't be checked: check it by hand", live: "-" })
      continue
    }
    last.set(`${c.store}|${c.product_id}|${c.kind}`, c)
  }
  const byStore: Record<string, Change[]> = {}
  for (const c of Array.from(last.values())) (byStore[c.store] ||= []).push(c)
  const errors: string[] = []
  await Promise.all(Object.entries(byStore).map(async ([store, list]) => {
    const ids = Array.from(new Set(list.map((c) => String(c.product_id))))
    const live = new Map<string, Live>()
    for (let i = 0; i < ids.length; i += 50) {
      try {
        const d = await shopifyGql<{ nodes: (Live | null)[] }>(store,
          `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title status onlineStoreUrl descriptionHtml options { name values } variants(first: 100) { nodes { price compareAtPrice } } } } }`,
          { ids: ids.slice(i, i + 50).map((x) => `gid://shopify/Product/${x}`) })
        for (const n of d.nodes || []) if (n?.id) live.set(n.id.split("/").pop()!, n)
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        errors.push(`${store}: ${msg}`)
        // Not readable = not checked = a problem for every change of this store (never a silent "OK")
        for (const c of list) rows.push({ store, product_id: String(c.product_id), title: c.title || String(c.product_id), kind: c.kind, want: c.new_value || c.kind, ok: false, problem: `couldn't read Shopify: ${msg}`, live: "-" })
        return
      }
    }
    for (const id of ids) {
      const p = live.get(id)
      if (!p) continue
      const bad = listingProblem(p)
      const t = list.find((c) => String(c.product_id) === id)?.title
      rows.push({ store, product_id: id, title: p.title || t || id, kind: "listing", want: "clean title + description", ok: !bad, problem: bad, live: bad ? "-" : "clean" })
    }
    for (const c of list) {
      const p = live.get(String(c.product_id)) || null
      const r = check(c, p)
      rows.push({ store, product_id: String(c.product_id), title: p?.title || c.title || String(c.product_id), kind: c.kind, want: c.kind === "price" ? money(num(c.new_value)) : c.new_value || c.kind, ...r })
    }
  }))
  // Size chart labels applied today: read each chart again (dry run = only reads), nothing may be left to relabel
  const { data: chartRows } = await getServiceClient().from("sync_status").select("key,result").like("key", "charts-applied:%")
  await Promise.all((chartRows || []).map(async (row) => {
    const store = row.key.replace("charts-applied:", "")
    const v = row.result as { day?: string; items?: { id: string; title: string; to: string }[] } | null
    if (v?.day !== amsterdamDay()) return
    for (const it of v.items || []) {
      try {
        const left = await relabelChart(store, `gid://shopify/Product/${it.id}`, true)
        rows.push({ store, product_id: it.id, title: it.title, kind: "chart", want: it.to, ok: !left.length, problem: left.length ? `chart still shows ${left.map((x) => x.from.join(", ")).join(" / ")}` : null, live: left.length ? left.map((x) => x.from.join(", ")).join(" / ") : it.to })
      } catch (e) {
        rows.push({ store, product_id: it.id, title: it.title, kind: "chart", want: it.to, ok: false, problem: e instanceof Error ? e.message : String(e), live: "-" })
      }
    }
  }))
  // Approved today but not applied: failed, or still waiting in a job that stopped (sync_status "apply-run:<store>")
  const { data: runs } = await getServiceClient().from("sync_status").select("key,result").like("key", "apply-run:%")
  type RunItem = { id: string; kind: string; product: string | null; product_ids?: string[]; new_price?: number }
  type Run = { store?: string; results?: Record<string, { ok: boolean; msg: string }>; items?: RunItem[]; queued?: string[]; busy?: string[]; finished?: boolean; updated_at?: string; started_at?: string }
  const day = amsterdamDay()
  for (const row of runs || []) {
    const j = row.result as Run | null
    const store = j?.store || row.key.replace("apply-run:", "")
    const when = j?.updated_at || j?.started_at
    if (!j || !when || amsterdamDay(new Date(when)) !== day) continue
    const items = new Map((j.items || []).map((it) => [it.id, it]))
    const stuck = !j.finished && Date.now() - new Date(when).getTime() > 15 * 60_000
    const left = new Set([...(j.queued || []), ...(j.busy || [])])
    for (const [id, r] of Object.entries(j.results || {})) {
      if (r.ok) continue
      const it = items.get(id)
      rows.push({ store, product_id: it?.product_ids?.[0] || "-", title: it?.product || id, kind: "apply", want: it?.kind === "price" && it.new_price ? `price ${money(it.new_price)}` : it?.kind || "fix", ok: false, problem: `approved but NOT applied: ${r.msg || "failed"}`, live: "-" })
    }
    if (stuck) for (const id of Array.from(left)) {
      const it = items.get(id)
      rows.push({ store, product_id: it?.product_ids?.[0] || "-", title: it?.product || id, kind: "apply", want: it?.kind || "fix", ok: false, problem: "approved but the job stopped before it was applied", live: "-" })
    }
  }
  rows.sort((a, b) => Number(a.ok) - Number(b.ok) || a.store.localeCompare(b.store))
  const stores: Record<string, { checked: number; ok: number; problems: number }> = {}
  for (const r of rows) { const s = (stores[r.store] ||= { checked: 0, ok: 0, problems: 0 }); s.checked++; if (r.ok) s.ok++; else s.problems++ }
  return NextResponse.json({ day: amsterdamDay(), checked_at: new Date().toISOString(), stores, rows, errors })
}

// POST { store, products: [{ id, price }] } (owner, 17 Dec 2026: the 21 Shopify drafts made for C&C and S&A): a read-only
// check of new drafts, which aren't feed changes so GET doesn't see them: status draft, one price for all variants and it
// is the listing's price, one compare-at above the price and at most 70% off, the sizes in the store's one format, a
// clean title and description. Nothing in Shopify is changed.
export async function POST(req: NextRequest) {
  const role = await getRole()
  if (role !== "owner" && role !== "coach") return NextResponse.json({ error: "Not allowed" }, { status: 403 })
  const b = (await req.json().catch(() => null)) as { store?: string; products?: { id: string | number; price?: number | null }[]; fix_sizes?: boolean } | null
  const store = String(b?.store || "")
  const list = (b?.products || []).map((p) => ({ id: String(p.id).split("/").pop() || "", price: p.price ?? null })).filter((p) => /^\d+$/.test(p.id)).slice(0, 100)
  if (!store || !list.length) return NextResponse.json({ error: "Send { store, products: [{ id, price }] }" }, { status: 400 })
  // fix_sizes (owner only): DRAFTS whose sizes aren't in the store's format get them put right first (no feed change:
  // Google doesn't see drafts); live products are never touched here. Then everything is read and checked as usual.
  const fixed: Record<string, string> = {}
  if (b?.fix_sizes) {
    if (role !== "owner") return NextResponse.json({ error: "Only the owner can change sizes" }, { status: 403 })
    for (const p of list) {
      const r = await fixDraftSizes(store, p.id, null).catch((e) => ({ ok: false, changed: false, msg: e instanceof Error ? e.message : String(e) }))
      if (r.changed || !r.ok) fixed[p.id] = `${r.ok ? "" : "FAILED: "}${r.msg}`
    }
  }
  const live = new Map<string, Live>()
  try {
    for (let i = 0; i < list.length; i += 50) {
      const d = await shopifyGql<{ nodes: (Live | null)[] }>(store,
        `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title status onlineStoreUrl descriptionHtml options { name values } variants(first: 100) { nodes { price compareAtPrice } } } } }`,
        { ids: list.slice(i, i + 50).map((x) => `gid://shopify/Product/${x.id}`) })
      for (const n of d.nodes || []) if (n?.id) live.set(n.id.split("/").pop()!, n)
    }
  } catch (e) {
    return NextResponse.json({ error: `couldn't read Shopify: ${e instanceof Error ? e.message : String(e)}` }, { status: 502 })
  }
  const rows = list.map(({ id, price }) => {
    const p = live.get(id)
    if (!p) return { product_id: id, title: id, ok: false, problems: ["product not found in Shopify"], live: "-" }
    const problems: string[] = []
    const vs = p.variants.nodes
    const prices = Array.from(new Set(vs.map((v) => money(num(v.price)))))
    const cmps = Array.from(new Set(vs.map((v) => (num(v.compareAtPrice) > 0 ? money(num(v.compareAtPrice)) : "none"))))
    if (p.status !== "DRAFT") problems.push(`status is ${p.status.toLowerCase()}, expected draft`)
    if (prices.length > 1) problems.push(`variants have different prices: ${prices.join(", ")}`)
    else if (price != null && prices[0] !== money(num(price))) problems.push(`price ${prices[0]}, the listing says ${money(num(price))}`)
    if (cmps.length > 1) problems.push(`variants have different compare-ats: ${cmps.join(", ")}`)
    const c0 = num(cmps[0])
    if (cmps.length === 1 && c0 > 0) {
      if (c0 <= num(prices[0]) + 0.005) problems.push(`compare-at ${money(c0)} is not above the price ${prices[0]}`)
      else if (1 - num(prices[0]) / c0 > MAX_OFF + 0.005) problems.push(`${Math.round((1 - num(prices[0]) / c0) * 100)}% off, more than 70%`)
    }
    const size = p.options.find((o) => SIZE_OPTION.test(o.name))
    const fix = sizeFixFor(p.options)
    if (fix) problems.push(`sizes ${fix.from.join(", ")} are not in the store's format (${fix.to.join(", ")})`)
    const bad = listingProblem(p)
    if (bad) problems.push(bad)
    const off = c0 > 0 ? ` (compare-at ${money(c0)}, ${Math.round((1 - num(prices[0]) / c0) * 100)}% off)` : " (no compare-at)"
    return { product_id: id, title: p.title, ok: !problems.length, problems, live: `${prices.join(" / ")}${off} · ${p.status.toLowerCase()} · sizes ${size ? size.values.join(", ") : "none"}` }
  })
  return NextResponse.json({ store, checked_at: new Date().toISOString(), checked: rows.length, ok: rows.filter((r) => r.ok).length, rows, fixed })
}
