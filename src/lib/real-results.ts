// Real Results: the Ascend "Real Result Sheet" (one tab per month) inside the dashboard.
// Income per store (revenue after discounts, EUR) minus every real bill of the month, sorted into
// departments. Same formulas as the sheet; see the page guide for the differences we fixed.
// Safe to import in pages and API routes (no server-only imports).

export type DeptKey = "team" | "operational" | "agency" | "ad_spend" | "cog" | "refunds" | "transactional" | "personal" | "extra"

export const DEPARTMENTS: { key: DeptKey; label: string; hint: string; target: "overhead" | "ad" | "cog" }[] = [
  { key: "team", label: "Team", hint: "Front end, back end / CS, VAs", target: "overhead" },
  { key: "operational", label: "Operational cost", hint: "Software, apps, domains, subscriptions", target: "overhead" },
  { key: "agency", label: "Agency fees", hint: "Media buyer, email agency", target: "overhead" },
  { key: "ad_spend", label: "Ad spend", hint: "Google, Meta, TikTok", target: "ad" },
  { key: "cog", label: "Cost of goods", hint: "Supplier bills (ShipGoods, USAdrop)", target: "cog" },
  { key: "refunds", label: "Refunds", hint: "Refunds and dispute fees", target: "overhead" },
  { key: "transactional", label: "Transaction costs", hint: "Payment fees, checkout app, bank costs", target: "overhead" },
  { key: "personal", label: "Personal cost", hint: "Salary, private costs (kept apart from the business)", target: "overhead" },
  { key: "extra", label: "Extra", hint: "Accountant, coaching, trips, research", target: "overhead" },
]
export const DEPT_LABEL = Object.fromEntries(DEPARTMENTS.map((d) => [d.key, d.label])) as Record<DeptKey, string>

// Lines the dashboard can fill in by itself from its own data
export type AutoKey = "google" | "meta" | "tiktok" | "cogs" | "refunds" | "media_buyer" | "payment_fees"
export const AUTO_LABEL: Record<AutoKey, string> = {
  google: "Google Ads spend (Windsor)",
  meta: "Meta ad spend (Windsor)",
  tiktok: "TikTok ad spend (Windsor)",
  cogs: "Cost of goods (supplier costs)",
  refunds: "Refunds (Shopify)",
  media_buyer: "Media buyer fee (Store Settings)",
  payment_fees: "Payment fees (6% Google stores, 2.9% Meta stores)",
}

export type CostLine = {
  id: string
  dept: DeptKey
  label: string
  amounts: number[] // one per bill, like "=139,88+141,36" in the sheet
  auto?: AutoKey // this line can use the dashboard's own number
  useAuto?: boolean // true = use the dashboard number instead of the bills
  note?: string
  off?: boolean // turned off by the owner: shown greyed out, counts as €0 (owner, 14 Dec 2026)
  stores?: string[] // the stores this bill is for; empty/missing = read from the label, none found = shared
  forceOn?: boolean // owner switched it on although its stores are filtered out
}
export type GoalLast = { area: string; goal: string; actual: string; fixed: "" | "yes" | "no" | "partly"; note: string; next: string }
export type GoalNext = { area: string; now: string; goal: string; owner: string; change: string; tool: string }
export type MonthData = {
  targets: { overhead: number; ad: number; cog: number } // percent of income
  income: Record<string, number | null> // own number per store; null/missing = dashboard number
  lines: CostLine[]
  goalsLast: GoalLast[]
  goalsNext: GoalNext[]
}
export type AutoNumbers = {
  income: Record<string, number> // EUR per store
  google: number; meta: number; tiktok: number; cogs: number; refunds: number; media_buyer: number; payment_fees: number
  googleIncome: number // income of the Google stores (for Google ROAS)
  metaIncome: number // income of the Meta/TikTok stores
  byStore?: Record<string, Partial<Record<AutoKey, number>>> // the same dashboard numbers per store (store filter)
}
// Stores picked in the filter; null = every store (the whole sheet)
export type Scope = string[] | null

export const INCOME_STORES = ["Susan & Allen", "Walsh & Farley", "Carter & Collins", "Helen Downey", "LUMEGLASSES", "Blinky"]
export const GOOGLE_STORES = ["Susan & Allen", "Walsh & Farley", "Carter & Collins", "Helen Downey"]
export const STORE_LABEL: Record<string, string> = { LUMEGLASSES: "Lumé" }

// ---- Sorting a bill into the right department (first rule that matches wins) ----
const RULES: [RegExp, DeptKey][] = [
  [/\b(team|front ?end|back ?end|va\b|virtual assistant|freelanc|upwork)/i, "team"],
  [/(ad ?spend|adspend|google ads|meta ads?|facebook|\bfb\b|tiktok|snapchat|pinterest ads)/i, "ad_spend"],
  [/(\bcogs?\b|cost of goods|shipgoods|usadrop|supplier (bill|cost|invoice)|inkoop|fulfil)/i, "cog"],
  [/(refund|dispute|chargeback|terugbetaling)/i, "refunds"],
  [/(payment|processing|transaction|betaalverk|bank|whop|whale|paypal|stripe|mollie|adyen|klarna)/i, "transactional"],
  [/(agency|media ?buyer|email marketing|oak media|bureau)/i, "agency"],
  [/(salary|salaris|dinner|diner|personal|priv[eé])/i, "personal"],
  [/(bookkeep|accountant|boekhoud|business trip|zakenreis|mastermind|research|coaching|1op1|1 op 1|course|cursus|event)/i, "extra"],
]
export function sortBill(label: string): DeptKey {
  for (const [re, dept] of RULES) if (re.test(label)) return dept
  return "operational" // software, apps, domains, subscriptions
}

// "139,88+141,36" or "1.234,56" or "153.6" → numbers (Dutch or English decimals)
export function parseAmount(term: string): number | null {
  let t = term.replace(/[€\s]/g, "")
  if (!t) return null
  const neg = t.startsWith("-") || t.startsWith("−")
  t = t.replace(/^[-−]/, "")
  if (t.includes(",") && t.includes(".")) t = t.replace(/\./g, "").replace(",", ".")
  else if (t.includes(",")) t = t.replace(",", ".")
  else if (/^\d{1,3}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, "")
  const n = Number(t)
  if (!Number.isFinite(n)) return null
  return neg ? -n : n
}
export function parseAmounts(input: string): number[] | null {
  const parts = input.split("+").map((p) => p.trim()).filter(Boolean)
  const out: number[] = []
  for (const p of parts) {
    const n = parseAmount(p)
    if (n === null) return null
    out.push(n)
  }
  return out
}
export const amountsText = (a: number[]) => a.map((n) => n.toLocaleString("nl-NL", { minimumFractionDigits: 2, maximumFractionDigits: 2 })).join(" + ")

const r2 = (n: number) => Math.round(n * 100) / 100
const sum = (a: number[]) => a.reduce((s, n) => s + n, 0)

export function lineAmount(l: CostLine, auto: AutoNumbers | null): number {
  if (l.useAuto && l.auto && auto) return r2(auto[l.auto] || 0)
  return r2(sum(l.amounts))
}

// Which dashboard number a bill belongs to: its own link, or an ad bill named Google / Meta / TikTok
function keyOf(l: CostLine): AutoKey | null {
  if (l.auto) return l.auto
  if (l.dept !== "ad_spend") return null
  if (/google/i.test(l.label)) return "google"
  if (/tiktok/i.test(l.label)) return "tiktok"
  if (/meta|facebook|\bfb\b/i.test(l.label)) return "meta"
  return null
}

// Which stores a bill is for, from its own list or the store names in its label ("Shopify hold plan (Susan & Allen,
// Carter & Collins)"). None = a shared bill (team, software, coaching…).
const STORE_WORDS: [string, RegExp][] = [
  ["Susan & Allen", /susan\s*(&|and)\s*allen|\bS&A\b/i],
  ["Walsh & Farley", /walsh\s*(&|and)\s*farley|\bW&F\b/i],
  ["Carter & Collins", /carter\s*(&|and)\s*collins|\bC&C\b/i],
  ["Helen Downey", /helen\s*downey|maeve\s*(&|and)?\s*shelby/i],
  ["LUMEGLASSES", /\blum[eé]/i],
  ["Blinky", /blinky/i],
]
export function billStores(l: CostLine): string[] {
  if (l.stores?.length) return l.stores
  // Owner, 14 Dec 2026: all TikTok ad spend is for Lumé only
  if (keyOf(l) === "tiktok") return ["LUMEGLASSES"]
  return STORE_WORDS.filter(([, re]) => re.test(l.label)).map(([st]) => st)
}
// Store filter on and the bill is only for stores that are filtered out: off by itself (the owner can switch it on)
export function offForScope(l: CostLine, scope: Scope): boolean {
  if (!scope || l.forceOn) return false
  const st = billStores(l)
  return st.length > 0 && !st.some((s) => scope.includes(s))
}

// A bill for the picked stores (owner, 14 Dec 2026: "show the full cost, don't divide it over the stores"):
// - a bill is never split by income share: shared bills count in full, whatever stores are picked;
// - a bill for named stores only (label or its own store list) is off when none of them is picked;
// - ad spend per channel, cost of goods, refunds and fees follow each store's real dashboard numbers (Lumé off →
//   its Meta and TikTok spend is gone); a typed bill of that kind moves in the same proportion as those numbers.
export function scopedAmount(l: CostLine, auto: AutoNumbers | null, scope: Scope): number {
  if (l.off || offForScope(l, scope)) return 0
  const full = lineAmount(l, auto)
  if (!scope || l.forceOn) return full
  // A bill named for stores (or TikTok = Lumé) counts in full when one of its stores is picked: never split
  if (billStores(l).length) return full
  const key = keyOf(l)
  if (key && auto?.byStore) {
    const all = sum(Object.values(auto.byStore).map((v) => v[key] || 0))
    const sel = sum(scope.map((st) => auto.byStore![st]?.[key] || 0))
    if (l.useAuto && l.auto) return r2(sel)
    if (all) return r2(full * (sel / all))
    // No dashboard numbers to follow: Google ads belong to the Google stores, Meta/TikTok ads to the others
    if (key === "google" || key === "meta" || key === "tiktok") {
      const mine = (st: string) => (key === "google") === GOOGLE_STORES.includes(st)
      return scope.some(mine) ? full : 0
    }
  }
  return full
}

// The dashboard number of a linked bill for the picked stores only
export function scopedDash(l: CostLine, auto: AutoNumbers | null, scope: Scope): number | null {
  if (!l.auto || !auto) return null
  if (!scope || !auto.byStore) return r2(auto[l.auto] || 0)
  if (l.auto === "tiktok") return scope.includes("LUMEGLASSES") ? r2(auto.tiktok || 0) : 0 // TikTok = Lumé only
  return r2(sum(scope.map((st) => auto.byStore![st]?.[l.auto!] || 0)))
}

// Store-linked bill that is €0 for the picked stores (Meta/TikTok ads with only Google stores): hidden in the filter
export function notForScope(l: CostLine, auto: AutoNumbers | null, scope: Scope, amount: number): boolean {
  return !!scope && !l.off && !offForScope(l, scope) && !!keyOf(l) && Math.abs(amount) < 0.005 && !!auto
}

// ---- The sheet's formulas ----
export function compute(data: MonthData, auto: AutoNumbers | null, scope: Scope = null) {
  const allRows = INCOME_STORES.map((store) => {
    const own = data.income[store]
    const dash = auto?.income[store] ?? 0
    return { store, dashboard: r2(dash), own: own ?? null, used: r2(own ?? dash) }
  }).filter((r) => r.used !== 0 || r.own !== null || r.dashboard !== 0)
  const incomeRows = scope ? allRows.filter((r) => scope.includes(r.store)) : allRows
  const allIncome = sum(allRows.map((r) => r.used))
  const totalIncome = r2(sum(incomeRows.map((r) => r.used))) // B18 = SUM(income)
  const incomeShare = scope ? (allIncome ? totalIncome / allIncome : 0) : 1
  const amt = (l: CostLine) => scopedAmount(l, auto, scope)

  const depts = DEPARTMENTS.map((d) => {
    const lines = data.lines.filter((l) => l.dept === d.key)
    const total = r2(sum(lines.map(amt)))
    return { ...d, total, pct: totalIncome ? total / totalIncome : null } // B31 = C31 / B18
  })
  const totalOutcome = r2(sum(depts.map((d) => d.total))) // F68 = SUM(all cost rows)
  const result = r2(totalIncome - totalOutcome) // B23 = B21 − B22
  const resultPct = totalIncome ? result / totalIncome : null // B24 = B23 / B21

  // Target model: margin = 1 − overhead − ad − COG; target ROAS = 1 ÷ ad share
  const t = data.targets
  const margin = 100 - t.overhead - t.ad - t.cog
  const targetRoas = t.ad > 0 ? 100 / t.ad : null

  // Actual split in the same three buckets as the target
  const bucket = (k: "overhead" | "ad" | "cog") => sum(depts.filter((d) => d.target === k).map((d) => d.total))
  const actual = {
    overhead: totalIncome ? (bucket("overhead") / totalIncome) * 100 : null,
    ad: totalIncome ? (bucket("ad") / totalIncome) * 100 : null,
    cog: totalIncome ? (bucket("cog") / totalIncome) * 100 : null,
    margin: resultPct !== null ? resultPct * 100 : null,
  }
  // Line furthest above its target → where next month's goal should go
  const gaps = (["overhead", "ad", "cog"] as const).map((k) => ({ k, gap: actual[k] !== null ? (actual[k] as number) - t[k] : -Infinity }))
  const worst = gaps.sort((a, b) => b.gap - a.gap)[0]

  // ROAS: the sheet divides ALL income by Google spend only. Here every channel counts,
  // plus a Google-only and a Meta/TikTok-only ROAS so each store type is judged on its own spend.
  const adLines = data.lines.filter((l) => l.dept === "ad_spend")
  const spendOf = (re: RegExp, key: AutoKey) => sum(adLines.filter((l) => l.auto === key || (!l.auto && re.test(l.label))).map(amt))
  const google = spendOf(/google/i, "google")
  const metaTiktok = spendOf(/meta|facebook|\bfb\b/i, "meta") + spendOf(/tiktok/i, "tiktok")
  const allAd = depts.find((d) => d.key === "ad_spend")!.total
  const googleIncome = sum(incomeRows.filter((r) => GOOGLE_STORES.includes(r.store)).map((r) => r.used))
  const otherIncome = totalIncome - googleIncome
  const roas = {
    total: allAd ? totalIncome / allAd : null,
    google: google ? googleIncome / google : null,
    metaTiktok: metaTiktok ? otherIncome / metaTiktok : null,
    googleSpend: r2(google),
    metaTiktokSpend: r2(metaTiktok),
  }

  // Check: every bill sits in a department and has a valid amount
  const outside = data.lines.filter((l) => !DEPARTMENTS.some((d) => d.key === l.dept))
  const wrongPlace = data.lines.filter((l) => sortBill(l.label) !== l.dept && !l.auto)
  return { amt, incomeShare, allRows, incomeRows, totalIncome, depts, totalOutcome, result, resultPct, margin, targetRoas, actual, worst, roas, outside, wrongPlace }
}

let n = 0
export const newId = () => `l${Date.now().toString(36)}${(n++).toString(36)}`

const line = (dept: DeptKey, label: string, amounts: number[] = [], auto?: AutoKey, useAuto = false, note?: string): CostLine =>
  ({ id: newId(), dept, label, amounts, ...(auto ? { auto, useAuto } : {}), ...(note ? { note } : {}) })

// Lines every month starts with (the sheet's template), plus the lines the dashboard fills itself
export function templateLines(): CostLine[] {
  return [
    line("team", "Team front end"),
    line("team", "Team back end CS"),
    line("operational", "Shopify"),
    line("operational", "Klaviyo"),
    line("operational", "Poky"),
    line("agency", "Email marketing"),
    line("agency", "Media buyer", [], "media_buyer", true),
    line("ad_spend", "Ad spend Google", [], "google", true),
    line("ad_spend", "Meta ad spend", [], "meta", true),
    line("ad_spend", "TikTok ad spend", [], "tiktok", true),
    line("cog", "Cost of goods", [], "cogs", true),
    line("refunds", "Refunds", [], "refunds", true),
    line("refunds", "Dispute fees"),
    line("transactional", "Payment processing fees (Shopify)", [], "payment_fees", true),
    line("personal", "Salary"),
    line("extra", "Bookkeeping / accountant"),
  ]
}

export const DEFAULT_TARGETS = { overhead: 15, ad: 48, cog: 22 }

export function emptyMonth(prev?: MonthData | null): MonthData {
  // A new month copies last month's bill names (not the amounts) and its goals become "last month's goals"
  const lines = prev?.lines?.length
    ? prev.lines.map((l) => ({ ...l, id: newId(), amounts: [], useAuto: l.auto ? true : undefined, note: undefined }))
    : templateLines()
  return {
    targets: prev?.targets || DEFAULT_TARGETS,
    income: {},
    lines,
    goalsLast: (prev?.goalsNext || []).filter((g) => g.area || g.goal).map((g) => ({ area: g.area, goal: g.goal, actual: "", fixed: "", note: "", next: "" })),
    goalsNext: [],
  }
}

// November 2026 from the Google Sheet "Real Result Sheet — keano soe", every bill kept,
// sorted into the right department. Moved: Meta, Facebook and TikTok ads → Ad spend (were in
// Operational); Whale checkout and bank costs → Transaction costs. Windsor (153.6 was typed as text
// in the sheet, so it was not counted) now counts.
export function november2026(): MonthData {
  return {
    targets: DEFAULT_TARGETS,
    income: { "Susan & Allen": 805.76, "Walsh & Farley": 2595.07, "Carter & Collins": 119.95, "Helen Downey": 0, LUMEGLASSES: 26915.01, Blinky: 2555.23 },
    lines: [
      line("team", "Team front end", [139.88, 141.36, 142.09, 151.7]),
      line("team", "Team back end CS", [144.34, 147.59, 146.83, 141.69]),
      line("operational", "Shopify", [1, 18.51, 18.5, 1, 190.56]),
      line("operational", "Shopify hold plan (Susan & Allen, Carter & Collins)", [42.98]),
      line("operational", "Poky", [26.02, 10.78, 10.83, 10.96, 10.96, 10.83, 10.78, 26.02]),
      line("operational", "ChatGPT", [42.98]),
      line("operational", "Domains GoDaddy", [20.77, 133.8]),
      line("operational", "TrendTrack", [9.23, 66.11]),
      line("operational", "Windsor ai", [153.6], undefined, false, "Typed as text in the sheet, so it was missing from the total"),
      line("operational", "YSMS", [9.25]),
      line("operational", "Krispcall", [2.81, 2.81, 3.26, 3.61, 13.53]),
      line("operational", "ElevenLabs", [20.05]),
      line("operational", "KvK uittreksel", [9.6]),
      line("operational", "Claude", [114.35, 90, 42.08]),
      line("operational", "Buzzoid", [60.67]),
      line("operational", "Higgsfield", [95.59, 93.71]),
      line("operational", "Klaviyo", [630.08, 46.37, 46.37, 46.28, 23.19, 23.19, 432.51]),
      line("operational", "Vennon", [184.62]),
      line("operational", "Google (Workspace)", [21.99, 8.1, 48.6, 8.1]),
      line("operational", "WeTracked", [137.06]),
      line("agency", "Email marketing", [407]),
      line("agency", "Media buyer", [], "media_buyer", false),
      line("ad_spend", "Ad spend Google", [300, 200, 200, 200, 100, 100, 50, 100, 50, 10, 50, 10, 10], "google", false, "Google Ads top-ups paid this month"),
      line("ad_spend", "Meta ad spend", [527.24, 803.66, 0.67, 544.95, 5818.84], "meta", false, "Was under Operational cost in the sheet"),
      line("ad_spend", "Facebook", [11.58], undefined, false, "Was under Operational cost in the sheet"),
      line("ad_spend", "TikTok ad spend (Lumé)", [8160, 908.69], "tiktok", false, "Was under Operational cost in the sheet"),
      line("cog", "Cost of goods", [10788.88], "cogs", false),
      line("refunds", "Refunds", [50.96, 345.34], "refunds", false),
      line("refunds", "Dispute fees"),
      line("transactional", "Payment processing fees (Shopify)", [], "payment_fees", false),
      line("transactional", "Whop x Whale"),
      line("transactional", "Whale checkout", [185.45], undefined, false, "Was under Operational cost in the sheet"),
      line("transactional", "Zakelijk betaalverkeer (bank costs)", [38.76], undefined, false, "Was under Operational cost in the sheet"),
      line("personal", "Salary"),
      line("personal", "Dinner with supplier"),
      line("extra", "Bookkeeping / accountant", [193.6]),
      line("extra", "Business trip"),
      line("extra", "Mastermind"),
      line("extra", "Clothing research", [230]),
      line("extra", "1-on-1 coaching Jessy", [7500]),
    ],
    goalsLast: [],
    goalsNext: [],
  }
}
