// The out-of-stock email filled in from the Shopify order (oosEmailFor in src/lib/supplier-issues.ts). Run: npm test
// Owner, 18 Dec 2026: "can we automate the sent email to customer". Only real data, nothing missing, no placeholders.
import { test } from "node:test"
import assert from "node:assert/strict"
import "./fake-app.mjs"

const { oosEmailFor, oosVariant, wholeStyleOut, oosMoney } = await import("../src/lib/supplier-issues.ts")

const issue = (o = {}) => ({
  id: 1, store: "Susan & Allen", product_name: "Women's Plus Size Sequin Formal Dress – V Neck Flutter Sleeve Mermaid", product_id: null,
  variant: "Dark Purple / 18", order_number: "#51123", problem: "Out of stock", details: null, alt_link: null, photos: [], messages: [], ...o,
})
const facts = (o = {}) => ({ firstName: "Jane", email: "x@example.com", currency: "USD", item: { title: "Women's Plus Size Sequin Formal Dress", variant: "Dark Purple / 18", qty: 1, paid: 59.95 }, otherItems: 0, cancelled: false, fulfilled: false, ...o })

test("#51123: USAdrop says the entire style is out of stock, so no 'another size or colour' option (C8)", () => {
  const it = issue({ messages: [{ by: "USAdrop", text: "The entire style is out of stock, and the similar styles are a bit more expensive.", at: "2026-12-18T11:07:00Z" }] })
  assert.equal(wholeStyleOut(it), true)
  assert.equal(oosVariant(it), "")
  const m = oosEmailFor(it, facts())
  assert.deepEqual(m.missing, [])
  assert.equal(m.subject, "Order #51123 – an item is out of stock")
  assert.match(m.body, /^Hi Jane,/)
  assert.match(m.body, /Women's Plus Size Sequin Formal Dress from your order is out of stock and we can't send it/)
  assert.doesNotMatch(m.body, /another size or colour/)
  assert.match(m.body, /up to \$59\.95\) from https:\/\/susanandallen\.com/)
  assert.match(m.body, /A refund of \$59\.95 for that item\./)
  assert.doesNotMatch(m.body, /\[[A-Z]/) // no placeholders
  assert.doesNotMatch(m.body, /Your other item/)
})

test("one size or colour out (C9): the size option, the similar item first, other items ship", () => {
  const it = issue({ photos: [{ path: "a.jpg", name: "a.jpg", by: "USAdrop", uploaded_at: "", kind: "alternative" }] })
  const m = oosEmailFor(it, facts({ otherItems: 1, currency: "GBP", item: { title: "x", variant: null, qty: 2, paid: 80 } }))
  assert.equal(m.subject, "Order #51123 – your size or colour is out of stock")
  assert.match(m.body, /in Dark Purple \/ 18 is out of stock\. You can choose:/)
  assert.match(m.body, /1\. A very similar item instead, at no extra cost \(photo attached\)\./)
  assert.match(m.body, /2\. The same item in another size or colour/)
  assert.match(m.body, /A refund of £80\.00 for those items\./)
  assert.match(m.body, /Your other item\(s\) will ship as normal\. Reply/)
})

test("missing data is named and nothing is made up", () => {
  const m = oosEmailFor(issue(), facts({ email: null, item: null, firstName: null }))
  assert.equal(m.missing.length, 2)
  assert.match(m.body, /^Hi there,/)
  assert.equal(oosEmailFor(issue(), facts({ fulfilled: true })).missing.length, 1)
  assert.equal(oosMoney(12.5, "EUR"), "€12.50")
})

test("step 2 taken back: #51123 ('nvm not yet. wrong sent ^') and the Undo text", async () => {
  const { oosStep, OOS_TEXT, OOS_UNDO } = await import("../src/lib/supplier-issues.ts")
  const k = (text) => ({ by: "Keano", text, at: "" })
  assert.equal(oosStep({ messages: [{ by: "USAdrop", text: "The entire style is out of stock", at: "" }, k(OOS_TEXT.asked), k("nvm not yet. wrong sent ^")] }), null)
  assert.equal(oosStep({ messages: [k(OOS_TEXT.asked), k(OOS_UNDO)] }), null)
  assert.equal(oosStep({ messages: [k(OOS_TEXT.asked), k(OOS_UNDO), k(OOS_TEXT.asked)] }), "asked")
  assert.equal(oosStep({ messages: [k(OOS_TEXT.asked), k("Not yet shipped? Please check")] }), "asked")
})

test("Ask Angel in Slack: the order, the item, different item or refund, and the hold", async () => {
  const { oosAskText } = await import("../src/lib/supplier-issues.ts")
  const it = { product_name: "Women's Velvet Midi Dress", variant: "Dark Purple / 18", details: "", messages: [{ by: "USAdrop", text: "The entire style is out of stock, and the similar styles are a bit more expensive.", at: "" }] }
  assert.equal(oosAskText(it, "51123", "Susan & Allen"), "Order #51123 (Susan & Allen): Women's Velvet Midi Dress (Dark Purple / 18) is out of stock. Please email the customer and ask if they want a different item or a refund (CS playbook C8). Reply here with what they choose. USAdrop: please hold this order until then.")
})
