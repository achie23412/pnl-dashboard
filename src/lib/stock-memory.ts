// What the out-of-stock automation remembers (server only; used by stock-auto.ts and supplier-stock.ts):
//  - the "stock" cases: what was turned off, in which store, and when it went on again
//  - every "sold out" / "on sale" change the dashboard made in a store (feed_changes; Lumé has none, its cases do)
//  - sync_status "stock-auto": supplier messages that need nothing any more (done), and why something couldn't go (failed)
//  - sync_status "stock-off:…": one row per change, written right before Shopify changes and removed when its Slack message
//    is made. So nothing goes off without a message, also when the run is stopped, and for Lumé (no feed_changes)
import { getServiceClient } from "./supabase"
import type { Case } from "./slack-cases"
import { momentsOf, WHOLE, type Moment, type OffStore } from "./stock-auto-rules"

const KEY = "stock-auto"
const KEEP_DAYS = 60
const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString()

export type Failed = { why: string; at: string; stuck?: boolean } // stuck = Shopify kept selling it: tried again after a day
export type StockState = { done: Record<string, string>; failed: Record<string, Failed> }
export type SwitchRow = { id: number; store: string; product_id: string; title: string | null; new_value: string; reason: string | null; applied_at: string }

export async function loadStockState(): Promise<StockState> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").eq("key", KEY).maybeSingle()
  if (error) throw new Error(`Out-of-stock memory couldn't be read: ${error.message}`)
  const r = (data?.result || {}) as Partial<StockState>
  return { done: r.done || {}, failed: r.failed || {} }
}
export async function saveStockState(s: StockState, extra: Record<string, unknown> = {}) {
  const old = ago(KEEP_DAYS + 7)
  const done = Object.fromEntries(Object.entries(s.done).filter(([, at]) => at > old))
  const failed = Object.fromEntries(Object.entries(s.failed).filter(([, f]) => f.at > ago(2)))
  const { error } = await getServiceClient().from("sync_status").upsert({ key: KEY, ran_at: new Date().toISOString(), ok: true, result: { ...extra, done, failed } }, { onConflict: "key" })
  if (error) throw new Error(`Out-of-stock memory couldn't be saved: ${error.message}`)
}

// What is about to go off (see "stock-off:…" above)
export type Pending = { store: string; product_id: string; title: string; handle: string; value: string; colour: boolean; variants: { id: string; title: string; tracked?: boolean }[]; at: string }
const OFF = "stock-off:"
const offKey = (p: Pick<Pending, "store" | "product_id" | "value">) => `${OFF}${p.store}|${p.product_id}|${p.value}`
export async function rememberOff(p: Pending) {
  const { error } = await getServiceClient().from("sync_status").upsert({ key: offKey(p), ran_at: p.at, ok: true, result: p }, { onConflict: "key" })
  if (error) throw new Error(`nothing changed: it couldn't be written down first (${error.message})`)
}
export async function forgetOff(p: Pick<Pending, "store" | "product_id" | "value">) {
  const { error } = await getServiceClient().from("sync_status").delete().eq("key", offKey(p))
  if (error) throw new Error(`Out-of-stock memory couldn't be cleaned: ${error.message}`)
}
export async function pendingOffs(): Promise<Pending[]> {
  const { data, error } = await getServiceClient().from("sync_status").select("result").like("key", `${OFF}%`).limit(1000)
  if (error) throw new Error(`Out-of-stock memory couldn't be read: ${error.message}`)
  return ((data || []) as { result: Pending }[]).map((r) => r.result)
}

// USAdrop Issues: what this automation already turned off, so Keano isn't asked to take it offline again. issue id → since
export async function offByIssue(issues: { id: number; store: string; product_id: string | null; variant: string | null; problem: string }[]): Promise<Record<number, string>> {
  const oos = issues.filter((i) => i.problem === "Out of stock" && i.product_id)
  if (!oos.length) return {}
  const open = (await stockCases()).filter((c) => !c.closed_at)
  const same = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim()
  const out: Record<number, string> = {}
  for (const i of oos) {
    const offs = open.flatMap((c) => offsOf(c).filter((o) => !o.on_at && o.store === i.store && o.product_id === String(i.product_id)).map((o) => ({ ...o, value: String(c.data.value) })))
    const names = (i.variant || "").split(/\s*[,，;]\s*/).filter(Boolean)
    const at = (n: string) => offs.find((o) => o.value === WHOLE || same(o.value) === same(n) || o.variants.some((v) => same(v.title) === same(n)))?.off_at
    if (names.length && names.every(at)) out[i.id] = at(names[0])!
  }
  return out
}

// Every stock case, open and closed, newest first
export async function stockCases(): Promise<Case[]> {
  const { data, error } = await getServiceClient().from("slack_cases").select("*").eq("kind", "stock").order("opened_at", { ascending: false }).limit(1000)
  if (error) throw new Error(`Out-of-stock cases couldn't be read: ${error.message}`)
  return (data || []) as Case[]
}

// "sold out: …" and "on sale: …" changes of the last 60 days, newest first
export async function switchRows(): Promise<{ off: SwitchRow[]; on: SwitchRow[] }> {
  const read = async (like: string) => {
    const { data, error } = await getServiceClient().from("feed_changes").select("id,store,product_id,title,new_value,reason,applied_at")
      .eq("status", "applied").gte("applied_at", ago(KEEP_DAYS)).like("new_value", like).order("applied_at", { ascending: false }).limit(1000)
    if (error) throw new Error(`Feed changes couldn't be read: ${error.message}`)
    return ((data || []) as SwitchRow[]).map((r) => ({ ...r, product_id: String(r.product_id), applied_at: new Date(r.applied_at).toISOString() }))
  }
  const [off, on] = await Promise.all([read("sold out: %"), read("on sale: %")])
  return { off, on }
}

export const offsOf = (c: Pick<Case, "data">) => ((c.data.offs as OffStore[] | undefined) || [])
export const caseMoments = (cases: Case[]): Moment[] => cases.flatMap((c) => momentsOf(offsOf(c)))
