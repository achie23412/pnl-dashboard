// Regression tests for the suppliers' own words (src/lib/slack-words.ts). Run: npm test
// Owner, 17 Dec 2026: "fix all and learn it and don't make these mistakes again". Every supplier or team message that the
// bot once misread is a case here, with where it came from. When a new wording is missed: add it to slack-words.ts AND here.
import { test } from "node:test"
import assert from "node:assert/strict"
import { parseWords, replyWords, plainQuote, orderNumbersIn, saysCancelled, supplierByNumber, wrongChat, requestKind, productKeys, supplierCost } from "../src/lib/slack-words.ts"

const stock = (t) => parseWords(t).problem === "out of stock"
const sizeGone = (t) => parseWords(t).size_missing === "1"

test("out of stock, as USAdrop and ShipGoods write it (missed on #51037/#51066/#51071/#51097, Dec 2026)", () => {
  for (const t of ["out of shock", "Out of stock", "sold out", "no stock", "no more stock", "this item is out of stok", "not in stock now", "the stock is finished", "discontinued by the factory"]) {
    assert.ok(stock(t), t)
  }
})

test("the customer's size isn't available", () => {
  for (const t of ["doesn't have an S size", "the factory doesn't have an S size", "we don't have this size", "maximum size is 44", "largest size is EU 49", "only available in S-L", "Only available in size M", "size XL not available", "no size 3XL", "the factory doesn't have size XL", "this colour is not available in that size", "it doesn’t have an S size"]) {
    assert.ok(sizeGone(t), t)
  }
})

test("a similar item offered instead = out of stock (#51097, #51071, 17 Dec 2026)", () => {
  for (const t of [
    "Hi @Angel, this is the closest similar style we could find to your product. Please confirm, or you can check with the customer.",
    "May I ask if the customer has replied Can we ship this similar style",
    "pls confirm similar product",
  ]) assert.ok(stock(t), t)
})

test("normal answers are NOT read as out of stock", () => {
  for (const t of ["ship 16 Dec", "shipped UL756843338YP", "true to size, cotton", "we don't have the size chart yet", "price 14.70", "will resend tomorrow", "the max is 2 weeks"]) {
    assert.ok(!stock(t) && !sizeGone(t), t)
  }
})

test("not our order (USAdrop about orders from before the switch)", () => {
  for (const t of ["not ours", "this order might not be fulfilled by us", "this is not within our scope", "we couldn't find this order", "can't find the order in our system", "not in our order list", "other supplier"]) {
    assert.equal(parseWords(t).not_ours, "1", t)
  }
  assert.equal(parseWords("shipped today").not_ours, undefined)
})

test("a product link's number is not a tracking code (#51037: 1688 offer 1067773481076 read as tracking)", () => {
  const r = parseWords("It's out of stock. This is the closest similar style we could find, please confirm.\n<https://detail.1688.com/offer/1067773481076.html>")
  assert.equal(r.problem, "out of stock")
  assert.equal(r.tracking, undefined)
  assert.equal(parseWords("similar one https://detail.1688.com/offer/966710118363.html").tracking, undefined)
  assert.equal(parseWords("shipped YT2512345678901234 <https://t.17track.net/en>").tracking, "YT2512345678901234")
})

test("tracking and ship dates still read", () => {
  assert.equal(parseWords("shipped UL756843338YP").tracking, "UL756843338YP")
  assert.equal(parseWords("ship 16 Dec").ship_date, "16 dec")
})

test("order numbers in a message", () => {
  assert.deepEqual(orderNumbersIn("#1169 This order wasn't quoted"), ["1169"])
  assert.deepEqual(orderNumbersIn("<@U0BHKJW287N> 1169 - cancel order"), ["1169"]) // Slack sends a tag as <@U…>
  assert.deepEqual(orderNumbersIn("order 51096 new address"), ["51096"])
})

test("cancelled vs not cancelled", () => {
  assert.ok(saysCancelled("This order wasn't quoted because we cancelled it as requested"))
  assert.ok(!saysCancelled("can't cancel, already shipped"))
  assert.ok(!saysCancelled("not cancelled yet"))
})

test("which supplier ships an order (switch: W&F #1133, C&C #1064, S&A #51037, Helen Downey all = #1)", () => {
  assert.equal(supplierByNumber(1133, "1132"), "shipgoods")
  assert.equal(supplierByNumber(1133, "#1133"), "usadrop")
  assert.equal(supplierByNumber(1064, "1063"), "shipgoods")
  assert.equal(supplierByNumber(51037, "51036"), "shipgoods")
  assert.equal(supplierByNumber(51037, "#51037"), "usadrop")
  assert.equal(supplierByNumber(51037, "1037"), "usadrop") // ShipGoods' way of writing S&A numbers
  assert.equal(supplierByNumber(1, "1005"), "usadrop") // Helen Downey: all
  assert.equal(supplierByNumber(null, "120877"), "shipgoods") // Lumé: never switched
})

test("wrong chat only when every store with that number agrees", () => {
  assert.equal(wrongChat([{ store: "Walsh & Farley", supplier: "shipgoods" }], "usadrop"), "shipgoods")
  assert.equal(wrongChat([{ store: "Walsh & Farley", supplier: "usadrop" }], "usadrop"), null)
  // #1100: W&F (old supplier) and C&C (USAdrop) both have it, the message doesn't say which: say nothing
  assert.equal(wrongChat([{ store: "Walsh & Farley", supplier: "shipgoods" }, { store: "Carter & Collins", supplier: "usadrop" }], "usadrop"), null)
  assert.equal(wrongChat([], "usadrop"), null)
})

test("our team's requests (Angel's cancel / change / address for #1197, #1215, #1194, #51096)", () => {
  assert.equal(requestKind("#1197 please cancel this order, customer asked"), "Cancel")
  assert.equal(requestKind("No dont ship this one!"), "Cancel")
  assert.equal(requestKind("#51096 new address: 12 Main Street, apt 4"), "Address")
  assert.equal(requestKind("#1215 can you change the size to M"), "Change")
  assert.equal(requestKind("#1194 swap the colour to black instead"), "Change")
  assert.equal(requestKind("#1169 cancelled as requested"), null) // a cancel that's done
  assert.equal(requestKind("where is #1150?"), null)
})

test("one best-seller check per product ('Semi' and 'Semi.' were two checks)", () => {
  const a = productKeys("LUMEGLASSES", "Semi", "8123456789")
  const b = productKeys("LUMEGLASSES", "Semi.", null)
  const c = productKeys("LUMEGLASSES", "Semi Clear", "8123456789")
  assert.ok(a.some((k) => b.includes(k)), "same title apart from punctuation")
  assert.ok(a.some((k) => c.includes(k)), "same Shopify product id")
  assert.ok(!productKeys("LUMEGLASSES", "Semi 2", null).some((k) => b.includes(k)))
})

test("asks us something: supplier questions that waited days for our answer (Slack read-back, 20 Dec 2026)", async () => {
  const { asksUs } = await import("../src/lib/slack-words.ts")
  for (const t of [
    "This doesn't have an S size, can we send out an M size",
    "It's out of stock. This is the closest similar style we could find—please confirm. <https://detail.1688.com/offer/123.html?spm=a|link>",
    "out of shock pls confirm similar product",
    "Would you like to use another color, or contact the customer to decide?",
    "Hi <@U123>, Could you double-check the store? I couldn't find this order number under that store",
    "Hi <@U123>, Which store is it? It might not be fulfilled by us.",
    "Should we cancel the order?",
    "Hello friend, the maximum size for this shoe is size 46, not size 48. Can we remove it? Please take a look, thank you",
    "Hi, may I ask if the escalation of the orders will be send in the other chat?",
  ]) assert.ok(asksUs(t), t)
  for (const t of [
    "Hello friend， will ship today and tomorrow！",
    "shipped UL123456789CN",
    "done",
    "Tracking: YT2412345678901234 <https://t.17track.net/en#nums=YT2412345678901234|17track>",
    "#51124 Susan & Allen Men's Burnished Retro Sneakers - Blue / US 10",
    "price 19.44",
  ]) assert.equal(asksUs(t), null, t)
})

test("a colour that must come down = out of stock (#51080, USAdrop, 21 Dec 2026)", () => {
  for (const t of ["This color needs to be taken down.", "this colour has to be taken offline", "We've looked, but we couldn't find this color available on the market right now"]) {
    assert.ok(stock(t), t)
  }
  for (const t of ["the parcel was taken to the post office", "we found this color", "Ok should we put this product offline?"]) assert.ok(!stock(t), t)
})

test("the supplier's own cost, never our selling price (#51124, USAdrop, 18 Dec 2026)", () => {
  assert.equal(supplierCost("Hi <@U0CFZ55KYC8> ,The COG for this product is $52.90, and the selling price is $59. Should we cancel the order?"), 52.9)
  assert.equal(supplierCost("COGS: 31.5"), 31.5)
  assert.equal(supplierCost("the cost price is 18,40 usd"), 18.4)
  assert.equal(supplierCost("product cost $27"), 27)
  assert.equal(supplierCost("The cost of this product is $44.10"), 44.1)
  for (const t of ["the selling price is $59", "resend cost 8.50", "your price is 59.95", "price 19.44", "please adjust the price in time", ""]) assert.equal(supplierCost(t), null, t)
})

// ---- Audit, 22 Dec 2026 ----
test("a question or a condition with 'cancelled' is not a cancelled order (#1169, #1145)", () => {
  for (const t of [
    "#1169 should this order be cancelled?", "#1145 the flight was cancelled, parcel is delayed 3 days", "#1145 if the order is cancelled please tell us",
    "#1169 cancelled?", "Do you want this order to be cancelled",
  ]) assert.ok(!saysCancelled(t), t)
  // a real cancel next to a question stays a cancel
  for (const t of ["Order 1169 has been cancelled", "#1169 we cancelled it. Do you want a refund?", "#1169 cancelled. Should we refund you?", "#1169 cancelled\nshould we refund you?", "cancellation done"]) assert.ok(saysCancelled(t), t)
  // the same for "Supplier confirmed: Yes" on a cancel request (then customer service refunds the order)
  for (const t of ["#1145 if the order is cancelled please tell us", "the flight has been cancelled, 3 days later", "is the order is cancelled?"]) assert.equal(parseWords(t).supplier_confirmed, undefined, t)
  for (const t of ["cancelled", "Order 1169 has been cancelled", "done", "the size is changed"]) assert.equal(parseWords(t).supplier_confirmed, "Yes", t)
})

test("a size or a number after 'ship' is not a ship date", () => {
  for (const t of ["can we ship size 45 instead?", "We can ship size 40 only", "please ship these 2"]) assert.equal(parseWords(t).ship_date, undefined, t)
  assert.equal(parseWords("ship 16 Dec").ship_date, "16 dec")
  assert.equal(parseWords("will ship December 16th").ship_date, "december 16th")
  assert.equal(parseWords("we ship on 3 january").ship_date, "3 january")
  assert.equal(parseWords("will ship tomorrow").ship_date, "tomorrow")
})

test("a promise to ship within some days, before a date or on 'the 23rd' is still a promise", () => {
  const cases = { "will ship within 3 days": "within 3 days", "ship within 2 working days": "within 2 working days", "We will ship before 25 Dec": "before 25 dec", "ship around Dec 25": "around dec 25", "we ship on the 23rd": "the 23rd" }
  for (const [t, want] of Object.entries(cases)) assert.equal(parseWords(t).ship_date, want, t)
  for (const t of ["ship 2 pieces", "ship within the box", "please ship the 2 coats", "ship before we pay"]) assert.equal(parseWords(t).ship_date, undefined, t)
})

test("'not out of stock' is not out of stock", () => {
  const r = parseWords("not out of stock, will ship tomorrow")
  assert.equal(r.problem, undefined)
  assert.equal(r.ship_date, "tomorrow")
  assert.ok(stock("black is not out of stock, white is sold out"))
})

test("our own team's question in a thread is not the supplier's answer", () => {
  for (const t of ["Hi Celine, is this out of stock?", "Did you ship today?", "Is it delivered or lost?", "is it #1145, shipped UL756843338YP?"]) {
    assert.deepEqual(replyWords(t, false), { raw: t }, t)
    assert.ok(Object.keys(replyWords(t, true)).length > 1, t) // the same words from the supplier are still read
  }
  assert.equal(replyWords("please resend", false).fix, "Resend")
})

test("USAdrop's price for an order, as they write it", () => {
  for (const [t, n] of [["23.50", "23.50"], ["quote: $23.50", "23.50"], ["order quote 23,50", "23.50"], ["price 23.50", "23.50"], ["The price is $23.50.", "23.50"], ["cost is 18 usd incl. shipping", "18"], ["$23.50 including shipping.", "23.50"]]) assert.equal(plainQuote(t), n, t)
  for (const t of ["#1145", "UL756843338YP", "ship 16 Dec", "1145 price 23.50", "51124 is 23.50", ""]) assert.equal(plainQuote(t), null, t)
})
