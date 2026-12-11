// COGS above 32% → Slack (server only). Owner, 11 Dec 2026: the supplier is asked automatically in its own price
// channel (USAdrop → #usadrop-price-deductions for stores that switched, ShipGoods → #price-deductions for Lumé and
// older orders). One message per product, worst COGS first, max 5 per day so the supplier isn't flooded.
// It uses the same follow-up row as the volume asks (cs_product_flags kind "price", status "asked"), so
// syncPriceSlack reads the supplier's thread reply back (Agreed + new price) and reminds once after 48 hours.
import { getServiceClient } from "./supabase"
import { postText } from "./coach-report"
import { loadUsadropSwitch, hasSwitched } from "./usadrop-switch"
import { cogsHighProducts, type IssueInput } from "./issue-todos"
import { PRICE_REPLY_HOURS, type PriceData } from "./price-deductions"
import { channelId, channelName } from "./slack-channels"

const MAX_PER_DAY = 5
const usd = (n: number) => `$${n.toFixed(2)}`
const now = () => new Date().toISOString()
type Flag = { store: string; product_title: string; status: string; note: string | null; data: (PriceData & Record<string, unknown>) | null }

export async function runCogsSlack(origin: string, headers: Record<string, string>, max = MAX_PER_DAY): Promise<{ posted: number; waiting: number; errors: string[] }> {
  if (!process.env.SLACK_BOT_TOKEN) return { posted: 0, waiting: 0, errors: ["SLACK_BOT_TOKEN not set in Vercel"] }
  const res = await fetch(`${origin}/api/supplier-data`, { headers, cache: "no-store" })
  const j = (await res.json().catch(() => null)) as (NonNullable<IssueInput["supplier"]> & { stale?: boolean; error?: string }) | null
  if (!res.ok || !j) throw new Error(j?.error || `supplier-data HTTP ${res.status}`)
  if (j.stale) throw new Error("Supplier data is stale (ShipGoods didn't answer); try again next run")

  const db = getServiceClient()
  const today = now().slice(0, 10)
  const { data: rows, error } = await db.from("cs_product_flags").select("store,product_title,status,note,data").eq("kind", "price")
  if (error) throw new Error(error.message)
  const flags = (rows || []) as Flag[]
  const flagOf = new Map(flags.map((f) => [`${f.store}|${String(f.product_title).trim().toLowerCase()}`, f]))
  // Already asked (by volume or COGS) and still open, or agreed: not again
  const list = cogsHighProducts(j.products || []).filter((p) => {
    const f = flagOf.get(`${p.store}|${p.title.toLowerCase()}`)
    return p.cost != null && p.cost30 != null && !(f && (f.status === "asked" || f.status === "agreed"))
  })
  const postedToday = flags.filter((f) => f.data?.reason === "cogs" && String(f.data?.requested_at || "").startsWith(today)).length
  const room = Math.max(0, max - postedToday)
  const sw = await loadUsadropSwitch()
  let posted = 0
  const errors: string[] = []
  for (const p of list.slice(0, room)) {
    const usadrop = hasSwitched(sw, p.store)
    let channel: string
    try { channel = await channelId(channelName("price-deductions", usadrop ? "usadrop" : "shipgoods")) } catch (e) { errors.push(e instanceof Error ? e.message : String(e)); break }
    const variants = p.variants.map((v) => v.variant_title).filter(Boolean)
    const text = [
      `:chart_with_downwards_trend: *PRICE REQUEST: ${p.title}*`,
      `${p.store} · we pay *${usd(p.cost!)}* per unit now (product + shipping). That is ${p.pct}% of our sale price; our target is 30%.`,
      `Could you lower it to *${usd(p.cost30!)}*${p.cost32 ? ` (or at least ${usd(p.cost32)})` : ""}?${variants.length > 1 ? ` Variants: ${variants.slice(0, 6).join(", ")}${variants.length > 6 ? ` +${variants.length - 6} more` : ""}.` : ""}`,
      "Reply in this thread with:",
      "`Old price | New price | Supplier | Valid from`",
      `_Please reply within ${PRICE_REPLY_HOURS} hours._`,
    ].join("\n")
    // Claim first (unique todos key): a product is asked once, ever, even if two runs start at the same moment
    const claimKey = `slack:cogs:${p.store}|${p.title.toLowerCase()}`.slice(0, 300)
    const claim = await db.from("todos").insert({ auto_key: claimKey, label: `COGS price asked in Slack: ${p.store} ${p.title}`.slice(0, 300), source: "auto", date: today, done: true, done_at: now() })
    if (claim.error) continue
    try {
      const ts = await postText(channel, text)
      const prev = flagOf.get(`${p.store}|${p.title.toLowerCase()}`)
      const data = {
        ...(prev?.data || {}),
        reason: "cogs", cogs_pct: p.pct, avg_cost: p.cost!, target_cost: p.cost30!,
        slack_channel: channel, slack_ts: ts, requested_at: now(), asked_at: now(),
        replies: 0, last_reply: null, last_reply_at: null, reminders: 0, offered_old: null, offered_new: null, offered_by: null, valid_from: null,
      }
      const up = await db.from("cs_product_flags").upsert({
        kind: "price", store: p.store, product_title: p.title.slice(0, 300), status: "asked", note: prev?.note ?? null, data, updated_at: now(),
      }, { onConflict: "kind,store,product_title" })
      if (up.error) errors.push(`${p.title}: posted, but couldn't save it: ${up.error.message}`)
      posted++
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      await db.from("todos").delete().eq("auto_key", claimKey) // not posted: next run tries again
      errors.push(/not_in_channel|channel_not_found/.test(msg) ? `${msg}: add the PnL Coach Report app to ${usadrop ? "#usadrop-price-deductions" : "#price-deductions"}` : msg)
      break
    }
  }
  return { posted, waiting: list.length - posted, errors }
}
