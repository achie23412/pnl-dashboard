// Back-check (owner, 15 Dec 2026: "a section that backchecks if everything went through and it's all good"). Reads
// every product changed today (feed_changes, applied, today's Amsterdam day) live from the Shopify Admin API and checks
// that the change is really there:
//   price   every variant has the new price, one compare-at for all variants, at most 70% off
//   title   (size format) the size option shows exactly the new sizes, in that order
//   draft   the product is a draft
//   publish the product is live (a bestseller duplicate only has to exist: it's made as a draft)
//   chart   (size chart labels, from sync_status "charts-applied:<store>") the chart rows show S (UK 8/10) / S (US 4-6):
//           read again live, nothing left to relabel
// Read only: nothing in Shopify is changed.
import { NextRequest, NextResponse } from "next/server"
import { getRole } from "@/lib/auth-role"
import { getServiceClient } from "@/lib/supabase"
import { amsterdamDay, shopifyGql } from "@/lib/gmc-health"
import { SIZE_OPTION } from "@/lib/size-format"
import { MAX_OFF } from "@/lib/sale-cap"
import { relabelChart } from "@/lib/size-chart"

export const dynamic = "force-dynamic"
export const maxDuration = 60

type Change = { store: string; product_id: string; title: string | null; kind: string; new_value: string | null; reason: string | null; applied_at: string | null; created_by?: string | null }
type Live = { id: string; title: string; status: string; options: { name: string; values: string[] }[]; variants: { nodes: { price: string; compareAtPrice: string | null }[] } }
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
    if (/duplicate/i.test(c.reason || "")) return { ok: true, problem: null, live: `${status} (duplicate)` }
    return status === "active" ? { ok: true, problem: null, live: status } : { ok: false, problem: `status is ${status}, expected live`, live: status }
  }
  return { ok: true, problem: null, live: status }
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
  for (const c of (data || []) as Change[]) if (!/outside dashboard/i.test(c.created_by || "") && !/hourly check/i.test(c.reason || "") && c.product_id && /^\d+$/.test(String(c.product_id))) last.set(`${c.store}|${c.product_id}|${c.kind}`, c)
  const byStore: Record<string, Change[]> = {}
  for (const c of Array.from(last.values())) (byStore[c.store] ||= []).push(c)
  const rows: BackcheckRow[] = []
  const errors: string[] = []
  await Promise.all(Object.entries(byStore).map(async ([store, list]) => {
    const ids = Array.from(new Set(list.map((c) => String(c.product_id))))
    const live = new Map<string, Live>()
    for (let i = 0; i < ids.length; i += 50) {
      try {
        const d = await shopifyGql<{ nodes: (Live | null)[] }>(store,
          `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title status options { name values } variants(first: 100) { nodes { price compareAtPrice } } } } }`,
          { ids: ids.slice(i, i + 50).map((x) => `gid://shopify/Product/${x}`) })
        for (const n of d.nodes || []) if (n?.id) live.set(n.id.split("/").pop()!, n)
      } catch (e) {
        errors.push(`${store}: ${e instanceof Error ? e.message : String(e)}`)
        return
      }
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
  rows.sort((a, b) => Number(a.ok) - Number(b.ok) || a.store.localeCompare(b.store))
  const stores: Record<string, { checked: number; ok: number; problems: number }> = {}
  for (const r of rows) { const s = (stores[r.store] ||= { checked: 0, ok: 0, problems: 0 }); s.checked++; if (r.ok) s.ok++; else s.problems++ }
  return NextResponse.json({ day: amsterdamDay(), checked_at: new Date().toISOString(), stores, rows, errors })
}
