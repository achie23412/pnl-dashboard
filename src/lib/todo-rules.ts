// Builds the "Must do" list for a day from the dashboard data and the user's SOPs.
// Every task carries `why` (the numbers that triggered it), `source` (which rule it comes from),
// `fix` (what to do) and `href` (the dashboard page where you do it).
import { AVG_COGS_PER_ORDER, TRANSACTION_FEE_RATE, breakEvenRoas, storeLabel } from "@/lib/constants"
import { mediaBuyerRateNow, type FeeSettings } from "@/lib/fee-settings"
import { STORE_CURRENCY, COGS_CURRENCY, AD_SPEND_CURRENCY, toEur, type EurRates } from "@/lib/currency"
import type { RevenueRow, SpendRow, CogsRow } from "@/lib/types"
import type { CronState } from "@/lib/cron-health"
import type { LaunchStatus } from "@/lib/launch-reminder"

export type AutoTodo = {
  key: string // stable per day/period, used to remember "done"
  title: string
  why: string
  source: string
  priority: "high" | "normal"
  store?: string
  fix: string
  href: string | null // dashboard page to fix it; null = outside the dashboard (see fix)
  hrefLabel?: string
  group?: string // title for several of these together in the to-do list, "#" = how many
  cancel?: { store: string; order_id: string; order: string } // refunded order: "Send cancel in Slack" (refund-cancel.ts)
  ids?: string[] // issue groups: their item ids (short hashes), saved with a tick (lib/issue-todos.ts settleIssueTicks)
}

const q = (s: string) => encodeURIComponent(s)

export const GOOGLE_STORES = ["Walsh & Farley", "Carter & Collins", "Susan & Allen", "Helen Downey"]
export const META_STORES = ["LUMEGLASSES"] // Blinky stopped 26 Nov 2026
const ALL_STORES = [...META_STORES, ...GOOGLE_STORES]

const addDays = (d: string, n: number) => {
  const x = new Date(d + "T00:00:00Z")
  x.setUTCDate(x.getUTCDate() + n)
  return x.toISOString().slice(0, 10)
}
const eur = (n: number) => `€${n.toLocaleString("en-IE", { maximumFractionDigits: n < 100 ? 2 : 0 })}`

export type TodoInput = {
  today: string // YYYY-MM-DD (Amsterdam)
  revenue: RevenueRow[] // native currency, last ~11 days
  spend: SpendRow[]
  cogs: CogsRow[]
  rates: EurRates
  hasSessions: boolean
  lastRefresh: { status: string; error: string | null; completed_at: string | null; started_at?: string | null } | null
  // Season Board: latest keyword upload per country (US / UK / IE), null = never uploaded
  seasonUpdated?: Record<string, string | null>
  // Risky Products: 2+ complaints in 7 days, supplier not told yet
  riskyProducts?: { store: string; product: string; complaints: number; reasons: string }[]
  // Find Competitors: keywords searched today (logged when a Shopping / Shopify / Meta link is opened)
  finderSearchedToday?: number
  // USAdrop (switched Google stores, last 14 days): is the quote sheet linked, products sold without a quote
  usadrop?: { stores: string[]; sheetLinked: boolean; missing: { store: string; title: string; variant: string; qty: number }[]; orders: number }
  // Find Competitors: today's 5 keywords with the highest research need (not searched yet)
  finderTop?: { market: string; keyword: string; volume: number | null; sellers: number; want: number; rising: boolean }[]
  // Media buyer fee per store with its start date (Store Settings)
  feeSettings?: FeeSettings
  // Automatic coach post (Coach Report, Slack, 09:00-10:00 Amsterdam): images that should go out today,
  // the ones still not sent, and the ones that failed. Undefined = not checked (no to-do).
  coachReport?: { configured: boolean; missing: string[]; failed: { part: string; error: string | null }[]; afterWindow: boolean }
  // Scheduled jobs (lib/cron-health): last run, failed / late. Undefined = not checked (no to-do).
  automations?: CronState[]
  // Product Launch (lib/launch-reminder): stores whose new listings aren't all live yet today, from 12:00
  launch?: LaunchStatus[]
}

export function buildAutoTodos(input: TodoInput): AutoTodo[] {
  const { today, rates } = input
  const todos: AutoTodo[] = []
  const recentFrom = addDays(today, -3)
  const baselineFrom = addDays(today, -10)
  const inRecent = (d: string) => d >= recentFrom && d < today
  const inBaseline = (d: string) => d >= baselineFrom && d < recentFrom
  const inWindow = (d: string) => d >= baselineFrom && d < today

  const rev = input.revenue.map((r) => ({ ...r, revenue: toEur(r.revenue, STORE_CURRENCY[r.store] || "EUR", r.date, rates) }))
  const spend = input.spend.map((r) => ({ ...r, spend: toEur(r.spend, AD_SPEND_CURRENCY, r.date, rates) }))
  const cogs = input.cogs.map((r) => ({ ...r, cogs: toEur(r.cogs, COGS_CURRENCY, r.date, rates) }))
  const sum = <T,>(rows: T[], pick: (r: T) => number) => rows.reduce((a, r) => a + pick(r), 0)

  const activeGoogle: string[] = []
  const activeMeta: string[] = []

  for (const s of ALL_STORES) {
    const rRev = sum(rev.filter((r) => r.store === s && inRecent(r.date)), (r) => r.revenue)
    const rSpend = sum(spend.filter((r) => r.store === s && inRecent(r.date)), (r) => r.spend)
    const bRev = sum(rev.filter((r) => r.store === s && inBaseline(r.date)), (r) => r.revenue)
    const bSpend = sum(spend.filter((r) => r.store === s && inBaseline(r.date)), (r) => r.spend)
    if (rSpend > 0) (GOOGLE_STORES.includes(s) ? activeGoogle : activeMeta).push(s)
    if (rSpend < 30) continue

    // Break-even ROAS over the 10-day window: COGS % (actual, else estimated per order) + fee rate
    const wRev = rev.filter((r) => r.store === s && inWindow(r.date))
    const wCogs = cogs.filter((r) => r.store === s && inWindow(r.date))
    const cogsDays = new Set(wCogs.filter((r) => Number(r.cogs) > 0).map((r) => r.date))
    const revTotal = sum(wRev, (r) => r.revenue)
    const cogsTotal =
      sum(wCogs, (r) => r.cogs) +
      sum(wRev.filter((r) => !cogsDays.has(r.date)), (r) =>
        r.orders * toEur(AVG_COGS_PER_ORDER[s] || 0, COGS_CURRENCY, r.date, rates))
    const be = breakEvenRoas(revTotal > 0 ? cogsTotal / revTotal : 0, TRANSACTION_FEE_RATE[s] || 0.035, mediaBuyerRateNow(input.feeSettings, s))

    const roas = rRev / rSpend
    const baseRoas = bSpend > 0 ? bRev / bSpend : null
    const drop = baseRoas ? (1 - roas / baseRoas) * 100 : 0
    const numbers =
      `Last 3 days: ${eur(rSpend)} spent, ${eur(rRev)} revenue = ${roas.toFixed(2)}x ROAS. ` +
      `Break-even ${Number.isFinite(be) ? be.toFixed(2) + "x" : "n/a"}` +
      (baseRoas ? `. The 7 days before: ${baseRoas.toFixed(2)}x (${drop > 0 ? "−" : "+"}${Math.abs(drop).toFixed(0)}%).` : ".")

    const isGoogle = GOOGLE_STORES.includes(s)
    if (roas < be) {
      todos.push({
        key: `below-be:${s}:${today}`,
        store: s,
        priority: "high",
        title: isGoogle
          ? drop >= 50
            ? `${storeLabel(s)}: cut 15%, run exclusions`
            : `${storeLabel(s)}: run exclusions, hold budget`
          : `${storeLabel(s)}: kill bad tests, no scaling`,
        why: numbers,
        source: isGoogle
          ? "OAK × Ascend Google Ads SOP: 50%+ dip → scale back 15%. Coach Kevin, 31 Dec 2026: no sizes excluded, only a whole colour with €40+ and no sale"
          : "Simo: kill at $10 CPC>$1 + 0 ATC / $20 0 ATC / $30 0 sales / $60 <2 sales; only scale with net profit >20%",
        fix: isGoogle
          ? `Open Product Alerts for ${s}: draft the rule 1/4/7/8 products that fit today's 15% feed room, and the colours to exclude in the same list${drop >= 50 ? ". Lower the PMax budget by 15%" : ""}. Don't raise budgets until ROAS is back above break-even.`
          : `In Meta/TikTok Ads Manager, turn off the ads/campaigns that hit a kill rule. Don't scale anything on ${s} until net profit is above 20% again.`,
        href: `/product-actions?tab=todo&store=${q(s)}`,
        hrefLabel: "Product Actions → To do",
      })
    } else if (baseRoas && drop >= 30) {
      todos.push({
        key: `roas-drop:${s}:${today}`,
        store: s,
        priority: "normal",
        title: `${storeLabel(s)}: ROAS −${drop.toFixed(0)}%, hold budget`,
        why: numbers,
        source: isGoogle
          ? "OAK × Ascend Google Ads SOP: only scale after 2–3 days in a row on target ROAS (2.5)"
          : "Simo: only scale when spend >$60 and total, today and yesterday net profit are all >20%",
        fix: "Keep the budget where it is (no scaling today). Open the ROAS alert on the Main Hub to see which channel and products caused the drop.",
        href: "/",
        hrefLabel: "Main Hub ROAS alert",
      })
    }

    // Winner campaign from ~€250/day on a Google store
    if (isGoogle && rSpend / 3 >= 250) {
      const block = Math.floor(new Date(today + "T00:00:00Z").getTime() / (4 * 86400000))
      todos.push({
        key: `winners:${s}:${block}`,
        store: s,
        priority: "normal",
        title: `${storeLabel(s)}: add to winner campaign`,
        why: `Spend is ${eur(rSpend / 3)}/day over the last 3 days (threshold ~250/day).`,
        source: "OAK × Ascend Google Ads SOP step 7: ROAS ≥ 2.2, ≥ 3 conversions in 14 days; add new winners every 4 days",
        fix: "Pick products with ROAS ≥ 2.2 and 3+ sales in 14 days on Product Actions → Numbers (last 14 days), then add them to the winner campaign in Google Ads.",
        href: "/product-actions?tab=numbers",
        hrefLabel: "Product Actions → Numbers",
      })
    }
  }

  // ── Daily SOP routines (only for stores that actually spent in the last 3 days)
  if (activeGoogle.length > 0) {
    todos.push({
      key: `exclusions:${today}`,
      priority: "normal",
      title: "Run product exclusions", // the stores show behind it
      store: activeGoogle.join(", "),
      why: "These stores had Google spend in the last 3 days. A colour that wastes ad spend comes into Product Actions by itself; what is excluded already has to be checked again.",
      source: "Coach Kevin, 31 Dec 2026: no sizes, only a whole colour with €40+ ad spend and no sale. OAK × Ascend Google Ads SOP step 6: re-check exclusions",
      fix: "On Google Ads Scaling, per store: exclude the colours under Exclude, and take back what is under Re-check exclusions.",
      href: "/google-scaling",
      hrefLabel: "Google Ads Scaling",
    })
    if (new Date(today + "T00:00:00Z").getUTCDay() === 1) {
      todos.push({
        key: `drafting-weekly:${today}`,
        priority: "high",
        title: `Monday draft cleanup (Google stores)`,
        why: `It's Monday. Use the numbers on Product Performance (the same as Adgain's); first matching rule decides; log product, date and rule number.`,
        source: "Ascend Drafting SOP: review rules 6–11 weekly, hard rules 1–5 any day, max 50 drafts per store per day",
        fix: "Open Product Alerts: every alert names its rule and fix. Draft the ones marked \"Fits today's 15%\" first (the feed-change room left today, changes made in Shopify count too). Drafted products close their alert by themselves.",
        href: "/product-actions?tab=todo",
        hrefLabel: "Product Actions → To do",
      })
    }
  }
  if (activeMeta.length > 0) {
    todos.push({
      key: `simo-midnight:${today}`,
      priority: "normal",
      title: "Midnight scale check",
      store: activeMeta.join(", "),
      why: `These stores had Meta/TikTok spend in the last 3 days.`,
      source: "Simo: 4 gates (spend >$60, total, today and yesterday net profit >20%) → double at midnight, compare over 72h",
      fix: "Check each campaign against the 4 gates. Only if all 4 pass, double its budget at midnight; otherwise leave it.",
      href: "/daily-report",
      hrefLabel: "Daily Report",
    })
  }

  // The Coach Report posts to Slack by itself every morning (09:00-10:00 Amsterdam). Only ask for a
  // hand send when that did not work: Slack not set up, an image failed 3 times, or it's 11:00+ and
  // an image still has not gone out.
  const cr = input.coachReport
  if (cr) {
    const gaveUp = cr.failed.map((f) => f.part)
    const late = cr.afterWindow ? cr.missing : []
    const notSent = Array.from(new Set([...gaveUp, ...late]))
    if (!cr.configured || notSent.length > 0) {
      const errs = cr.failed.filter((f) => f.error).map((f) => `${f.part}: ${f.error}`).join("; ")
      todos.push({
        key: `coach-report:${today}`,
        priority: "high",
        title: cr.configured ? "Coach report did not go out today" : "Coach report is not set up",
        why: cr.configured
          ? `Not sent yet: ${notSent.join(", ")}.${errs ? ` Error: ${errs.slice(0, 200)}` : ""}`
          : "SLACK_BOT_TOKEN / SLACK_COACH_CHANNEL are not set in Vercel, so the daily post can't run.",
        source: "Coach Report (automatic Slack post, 09:00-10:00 Amsterdam)",
        fix: "Open the Coach Report page, check the status of each image and press Send now for the ones that did not go out.",
        href: "/coach-report",
        hrefLabel: "Coach Report",
      })
    }
  }

  // Automations (owner, 17 Dec 2026): a scheduled job that failed, didn't finish or didn't run when it should have.
  // One to-do per failure (the key carries the failed run's time, so a new failure is a new to-do).
  const ams = (iso: string | null) => (iso ? new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Amsterdam" }) : "never")
  for (const a of input.automations || []) {
    if (!a.todo || (a.state !== "failed" && a.state !== "late")) continue
    const failed = a.state === "failed"
    todos.push({
      key: `automation:${a.key}:${failed ? a.started_at || a.ran_at : a.ran_at}`,
      priority: "high",
      title: failed ? `Automation failed: ${a.label}` : `Automation didn't run: ${a.label}`,
      why: failed
        ? `Run of ${ams(a.started_at || a.ran_at)}: ${(a.error || "no error text").slice(0, 200)}. Last OK run: ${ams(a.last_ok_at)}.`
        : `Normally ${a.when}; last run ${ams(a.ran_at)}.`,
      source: a.mac ? "Automations (sidebar), a scheduled task in the Claude app on the Mac" : "Automations (sidebar), the scheduled jobs in vercel.json",
      fix: failed
        ? a.fix || "Ask Claude to look at this automation's error. Until it runs again, what it does (see the sidebar list) doesn't happen by itself."
        : a.lateFix || "Ask Claude to check why it didn't run (Vercel cron, a deploy, or a time-out).",
      href: a.href,
    })
  }

  // Put today's new listings live (owner, 17 Dec 2026: "a reminder that links to dashboard if we haven't done yet")
  for (const l of input.launch || []) {
    if (!l.due) continue
    const can = Math.min(10 - l.liveToday, l.drafts, l.feedLeft ?? Infinity)
    const appr = l.approved ? ` · ${l.approved} approved without a Shopify draft yet (made by itself every hour at :35)` : ""
    todos.push({
      key: `launch:${today}:${l.store}`,
      priority: "high",
      store: l.store,
      title: `Put today's new listings live: ${l.store}`,
      why: `${l.liveToday} of 10 live today · ${l.drafts} Shopify draft${l.drafts === 1 ? "" : "s"} waiting${appr}${l.feedLeft != null ? ` · feed room for ${l.feedLeft} more` : ""}. ${can} can go live now.`,
      source: "Product Launch (10 new listings per store per day, Drafting SOP)",
      fix: l.drafts
        ? "Open Product Launch, tick the top products of this store and press Put live. It disappears by itself once the store's 10 are live."
        : "No Shopify drafts yet: the hourly job makes them for the approved listings (or press Put in Shopify as draft in the Product Importer). Then put them live on Product Launch.",
      href: "/product-launch",
      hrefLabel: "Product Launch",
      group: "Put new listings live (#)",
    })
  }

  // ── Data health
  const lr = input.lastRefresh
  if (lr) {
    const ageH = lr.completed_at ? (Date.now() - new Date(lr.completed_at).getTime()) / 3600000 : Infinity
    if (lr.status === "error" || lr.status === "partial") {
      todos.push({
        key: `refresh-errors:${today}`,
        priority: lr.status === "error" ? "high" : "normal",
        title: lr.status === "error" ? "Data refresh failed" : "Data refresh had errors",
        why: (lr.error || "No error text").slice(0, 220),
        source: "Data refresh (last run)",
        fix: "Read the error: a missing/expired token or API key must be renewed in Vercel → Settings → Environment Variables, then redeploy. Data fills in on the next hourly run.",
        href: null,
      })
    } else if (ageH > 3) {
      todos.push({
        key: `refresh-stale:${today}`,
        priority: "high",
        title: "Data refresh stale (3h+)",
        why: lr.completed_at ? `Last completed run: ${lr.completed_at.slice(0, 16).replace("T", " ")} UTC.` : "No completed run found.",
        source: "Data refresh (every hour)",
        fix: "In Vercel → the project → Cron Jobs, check the last run of /api/cron/refresh and run it again. If it times out, tell Claude to look at the logs.",
        href: null,
      })
    }
  }
  if (!input.hasSessions) {
    todos.push({
      key: "cvr-tokens",
      priority: "normal",
      title: "Add Shopify tokens for CVR",
      why: "The daily_sessions table is still empty, so conversion rate can't be calculated.",
      source: "P&L dashboard setup",
      fix: "Per store, create a Shopify custom app with read_reports (and read_orders / write_products for product data and imports) and add SHOPIFY_TOKEN_<STORE> in Vercel.",
      href: null,
    })
  }

  // Season Board keyword data goes stale: search patterns shift, new styles appear.
  // Refresh every 3 months (Keyword Planner volumes + Google Trends monthly pattern).
  const SEASON_STORE: Record<string, string> = { US: "Susan & Allen", UK: "Carter & Collins", IE: "Walsh & Farley", AU: "Helen Downey" }
  for (const [country, at] of Object.entries(input.seasonUpdated || {})) {
    const ageDays = at ? (Date.parse(today + "T12:00:00Z") - Date.parse(at)) / 86400000 : Infinity
    if (ageDays <= 90) continue
    todos.push({
      key: `season-refresh:${country}:${today.slice(0, 7)}`,
      priority: "normal",
      store: SEASON_STORE[country],
      title: at ? `Refresh Season Board keywords (${country})` : `Add Season Board keywords (${country})`,
      why: at ? `Keyword data for ${country} is ${Math.round(ageDays)} days old (last upload ${at.slice(0, 10)}). Seasons and styles shift, so the list-by and push dates drift.` : `There is no keyword data for ${country}, so the Season Board can't time listings for ${SEASON_STORE[country]}.`,
      source: "Season Board (Dashboard Guide §7)",
      fix: `Ask Claude "refresh the Season Board keywords for ${country}": it pulls Keyword Planner ideas (winter + summer seed words, last 12 months) and the Google Trends pattern per clothing type, then re-uploads. Or upload a Keyword Planner export yourself on the Season Board.`,
      href: "/season-board",
      hrefLabel: "Season Board",
    })
  }

  // Find Competitors: every day, search 5 keywords that tracked competitors sell but too few of them
  // (more competitors = more products, prices and best-sellers to learn from). Ticks itself off at 5.
  // USAdrop: no quote sheet (owner, 11 Dec 2026: USAdrop's quotes are in its own dashboard and get entered in Product
  // Actions → Numbers). Products sold without a price are one to-do per store from issue-todos ("Add the USAdrop price").

  if (input.finderSearchedToday != null) {
    const n = input.finderSearchedToday
    todos.push({
      key: `finder-search-5:${today}`,
      priority: "normal",
      title: "Search 5 keywords for competitors", // which ones is in `why`: a row is one short line
      why: `${input.finderTop?.length ? `Highest research need today: ${input.finderTop.map((k) => `${k.keyword} (${k.market}, ${k.volume ? `${Math.round(k.volume / 1000)}K` : "?"} searches, ${k.sellers}/${k.want} stores${k.rising ? ", rising" : ""})`).join("; ")}. ` : ""}Find Competitors lists keywords with many searches but fewer tracked stores than we want (5 for 50K+ searches, 3 for 5K+, 2 below). ${n ? `${n} searched today.` : "None searched yet today."}`,
      source: "Find Competitors (own rule: stores wanted per keyword)",
      fix: "Open Find Competitors → Find stores (Research first, the list is sorted most needed on top; rows marked Today #1–2). Open Shopping or Shopify stores for those 5 keywords, paste the stores you find in step 2, check them and add the good ones. Ticks itself off after 5 searches.",
      href: input.finderTop?.length ? `/keyword-maker?market=${input.finderTop[0].market}&show=research` : "/keyword-maker?show=research",
      hrefLabel: "Find Competitors",
    })
  }

  for (const r of input.riskyProducts || []) {
    todos.push({
      key: `risky:${r.store}:${r.product.toLowerCase()}:${today}`,
      priority: "high",
      store: r.store,
      title: `Tell the supplier: ${r.product}`,
      why: `${r.complaints} complaints in the last 7 days (${r.reasons}).`,
      source: "Risky Products (2+ complaints in 7 days)",
      fix: "On Risky Products, copy the supplier message, send it with photos and order numbers in the supplier WhatsApp group, log it in the inbound sheet, then mark it 'supplier told' (CS playbook 9.5).",
      href: "/risky-products",
      hrefLabel: "Risky Products",
    })
  }

  const rank = { high: 0, normal: 1 }
  return todos.sort((a, b) => rank[a.priority] - rank[b.priority])
}

export function amsterdamToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Amsterdam", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date())
}
