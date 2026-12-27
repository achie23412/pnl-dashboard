// Customer support handbook shown on Workflows (owner, 13 Dec 2026: "add all instructions for customer support to workflows").
// Source: the CS playbook Claude doc (https://claude.ai/artifact/XcEMWziTBp5iFcTkKm63Fu, tab "Playbook", read 13 Dec 2026)
// plus the owner's decisions in CLAUDE.md (goodwill ladder, published policy wins). Written in the dashboard's own terms:
// the playbook's "Refunds Sheet" = the Refunds / Store Credit pages, "inbound sheet + supplier WhatsApp" = the Slack supplier
// channels and the USAdrop Issues page, "Zendesk" = Commslayer. Points the playbook still marks as open are listed under
// OPEN, never written as a rule.

export const PLAYBOOK_URL = "https://claude.ai/artifact/XcEMWziTBp5iFcTkKm63Fu"

// What each store publishes (live policy pages, read 25 Nov 2026). Agents may give more, never less.
export const CS_POLICY: { point: string; sa: string; cc: string; wf: string }[] = [
  { point: "Market · currency", sa: "US only · USD", cc: "UK only · GBP", wf: "Ireland only · EUR (VAT incl.)" },
  { point: "Support email · hours", sa: "support@susanandallen.com · Mon–Fri 9–17 ET", cc: "support@carterandcollins.com · Mon–Fri 9–17 UK", wf: "support@walshandfarley.com · Mon–Fri 9–17 Irish time" },
  { point: "Money-back guarantee", sa: "30 days from delivery", cc: "30 days from arrival", wf: "30 days from delivery" },
  { point: "Legal cancellation right", sa: "None by law; the 30-day guarantee applies", cc: "14 days from receipt", wf: "14 days from receipt" },
  { point: "Cancel before dispatch", sa: "Full refund, no fee", cc: "Full refund, no fee", wf: "Full refund, no fee" },
  { point: "Exchanges", sa: "None: return and reorder", cc: "None: return and reorder", wf: "None: return and reorder" },
  { point: "Return postage", sa: "Customer pays (change of mind, size). Store pays (faulty, damaged, wrong)", cc: "Same", wf: "Same" },
  { point: "Item condition for a return", sa: "Unused, unwashed, tags on, original packaging", cc: "Same", wf: "Same. A smaller refund if handled beyond trying on" },
  { point: "Faulty item", sa: "Order number + photo → customer picks a replacement or a full refund", cc: "Same, report within 30 days", wf: "Same, 30-day right to reject" },
  { point: "Refund timing", sa: "3–5 business days after the return is checked", cc: "Same", wf: "3–5 working days after approval" },
  { point: "Shipping time", sa: "1–3 days dispatch + 8–14 business days. Free", cc: "1–3 + 8–14 business days. Free", wf: "1–3 + 8–14 business days. Free" },
  { point: "Lost parcel", sa: "Contact us after 7 business days without movement", cc: "Same. Store is responsible until delivered", wf: "Same (7 working days)" },
]

// Read top to bottom: these are the rules for every conversation.
export const CS_RULES: { title: string; items: string[] }[] = [
  {
    title: "Before every reply (in this order)",
    items: [
      "Check it's the customer: the email matches the Shopify order. Not sure? Ask for the order number and the checkout email first. Never share an address, tracking or order details with someone else.",
      "Read the whole conversation, the Shopify order timeline, its notes and tags.",
      "Pick ONE reason (where is my order, cancel, return, faulty…) and follow its flow below.",
      "Urgent first: a chargeback or dispute, a lawyer or regulator threat, or an AMEX order with a complaint. Same shift: address change, cancel before dispatch, delivered-not-received, wrong / missing / faulty item.",
      "Check what was already given: refunds, gift cards and codes in Shopify, the Refunds and Store Credit pages, and what was promised in the emails. Never offer a lower stage than one already offered.",
      "Set the Commslayer status (Open = we're working on it, Pending = waiting on the customer, Resolved = nothing left to do) and write a one-line note: reason, decision, next step, follow-up date.",
    ],
  },
  {
    title: "Stop rules: these come before everything",
    items: [
      "Chargeback or dispute is open: do NOT refund (it would be paid twice). Add the \"dispute\" label, tell Keano the same day and handle it on the Disputes page.",
      "Customer threatens a chargeback: give what they're entitled to straight away. A goodwill case may jump to Stage 3. Anything more: ask Keano.",
      "Lawyer, regulator, privacy / data request, fraud signs, or a shipping country that isn't the store's own (US / UK / Ireland): don't improvise. Send the short \"we're looking into this\" reply and tell Keano.",
      "Customer asks for a legal right (UK / Ireland cancellation within 14 days, a refund for a faulty item): no goodwill ladder, give the right.",
    ],
  },
  {
    title: "Our mistake or the customer's choice?",
    items: [
      "Our mistake: faulty, damaged, wrong item, wrong size sent, missing item, not as described, lost parcel. The customer picks a free replacement or a full refund for that item. Never the goodwill ladder. Photos first.",
      "The customer's choice: doesn't like it, picked the wrong size, changed their mind, slow but arrived. Goodwill ladder, and the 30-day return route always stays open.",
      "A return with no reason: ask the reason first, no offer yet.",
    ],
  },
  {
    title: "Goodwill ladder (only for the customer's choice)",
    items: [
      "Stage 1: 10% refund OR 60% store credit. They keep the item.",
      "Stage 2 (only after Stage 1 was declined): 20% refund OR 80% store credit.",
      "Stage 3 (only after Stage 2 was declined): 30% refund OR 100% store credit.",
      "The customer picks ONE option per stage, never both. A question is not a no, and no reply is not a no.",
      "Still no after Stage 3: the normal return for a full refund under the 30-day guarantee. More than Stage 3: ask Keano first.",
      "Customer asks to return within 30 days: give the return route straight away. Stage 1 may sit next to it as an option. Never make them say no three times first.",
      "Accepted and issued = the ladder ends. Don't reopen it for the same complaint.",
      "Don't write \"most customers choose…\", don't suggest donating the item, no \"only today\" pressure, no made-up return costs.",
    ],
  },
  {
    title: "How to work out the amount",
    items: [
      "Start from what the customer paid for the affected item(s): the line price after discounts. Not the whole order unless the whole order is affected.",
      "Shipping is not part of the goodwill %. On a full legal refund (cancel, lost parcel, UK/IE cancellation) refund the shipping too.",
      "Take off anything already refunded or credited for the same item. Never more than 100% of the item in total without the owner's OK.",
      "Money refunds go back to the original payment method, in the store's currency.",
      "Store credit never expires (owner, 13 Dec 2026). You may tell the customer that. It's in the store's currency.",
      "Example: item paid €32 → Stage 1 is €3.20 refund or €19.20 credit; Stage 2 €6.40 or €25.60; Stage 3 €9.60 or €32.00.",
    ],
  },
  {
    title: "Who may decide what",
    items: [
      "You may: goodwill Stages 1–3, a full refund that's a right (faulty, wrong item, lost parcel, cancel before dispatch, charged twice), a free replacement for our mistake.",
      "Ask Keano first: anything above Stage 3, extra credit or cash on top, skipping stages (AMEX, very high order, very angry customer; write down why), a reship or refund on \"delivered but not received\", any fee that isn't in the published policy.",
      "Never: a refund while a chargeback is open.",
    ],
  },
  {
    title: "Follow-ups and closing",
    items: [
      "First reply within 2 hours. If you promise a follow-up, it must happen.",
      "Waiting on the supplier: answer the customer as soon as the answer comes in the Slack thread. No answer after 24 hours: reply in the thread and tag them.",
      "Waiting on the customer: one reminder after 2–3 days, then resolve.",
      "An offer (a ladder stage) is waiting: one reminder after 3 days with the same stage. A later reply reopens it at that stage.",
      "Only resolve once the refund, credit or reship really shows as done in Shopify or the supplier confirmed it.",
    ],
  },
  {
    title: "After a refund or store credit",
    items: [
      "Log it the same day on the Refunds or Store Credit page: the exact reason from the list and what happened in your own words (product, what's wrong, proof, what you agreed).",
      "The right reason is what sends it to the supplier: quality / wrong / missing → #quality-check, size → #sizing, never received / late / returned → #order-updates, out of stock → #open-orders (the usadrop- twin for USAdrop orders: W&F from #1133, C&C from #1064, S&A from #51037, every Maeve & Shelby order; older Google orders and Lumé stay in the chats without usadrop-; the bot answers in the thread when an order is in the wrong chat). The bot posts it; add the customer's photos in that post's thread.",
      "Only write \"refunded\", \"credited\" or \"shipped\" to the customer after Shopify or the supplier shows it's done.",
    ],
  },
  {
    title: "Check before every send",
    items: [
      "It's the order owner. You read the whole thread. The reply answers the real question.",
      "One reason, one flow. Our mistakes are not on the ladder. No legal right held back.",
      "Earlier offers checked: no lower stage, never two options both given.",
      "The amount follows \"How to work out the amount\".",
      "No made-up facts: no delivery promise, no invented delay reason, no origin claim, no return cost, no \"most customers\".",
      "A fee is called a fee; nothing with a charge is called \"free\".",
      "No open dispute before any refund.",
      "Every [bracket] filled: name, order number, store, signature. The AI draft rewritten in your own words where needed.",
      "Status, label and note set in Commslayer. Refund or credit logged on the dashboard.",
    ],
  },
  {
    title: "Tone",
    items: [
      "Every reply ends with a next step: a question, an option or a date.",
      "Say \"Let me look at what we can still do for you\", never \"There's nothing I can do\".",
      "On a delay: say sorry once, then the facts.",
      "Before someone orders: always link the store or the product.",
      "Translations (DeepL etc.) are always read before sending. Logins and customer data never leave the team.",
      "Never offer anything to change or remove a review, or for a good one.",
    ],
  },
]

// Flows per contact reason (playbook sections 7, 8 and 12). "→" = then (after the customer's reply or a check).
// Template IDs are the headings in the playbook's "Email templates" tab.
export const CS_FLOWS: { group: string; rows: { reason: string; check: string; flow: string; closes: string }[] }[] = [
  {
    group: "Order status, tracking and delivery",
    rows: [
      { reason: "Where is my order?", check: "Shipped? Last tracking scan? Days since order", flow: "Shipped and moving → C1-transit · Not shipped, 5 days or less → C1-unshipped · Not shipped after 5 days → holding reply (T02); the order is already in #open-orders, chase the supplier in its thread → C1-transit when it ships", closes: "Reply sent; not-shipped cases stay Open" },
      { reason: "Has it shipped? / How do I track it?", check: "Is there a tracking link?", flow: "Link → C3 · No tracking yet → C1-unshipped", closes: "Reply sent" },
      { reason: "How long does shipping take? (has ordered)", check: "Days since order vs 1–3 + 8–14 business days", flow: "Within range → C2 · US and we can't ship in time → C2-US-delay (keep, or cancel for a full refund) · UK/IE past the range → offer cancel and refund, or wait", closes: "Delivered, or refund issued" },
      { reason: "Tracking hasn't updated", check: "Days since the last scan", flow: "Under 3 days → C4 · 3 days or more → C4-investigating + post in #order-updates · 7 business days without movement → lost parcel (C6)", closes: "Moving again, or C6 done. Max 2 updates before C6" },
      { reason: "Will it arrive before [date]?", check: "Tracking and the normal range", flow: "C5 (no guarantee) · Not shipped and clearly impossible → offer to cancel → T03-cancelled", closes: "Reply sent" },
      { reason: "Why is it coming from China?", check: "What's verified for that store", flow: "A5. Only true facts: no \"sale\" or \"same supplier as big brands\" reasons", closes: "Reply sent" },
      { reason: "Delivered, but not received", check: "Address in Shopify, scan place and time, earlier claims", flow: "C7-hold (check neighbours and safe places; ask the carrier for proof of delivery) → strong proof → C7-POD → still missing → ask Keano before any reship or refund · weak or wrong-address proof → lost parcel (C6)", closes: "Found, or the owner's decision issued" },
      { reason: "Parcel lost (7 business days no movement, or carrier confirms)", check: "Full tracking history, address correct", flow: "C6: customer picks a free replacement or a full refund incl. shipping → T03-replacement or T03-refund. Log it as Never received.", closes: "Replacement delivered or refund issued. Not goodwill" },
      { reason: "Item missing from the parcel", check: "More than one shipment in Shopify?", flow: "C10-hold (photos of label and contents) → second parcel on its way → C10-split · really missing → free reship or refund of that item. Log it as Missing item.", closes: "Item delivered or refunded" },
      { reason: "Returned to sender / failed delivery", check: "Why it failed, where the parcel is now", flow: "Our or the carrier's error → C13 with a free reship or full refund · customer's wrong address or not collected → C13, ask Keano which option", closes: "Reship delivered or refund issued" },
    ],
  },
  {
    group: "Ordering, changes and cancellations",
    rows: [
      { reason: "Message unclear, or no order found", check: "Can you tell what they need?", flow: "T04 (asks for the order number or checkout email) → their answer goes to the right flow", closes: "Their answer lands in a flow" },
      { reason: "Can't place an order", check: "Error text, device, payment method", flow: "A6 → still stuck → a draft order. Several customers say the same → tell Keano", closes: "Order placed, or one follow-up after 24h" },
      { reason: "No confirmation email", check: "Order in Shopify? Email correct?", flow: "Order exists → resend from Shopify → A8 · no order → treat as \"can't place an order\" or \"charged twice\"", closes: "Confirmation resent" },
      { reason: "Charged twice", check: "Two orders, or one order with two charges? Open dispute?", flow: "A9-ask → one was a mistake → cancel + full refund → A9-done · dispute open → stop rule", closes: "Refund issued" },
      { reason: "Forgot a discount code", check: "Which code? Valid for the order?", flow: "A7-future (code for next time). A refund of the difference only after the owner's OK (still open)", closes: "Reply sent" },
      { reason: "Question before ordering (delivery, size, material, \"are you legit\")", check: "Product page", flow: "A1 · A2 · A3 · A4 · A11 (return policy). Size up only when they're between sizes; say a product runs small only if it's documented", closes: "Reply sent" },
      { reason: "Change address, size or colour", check: "Is it the customer? Shipped yet?", flow: "Not shipped → B1-hold / B2-hold, Angel posts it for the supplier: address → #address-errors, size or colour → #open-orders (usadrop- twin for Google store orders), format #Order | Store | Order date | change | new value → supplier confirms → B1-done / B2-done · too late → B1-no / B2-no", closes: "Change confirmed or refused. Never promise it before the supplier confirms" },
      { reason: "Wrong name or address (we noticed)", check: "Can the billing details fix it for sure?", flow: "Yes → fix it, contact no one · No → B3-name / B3-address. Address errors come in #address-errors", closes: "Customer replies" },
      { reason: "Cancel my order", check: "Shipped? Market? Chargeback mentioned?", flow: "Chargeback → stop rule · Not shipped → you may offer a swap once (B4-swap) → still wants to cancel → cancel, full refund, no fee → T03-cancelled → Angel posts \"CANCELLED, do NOT ship\" in #open-orders (usadrop- twin), in the order's thread if it has one · Already shipped → B4-shipped-EU (C&C, W&F) or B4-shipped-US (S&A): the return route", closes: "Refund issued, or the customer keeps the order" },
      { reason: "Extra item from the after-checkout offer", check: "Which line came from Aftersell?", flow: "B5-swap → declines → refund that line only → T03-cancelled · chargeback mentioned → refund the line now", closes: "Line swapped or refunded" },
      { reason: "Two identical orders", check: "Same customer, same items, close together", flow: "B6-ask → one was a mistake → A9-done · both wanted → ship both", closes: "Answered" },
    ],
  },
  {
    group: "Returns, fit and quality",
    rows: [
      { reason: "Wants to return, no reason given", check: "Delivery date, market", flow: "D1: ask the reason (size, quality, damage, wrong item, changed mind). UK/IE within 14 days: also say the return is possible", closes: "Reason known → its flow. No reply: one reminder after 3 days" },
      { reason: "Doesn't like it (not faulty, not wrong)", check: "Photos if they say \"bad quality\" (a real fault → faulty flow). Earlier offers. AMEX? Order value", flow: "D2-S1 (Stage 1) → no → D2-S2 → no → D2-S3 → no → D2-return (normal return). Accepts → issue it in Shopify → D2-confirm", closes: "Confirmation sent, or return completed" },
      { reason: "Changed their mind, wants to return", check: "Market, delivery date", flow: "Within 30 days (any store) or 14 days (UK/IE): D3, the return route. Customer pays return postage. Refund the item (+ shipping on a full-order return) after the goods or proof of sending arrive", closes: "Refund issued" },
      { reason: "Picked the wrong size", check: "Ordered size vs the size chart. Did WE send the wrong size or is the chart wrong? → next row", flow: "Goodwill ladder from Stage 1 (D2). Within 30 days they may return and reorder instead. (A paid / free replacement step is still an open decision)", closes: "Outcome issued" },
      { reason: "Wrong size sent, or our size chart is wrong", check: "Photo of the label and a measurement", flow: "Our mistake: free correct-size replacement or a full refund for that item (D5). Log it as Wrong size received; tell the owner if the chart is wrong", closes: "Remedy issued" },
      { reason: "Damaged or faulty", check: "Clear photos first (D6-photos). Unclear → ask once more (D6-unclear)", flow: "Wear or misuse → D6-not-defect, ladder if fitting · real fault → D6-remedy: the customer picks a free replacement (keeps the faulty one), a full refund, or 100% credit. Log it as Damaged / Bad quality", closes: "Remedy done" },
      { reason: "Wrong item received", check: "Photos of item and label vs the order", flow: "Our mistake: the right item for free, or a full refund for that item (D7). Never charge for sending it back. Log it as Wrong item", closes: "Remedy done" },
      { reason: "Not as described (colour, material, features)", check: "Photos vs the product page at the time of the order", flow: "Real difference → like faulty (D8) and tell the owner to fix the listing · page was right, it's taste → goodwill ladder", closes: "Remedy done" },
      { reason: "Wants to return a worn item", check: "Market, how worn, is it actually a fault?", flow: "US: per policy (D9). UK/IE change of mind: refund minus the loss in value; the owner decides the amount. Ladder may be offered", closes: "Outcome issued" },
    ],
  },
  {
    group: "After the solution, disputes",
    rows: [
      { reason: "Where is my refund or credit?", check: "The Shopify refund (date, amount) or the gift card", flow: "Issued → E1-issued with date, amount and bank time (3–5 business days) · agreed but not issued → issue it now → E1-issued", closes: "E1-issued sent" },
      { reason: "Where is my replacement?", check: "New tracking on the order / the supplier thread", flow: "E2 with the tracking · not shipped yet → holding reply (T02)", closes: "Tracking flows apply to the new parcel" },
      { reason: "Solution failed (2nd item also wrong, refund didn't arrive, promise missed)", check: "What was already given", flow: "No new ladder. Say sorry once (E3), offer a full refund for the item (minus what's already refunded) or a second replacement. Post it to Keano", closes: "Remedy issued" },
      { reason: "Threatens a chargeback", check: "AMEX? Is a dispute already open?", flow: "Give what they're entitled to now. Goodwill case: may jump to Stage 3 (E4). More: ask first. No pressure in the reply", closes: "Customer confirms or outcome issued" },
      { reason: "Chargeback / dispute is open", check: "Shopify Payments: inquiry or chargeback, respond-by date", flow: "Don't refund. Disputes page: send tracking, proof of delivery, the emails and offers before the deadline. Reply E5: polite, facts only", closes: "The payment provider closes the case" },
      { reason: "Threatens a bad review", check: "What's the real problem?", flow: "Solve the problem on its own flow (E6). Never tie anything to changing or removing a review", closes: "Problem solved" },
      { reason: "Anything not in this list", check: "—", flow: "Don't improvise: holding reply (T02), a note with the facts, tell Keano (E7)", closes: "Owner decides" },
    ],
  },
]

// Still open in the playbook: don't promise these to a customer until Keano decides.
export const CS_OPEN: string[] = [
  "Store credit: a gift card or Shopify store credit, and can it be used on sale items? (Expiry is decided: never expires.)",
  "Return address and return cost per store (Susan & Allen's address is only sent by email; customs on returns to China). Never quote a return cost.",
  "A paid or free replacement for a size the customer picked (the fee amount is unknown). The published policy is \"return and reorder\".",
  "Forgotten discount code: refund the difference, or only a code for next time.",
  "Wrong item: does the customer keep it, or do we collect it (at our cost)?",
  "Delivered-but-not-received in the UK / Ireland: reship for free or not; repeat claimers.",
  "The old return form (SA-OPS-01) has a \"declare under $5\" customs line: never use it.",
]
