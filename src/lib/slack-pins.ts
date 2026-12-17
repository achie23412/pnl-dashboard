// The pinned post of every supplier chat (slack-pins-v4.md, owner 13 Dec 2026). Two separate sets, never mixed:
// USAdrop = the Google stores (clothes) from the switch order on, ShipGoods = Lumé (glasses) and the Google orders before it. Every pin has the same 5 parts (what this chat
// is for / when we post / what you do / how to answer / rules), after Arthur & Bryan's video. Answers are short, in the
// supplier's own words (read by slack-cases.ts parseWords / parseReply and slack-lists.ts pieces). Plain text, no emojis.
// Owner 13 Dec 2026 (late): every order is its own message with its own thread ("so we know per order, get replies per
// order, and can check per order"): the bot's updates, the supplier's answers and customer service's actions all go in
// that thread. Shipped / delivered needs no answer (Shopify tracking and 17TRACK update the message by themselves).
// USAdrop prices only count in its quotation sheet. #order-updates (shipped orders) and #sizing are their own chats.
import type { Topic, Supplier } from "./slack-cases"

// Which orders each supplier ships (owner, 17 Dec 2026, Slack findings: the pins said the old supplier = Lumé only, so
// orders from before the switch were asked about in the USAdrop chats). Same numbers as Store Settings (usadrop_from_order).
// The USAdrop pins never name the old supplier.
const WHAT_USADROP = "Google store (Walsh & Farley from #1133, Carter & Collins from #1064, Susan & Allen from #51037, every Helen Downey order; older orders are with our other supplier)"
const WHAT_OLD = "Lumé and older Google store (Walsh & Farley up to #1132, Carter & Collins up to #1063, Susan & Allen up to #51036)"
const LIST_TIME = "One message per order, as soon as the order needs you"
const THREAD = "Every order has its own message. Answer in the thread of that order, in your own short words. No order number needed."
const DONE = "When it's solved the message says \"Status: done\". You can always scroll back per order."
const block = (lines: string[]) => "```" + lines.join("\n") + "```"
const part = (title: string, lines: (string | false)[]) => [`*${title}*`, ...lines.filter((x): x is string => x !== false)].join("\n")

export function casePin(topic: Topic, s: Supplier): string {
  const U = s === "usadrop"
  // Angel (customer service) posts customer problems herself, one message per order, like on WhatsApp (owner 13 Dec 2026)
  const angel = (examples: string[], address = false) => part("Customer service (Angel)", [
    "Customer problems only reach Angel, so she posts them here herself: one new message per order, like on WhatsApp.",
    block(examples),
    `Photos (circle the problem)${address ? " and a new address (the labelled block)" : ""} go in that thread. The supplier answers in that thread. Never post the same order twice: reply in its thread.`,
  ])
  const S = U ? "USAdrop" : "ShipGoods"
  const last = U ? "You can also see this on your dashboard." : "Everything you need is in this chat."
  const what = U ? WHAT_USADROP : WHAT_OLD
  const chat = (t: string) => (U ? `#usadrop-${t}` : `#${t}`)
  const rules = (xs: string[]) => part("Rules", [...xs, last].map((x) => `- ${x}`))
  const head = (title: string, line: string) => `*${title} · ${S}*\n${line}`
  const sections = (xs: string[]) => xs.join("\n\n")

  const parts: Partial<Record<Topic, string>> = {
    "order-status": sections([
      head("ORDER STATUS", `${what} orders that are not shipped yet.`),
      part("When we post", [
        `${LIST_TIME}.`,
        "We post an order when it has no tracking 3 days after the order.",
        `Shipped orders with a problem (stuck, lost, not received, returned) go to ${chat("order-updates")}.`,
        DONE,
      ]),
      part("What you do", [
        "1. Ship the order and put the tracking in Shopify. That's all: the message updates by itself. No need to tell us.",
        "2. Only answer when you have a ship date or a problem.",
        `3. ${THREAD}`,
      ]),
      part("How to answer (in the order's thread)", [block([
        "ship 16 Dec",
        `out of stock (add photos of 2 similar ${U ? "styles" : "frames"})`,
      ])]),
      part("What the message title means", [
        "NOT SHIPPED = no tracking yet. Ship it, or send the ship date. Day 5 and day 7 we remind you in the thread.",
        "Status: waiting for us = we are handling it. Nothing to do.",
      ]),
      rules([
        "Answer the same day.",
        "Ship within 5 working days. Day 7 = the customer gets a refund.",
      ]),
    ]),

    "order-updates": sections([
      head("ORDER UPDATES", `${what} orders that are shipped but have a problem: stuck, lost, delivered but not received, or returned to you.`),
      part("When we post", [
        `${LIST_TIME}.`,
        "- The bot: the tracking has not moved for 3 days, or the carrier shows a problem.",
        "- Angel: the customer says it never arrived, or it went back to you.",
        DONE,
      ]),
      part("What you do", [
        "1. Check with the delivery company.",
        "2. Lost or stuck: resend and put the new tracking in Shopify. The message updates by itself.",
        "3. Delivered: send the proof of delivery photo.",
        `4. ${THREAD}`,
      ]),
      part("How to answer (in the order's thread)", [block([
        "let me check",
        "lost, will resend",
        "delivered (add the proof photo)",
        "returned, price 19.44 to resend",
      ])]),
      angel(U ? ["1019 · Walsh & Farley – customer did not receive it, tracking says delivered", "1002 · Carter & Collins – no movement since 30 Nov"] : ["118714 · Lumé – customer did not receive it, tracking says delivered", "119019 · Lumé – no movement since 30 Nov"], true),
      rules([
        "Answer within 1 working day.",
        "Lost or stuck = free resend.",
        "Wrong address from the customer = tell us the price first (\"price 19.44\"). Resend only when the thread says \"paid, please resend\".",
      ]),
    ]),

    "address-errors": sections([
      head("ADDRESS PROBLEMS", `${what} orders that can't ship because the address is wrong or missing.`),
      part("When we post", [`${LIST_TIME}.`]),
      part("What you do", [
        "1. DON'T SHIP YET: keep the order. We are asking the customer.",
        "2. SHIP NOW: the new address is in the order's thread. Ship it to that address and put the tracking in Shopify.",
        "3. Nothing to answer. The message updates by itself once the tracking is in Shopify.",
        "Angel puts the new address in the order's thread (the labelled block). Then ship it to that address.",
      ]),
      rules([
        "Never ship to the old address. Never guess an address.",
        `No answer from the customer in 5 days = we cancel the order in ${chat("open-orders")}.`,

      ]),
    ]),

    "order-changes": sections([
      head("STOP AND CHANGE ORDERS", `${what} orders you must not ship, or must change before you ship.`),
      part("When we post", ["Angel posts one message per order, right away, any day: a cancellation or a change from the customer."]),
      part("What you do", [
        "1. Cancelled = do not ship this order.",
        `2. Change = change the order as the message says (${U ? "size, colour" : "frame, colour"}, address) before you ship.`,
        "3. Answer in the thread of that order: done, already shipped (and the tracking), or can intercept.",
      ]),
      part("How to answer (in the order's thread)", [block(["done", "already shipped UL756843338YP", "can intercept"])]),
      angel(U ? ["1016 · Carter & Collins – cancelled, please don't ship", "1003 · Walsh & Farley – customer wants size M instead of S"] : ["120016 · Lumé – cancelled, please don't ship", "120003 · Lumé – customer wants Clear Silver instead of Black"], true),
      rules([
        "Answer within 2 hours.",
        "Cancelled = never ship this order.",
        "Already shipped? Send the tracking, and tell us if you can still stop it.",
      ]),
    ]),

    "quality-check": sections([
      head("QUALITY CHECK", U
        ? "Google store best sellers we want to check before we sell more, and clothes that arrived wrong."
        : "Lumé best sellers we want to check before we sell more, and glasses that arrived wrong."),
      part("When we post", [
        `- Best seller: when a ${U ? "product" : "frame"} sells 5 times or more in 7 days. One message per ${U ? "product" : "frame"}, max 3 a day.`,
        "- Bad items: Angel posts one message per order.",
        `- Size problems go to ${chat("sizing")}.`,
      ]),
      part("Best seller: what we need from you", U ? [
        "Each message shows the product, how often it sold, your quotation, our price and the cost of goods.",
        "1. Real photos on a mannequin or model",
        "2. A short video: how it looks and how it moves",
        "3. The exact size chart / size table",
        "4. Is it true to size?",
        "5. Material: real fabric or a mix? What is it exactly?",
        "6. Does our product image match the item in real life?",
        "7. Can you do us a better price?",
        "8. Refunds and returns: if we get a lot of returns, is it caused by any of the reasons above?",
      ] : [
        "Each message shows the frame, how often it sold, your price, our price and the cost of goods.",
        "1. Real photos of the frame worn on a face, front and side",
        "2. A short video: how it looks and how the hinges open and close",
        "3. The exact measurements: lens width, bridge, temple length, frame width",
        "4. Does it fit a normal face, or is it small / wide?",
        "5. Material: frame (metal, acetate, plastic) and lenses (UV400? polarised?)",
        "6. Does our product image match the frame in real life (colour, chrome, logo)?",
        "7. Can you do us a better price?",
        "8. Refunds and returns: if we get a lot of returns, is it caused by any of the reasons above?",
      ]),
      part("How to answer a best seller", [
        `Send the photos, the video and the ${U ? "size chart" : "measurements"} in its thread. Then write:`,
        block(U
          ? ["True to size: yes", "Material: 70% wool, 30% polyester", "Matches our image: yes", "Better price: 16.90", "Returns: none"]
          : ["Fit: normal", "Material: metal frame, UV400 lenses, not polarised", "Matches our image: yes", "Better price: 4.90", "Returns: none"]),
      ]),
      part("Bad items", [
        `${U ? "Wrong item, wrong size or colour, broken or missing" : "Wrong frame or colour, broken, scratched, missing case or logo faded"}. Answer in the thread of that order:`,
        block(["wrong colour packed, will resend", "need photo"]),
        "A resend: put the tracking in Shopify, the message updates by itself.",
      ]),
      angel(U ? ["1123 · Walsh & Farley – received the wrong colour, it should be navy", "1090 · Carter & Collins – zipper broken (photo in the thread)"] : ["119123 · Lumé – received incorrect color, it should be clear silver", "120193 · Lumé – logo faded, can we process a replacement?"]),
      rules([
        "Answer within 2 working days.",
        "Real photos of the real stock. No catalogue photos.",
        `Your mistake (wrong item, wrong ${U ? "size" : "frame"}, broken) = free resend.`,
      ]),
    ]),

    sizing: sections([
      head("SIZING", U ? "Google store clothes where the customer says the size is wrong: runs small, runs big, or the wrong size was sent." : "Lumé frames where the customer says the size is wrong: too small, too wide, or the wrong frame was sent."),
      part("When we post", ["Angel posts one message per order, with the size ordered and what the customer says."]),
      part("What you do", [
        `1. Measure the real ${U ? "item, flat" : "frame"} (not the ${U ? "size chart" : "product page"}).`,
        `2. Check the right ${U ? "size" : "frame"} was packed.`,
        `3. ${THREAD}`,
      ]),
      part("How to answer (in the order's thread)", [block(U
        ? ["Size: M", "Chest: 52 cm", "Length: 70 cm", "Waist: -", "Right size packed: yes / no"]
        : ["Lens width: 52 mm", "Bridge: 18 mm", "Temple length: 145 mm", "Frame width: 140 mm", "Right frame packed: yes / no"])]),
      angel(U ? ["1131 · Susan & Allen – size M runs small, customer is normally M (chest 96 cm)", "1088 · Carter & Collins – ordered L, received M"] : ["120144 · Lumé – frame too small, customer has a wide face", "120150 · Lumé – ordered Malibu Black, received Original Black"]),
      rules([
        "Answer within 2 working days.",
        `Wrong ${U ? "size" : "frame"} packed = your mistake = free resend.`,
        "We use your measurements to fix our size chart.",
      ]),
    ]),

    "price-deductions": sections([
      head("PRICES", U ? "Better prices for Google store products: products that cost us too much, and products that sell a lot." : "Better prices for Lumé frames: frames that cost us too much, and frames that sell a lot."),
      part("When we post", [
        "One message per product, max 15 new a day, the worst first.",
        `HIGH COST = every ${U ? "product" : "Lumé frame"} we sell where your price is more than 32% of our selling price.`,
        `PRICE REQUEST = a ${U ? "product" : "frame"} sold 20 times in 30 days. We ask for a better price per item. At 60 sold we ask again in the same thread.`,
        ...(U ? ["AGREED – UPDATE YOUR SHEET = we agreed a new price. Change it in your quotation sheet."] : []),
      ]),
      part("What a message looks like", [block(U
        ? ["HIGH COST · Cable Knit Jumper (Carter & Collins)", "Quotation: $38.00", "Price: £89.99", "COGS: 42%", "Can you do: $34.10 or less"]
        : ["HIGH COST · Eclipse Clear Silver (Lumé)", "Quotation: $11.20", "Price: $29.95", "COGS: 37%", "Can you do: $8.98 or less"])]),
      part("What you do", U ? [
        "1. HIGH COST or PRICE REQUEST: answer in the product's thread with your new price per item, or \"can't\" and why.",
        "2. AGREED: change the price in your quotation sheet. The message updates by itself.",
        "3. Want to change a price yourself? Change it in your quotation sheet. We see it the next day.",
        "4. New products without a price: see #usadrop-quotations.",
      ] : [
        "1. HIGH COST or PRICE REQUEST: answer in the product's thread with your new price per item, or \"can't\" and why.",
      ]),
      part("How to answer (in the product's thread)", [block(U ? ["34.00", "can't, the factory price went up"] : ["8.90", "can't, the factory price went up"])]),
      ...(U ? [] : [part("You correct a price yourself?", ["Post it like this:", block([
        "Product: Eclipse Clear Silver",
        "Link: lumeglasses.com/products/eclipse-clear-silver",
        "Orders: 118845, 118846",
        "Old price: 11.20",
        "New price: 9.40",
        "From: 12 Dec",
      ])])]),
      rules([
        "Answer within 2 working days.",
        "Prices in USD, product + shipping.",
        "Can't go lower? Tell us why. We then decide: keep it, raise our price or stop selling it.",
        "Your quoted price is fixed per item. A lower price for 2 or more of the same item in one order is welcome.",
        "An agreed price counts on every invoice from that date. We check every invoice against it.",
      ]),
    ]),

    "supplier-payments": sections([
      head("CREDITS", `Money to take off your next ${U ? "Google store" : "Lumé"} invoice.`),
      part("When we post", [`One message every Monday, only when ${U ? "we paid more than the agreed price" : "we were billed more than your own quote"} or you made a mistake.`]),
      part("What you do", ["1. Check the lines.", "2. Take the total off your next invoice.", "3. Answer in the thread."]),
      part("How to answer", [
        block(["Credited: 41.12", "On invoice: 16 Dec"]),
        "Don't agree with a line? Write:",
        block([U ? "1153 not agreed, the reason" : "118853 not agreed, the reason"]),
      ]),
      rules(["Take it off the next invoice.", `We check every invoice against your ${U ? "agreed prices" : "quote"}.`]),
    ]),

    "supplier-discussions": sections([
      head("PRODUCT QUESTIONS", U
        ? "Questions about a Google store product, not about one order: stock, real photos, other colours, similar styles, new products."
        : "Questions about a Lumé frame, not about one order: stock, real photos, other colours, cases and packaging, logo or customs problems, new frames."),
      part("When we post", ["When we have a question. You can also ask here."]),
      part("How to ask", [block(U
        ? ["Product: Cable Knit Jumper · Carter & Collins", "Link: carterandcollins.com/products/cable-knit-jumper", "Question: is navy in stock?"]
        : ["Product: Eclipse Clear Silver · Lumé", "Link: lumeglasses.com/products/eclipse-clear-silver", "Question: is this in stock?"])]),
      part("What you do", ["Answer in the thread of the question."]),
      rules([`One message per ${U ? "product" : "frame"}. All answers in its thread.`, "Order problems go in the order chats, not here."]),
    ]),

    announcements: sections([
      head("ANNOUNCEMENTS", "News everyone must know: holidays, delays, stock problems, new rules."),
      part("Who posts", ["Both of us. Only news here."]),
      part("How to post", [block(["What: Chinese New Year, warehouse closed", "When: 10 Feb – 17 Feb", `Which orders: all ${U ? "Google store" : "Lumé"} orders`, "What happens: orders ship from 18 Feb"])]),
      rules(["Only news here. Questions go in the right chat.", "Holidays: post 2 weeks before.", "Holiday days don't count for any deadline."]),
    ]),
  }
  return parts[topic] || ""
}

// Coach Kevin's quotation chat (USAdrop only, 12 Dec 2026): products waiting for a price, filled in on the dashboard
// Owner 13 Dec 2026: only the 16 existing channels; every pin is EDITED in place, never posted new.
// #open-orders = order status + cancel/change, #supplier-discussions = product questions + announcements,
// #usadrop-price-deductions = prices + Kevin's quotations.
export const PIN_CHANNELS = ["open-orders", "order-updates", "address-errors", "quality-check", "sizing", "price-deductions", "supplier-payments", "supplier-discussions"] as const
export type PinChannel = (typeof PIN_CHANNELS)[number]
const partOf = (txt: string, title: string) => txt.split("\n\n").find((p) => p.startsWith(`*${title}*`)) || ""
const bodyOf = (p: string) => p.split("\n").slice(1)
const withRules = (rulesPart: string, extra: string[]) => {
  const lines = bodyOf(rulesPart)
  return part("Rules", [...lines.slice(0, -1), ...extra.map((x) => `- ${x}`), ...lines.slice(-1)])
}
export function channelPin(ch: PinChannel, s: Supplier): string {
  const U = s === "usadrop"
  const S = U ? "USAdrop" : "ShipGoods"
  const what = U ? WHAT_USADROP : WHAT_OLD
  if (ch === "open-orders") {
    const a = casePin("order-status", s), b = casePin("order-changes", s)
    return [
      `*OPEN ORDERS · ${S}*\n${what} orders that are not shipped yet: late orders, and orders to cancel or change before you ship.`,
      partOf(a, "When we post"), partOf(a, "What you do"), partOf(a, "How to answer (in the order's thread)"), partOf(a, "What the message title means"),
      part("Cancel or change before you ship", [...bodyOf(partOf(b, "What you do")), ...bodyOf(partOf(b, "How to answer (in the order's thread)"))]),
      partOf(b, "Customer service (Angel)"),
      withRules(partOf(a, "Rules"), ["Cancel or change: answer within 2 hours. Cancelled = never ship it."]),
    ].join("\n\n")
  }
  if (ch === "supplier-discussions") {
    const c = casePin("supplier-discussions", s), d = casePin("announcements", s)
    return [
      `*SUPPLIER DISCUSSIONS · ${S}*\n${c.split("\n")[1]} And announcements: holidays, delays, stock problems, new rules.`,
      partOf(c, "When we post"), partOf(c, "How to ask"), partOf(c, "What you do"),
      part("Announcements", ["Both of us post news here, as its own message:", ...bodyOf(partOf(d, "How to post"))]),
      withRules(partOf(c, "Rules"), ["Holidays: post 2 weeks before. Holiday days don't count for any deadline."]),
    ].join("\n\n")
  }
  if (ch === "price-deductions" && U) {
    const e = casePin("price-deductions", s).replace("4. New products without a price: see #usadrop-quotations.", "4. New products without a price: see Quotations below.")
    const q = quotationsPin()
    const parts = e.split("\n\n")
    const r = parts.findIndex((p) => p.startsWith("*Rules*"))
    const quotes = part("Quotations (new products without a price)", [...bodyOf(partOf(q, "When we post")), ...bodyOf(partOf(q, "What you do"))])
    return [...parts.slice(0, r), quotes, withRules(parts[r], ["Quotations: within 2 working days, most urgent first. Only the quotation sheet counts for a quotation."])].join("\n\n")
  }
  return casePin(ch as Topic, s)
}

export function quotationsPin(): string {
  return [
    "*QUOTATIONS · USAdrop*\nNew Google store products that need your price before we sell them, and live products without a price.",
    part("When we post", [
      "At most once a day, only when there is something new: \"20 products ready for quotation, please quote them in the sheet\" with the link to our quotation sheet.",
      "Products that sold 5 times or more in 7 days without a price are listed first: those are the most urgent.",
    ]),
    part("What you do", [
      "1. Open the link: the KEANO & USAdrop quotation sheet (product link and country per row).",
      "2. Per product: one price per item incl. shipping (USD) in the price($) column, one fixed price for all variants.",
      "3. Can't get it: write \"no stock\" in the note. Not in stock = we don't list it.",
      "4. Nothing to answer here. We read the sheet every 2 hours.",
    ]),
    part("Rules", [
      "- Quote within 2 working days. Most urgent first.",
      "- Only the sheet counts. A price typed in Slack is not used.",
      "- Your price is used for every invoice of that product.",
    ]),
  ].join("\n\n")
}
