// Disputes: the evidence pack shows what really happened with this reason, not a guessed win chance (owner, 2 Jan 2027:
// "go fix all"). The real page with its evidence part; the answers of /api/disputes are made up.
import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import { app, stub, load } from "./helpers/app.mjs"
import { mount } from "./helpers/ui.mjs"

stub("react", ["useState", "useEffect", "useMemo", "useCallback", "useRef", "Fragment"]) // this page also uses Fragment
stub("@/components/ui", ["Panel", "Badge", "Button", "Notice", "Loading", "EmptyState", "TH", "TD", "ROW_BORDER"])
stub("@/components/motion", ["PickLine"])
stub("@/components/PageShell", ["PageShell"])
stub("@/components/FixBanner", ["FixBanner"])
stub("@/components/PillSelect", ["FilterBar", "PillSelect"])
stub("@/components/FilterSelect", ["FilterSelect", "EMPTY_FILTER", "passes"])
stub("@/components/Section", ["More", "FoldLine"])
stub("@/components/OrderRefundBadge", ["OrderRefundBadge"])
stub("@/lib/live", ["useLiveReload"])

const WF = "Walsh & Farley", CC = "Carter & Collins", STORES = ["LUMEGLASSES", WF, CC, "Susan & Allen", "Helen Downey"]
const kids = (p) => p.children ?? null
const none = () => null
let disputes, stores
const dispute = (store, status, o = {}) => ({ key: `${store}:${disputes.length}`, store, id: `d${disputes.length}`, type: "CHARGEBACK", status, reason: "PRODUCT_NOT_RECEIVED", amount: 50, currency: "USD", initiated_at: "2026-12-01T00:00:00Z", evidence_due_by: null, evidence_sent_on: "2026-12-05", finalized_on: null, order_name: "#1", order_id: null, admin_url: null, source: "payments", decision: null, evidence: {}, note: null, submitted_at: null, ...o })
const add = (n, ...a) => { for (let i = 0; i < n; i++) disputes.push(dispute(...a)) }
beforeEach(() => {
  disputes = []
  stores = STORES.map((store) => ({ store, source: "payments", orders90d: 100, disputes90d: 1, error: null }))
  Object.assign(app, {
    Panel: kids, Badge: kids, Notice: kids, Loading: kids, EmptyState: kids, FilterBar: kids, More: none, FoldLine: none, PageShell: kids, FixBanner: none, PillSelect: none, FilterSelect: none, PickLine: none, OrderRefundBadge: none, useLiveReload: none,
    passes: () => true, EMPTY_FILTER: none, Button: ({ children, ...p }) => ({ type: "button", props: { ...p, children } }),
  })
  globalThis.window = { location: { search: "" } }
  const fields = { uncategorizedText: "", accessActivityLog: "", refundRefusalExplanation: "", refundPolicyDisclosure: "" }
  globalThis.fetch = async (u) => Response.json(String(u).startsWith("/api/disputes/evidence") ? { disputeId: "d0", reason: "PRODUCT_NOT_RECEIVED", status: "NEEDS_RESPONSE", open: true, checks: [], missing: [], comms: { found: false, threads: [], note: null }, filesNeeded: [], fields } : { disputes, stores, whop: [] })
})
// Opens the first dispute, builds its evidence pack and gives the reason line
async function reasonLine() {
  const ui = mount((await load("src/app/disputes/page.tsx")).default)
  await ui.settle()
  ui.all((e) => e.type === "tr" && e.props.onClick)[0].props.onClick()
  await ui.settle()
  await ui.click("Build evidence pack")
  assert.doesNotMatch(ui.text(), /win chance/i)
  return ui.all((e) => e.type === "span" && /^Reason: /.test(e.text))[0].text
}

test("Lumé: its own results only", async () => {
  add(1, "LUMEGLASSES", "NEEDS_RESPONSE", { evidence_sent_on: null })
  add(4, "LUMEGLASSES", "LOST")
  add(5, WF, "WON")
  assert.equal(await reasonLine(), "Reason: product not received") // 4 is too few
  add(2, "LUMEGLASSES", "WON")
  assert.equal(await reasonLine(), "Reason: product not received · won 2 of 6 with this reason")
})

test("a Google store: the Google stores together, and nothing when one of them wasn't read", async () => {
  add(1, WF, "NEEDS_RESPONSE", { evidence_sent_on: null })
  add(3, CC, "LOST")
  add(2, "Susan & Allen", "WON")
  add(5, "LUMEGLASSES", "WON")
  assert.equal(await reasonLine(), "Reason: product not received · won 2 of 5 with this reason")
  stores[3].error = "HTTP 429"
  assert.equal(await reasonLine(), "Reason: product not received")
})
